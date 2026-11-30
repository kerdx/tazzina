//! `resolve_userhost`: the server's own userhost cache, asked one nick at a time.
//!
//! Read off `lib/grappa_web/channels/grappa_channel.ex` (`#386`):
//! `do_handle_in("resolve_userhost", %{"network_id" => id, "nick" => nick}, …)`
//! answers **the caller** — `{:reply, {:ok, %{user: entry.user, host: entry.host}}}`
//! out of `Session.lookup_userhost/3`, or `{:error, %{error: "not_cached"}}` on a
//! miss (`invalid_nick`, `user_not_found` are the other two tokens).
//!
//! Two things make this different from a verb, and both matter to a client:
//!
//! - **it answers the caller, not the topic.** A verb's effect is a row every
//!   window sees; this is a `phx_reply`, so it travels on the `ref` the asker
//!   chose and nothing else does. Two asks in flight are two refs, which is why
//!   the ref is the caller's and not the relay's.
//! - **a miss is an answer.** `not_cached` is the fail-closed signal: the cache
//!   is filled from JOIN prefixes and 311/352, so an unfamiliar nick has no host
//!   until something asks the ircd. A client that invented one would ban a mask
//!   wider than intended, so the refusal is shown as a refusal.

use serde_json::{json, Value};

use crate::phoenix::{Frame, Reply};

/// The channel event. Spelled the server's way, forever.
pub const EVENT: &str = "resolve_userhost";

/// One ask, ready to push.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Ask {
    pub network_id: i64,
    pub nick: String,
}

impl Ask {
    /// The payload the handler matches on: exactly these two keys, the id as an
    /// integer and the nick as a string. A blank nick is not an ask.
    pub fn payload(&self) -> Value {
        json!({ "network_id": self.network_id, "nick": self.nick })
    }

    /// The frame to push, carrying the caller's own `ref` — the answer comes
    /// back on it, and that is the only thing that tells two answers apart.
    pub fn frame(&self, topic: &str, reference: impl Into<String>) -> Frame {
        Frame::new(topic, EVENT, self.payload()).with_ref(reference)
    }

    /// The control line both shells read, so neither invents its own decoder.
    /// `ref` is not part of the ask: it is the transport's, not the wire's.
    pub fn from_json(value: &Value) -> Option<Self> {
        let network_id = value.get("network_id")?.as_i64()?;
        let nick = value.get("nick")?.as_str()?.trim();
        if nick.is_empty() {
            return None;
        }
        Some(Ask {
            network_id,
            nick: nick.to_string(),
        })
    }
}

/// What the server answered.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Answer {
    /// The cached entry: `user` and `host`, as the session holds them.
    Host { user: String, host: String },
    /// A refusal, as the token the server used: `not_cached`, `invalid_nick`,
    /// `user_not_found`.
    Refused(String),
}

impl Answer {
    /// The token of a refusal, when it is one.
    pub fn refusal(&self) -> Option<&str> {
        match self {
            Answer::Refused(token) => Some(token),
            Answer::Host { .. } => None,
        }
    }
}

/// Decode a `phx_reply` to an ask.
///
/// An `ok` without both halves is a refusal rather than a half-answer: this
/// reply has no other field, so `user` and `host` are the whole answer and a
/// client that fired `*!*@` with a missing host would ban the internet. The
/// wire is additive-only everywhere else; here the missing field *is* the
/// missing fact.
pub fn answer(reply: &Reply) -> Answer {
    match reply {
        Reply::Ok(response) => match (
            response.get("user").and_then(Value::as_str),
            response.get("host").and_then(Value::as_str),
        ) {
            (Some(user), Some(host)) => Answer::Host {
                user: user.to_string(),
                host: host.to_string(),
            },
            _ => Answer::Refused("invalid_payload".to_string()),
        },
        Reply::Error(response) => Answer::Refused(
            response
                .get("error")
                .or_else(|| response.get("reason"))
                .and_then(Value::as_str)
                .unwrap_or("not_cached")
                .to_string(),
        ),
    }
}

/// The ban mask an answered host makes, `*!*@host`.
///
/// The user part is deliberately the wildcard: a host is what survives a nick
/// change, and a mask that pins ident+host bans one machine's one session while
/// reading as if it banned the machine.
pub fn host_mask(host: &str) -> String {
    format!("*!*@{host}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_payload_carries_the_shape_the_handler_matches_on() {
        let ask = Ask {
            network_id: 7,
            nick: "Ann".into(),
        };
        assert_eq!(ask.payload(), json!({ "network_id": 7, "nick": "Ann" }));
        assert_eq!(ask.frame("grappa:user:vjt", "uh-0").event, EVENT);
    }

    #[test]
    fn an_ask_carries_the_callers_ref_and_survives_the_codec() {
        let frame = Ask {
            network_id: 7,
            nick: "Ann".into(),
        }
        .frame("grappa:user:vjt", "uh-3");
        assert_eq!(frame.topic, "grappa:user:vjt");
        assert_eq!(frame.reference.as_deref(), Some("uh-3"));
        assert_eq!(Frame::decode(&frame.encode()).unwrap(), frame);
    }

    #[test]
    fn a_control_line_needs_an_integer_id_and_a_nick_with_something_in_it() {
        assert_eq!(
            Ask::from_json(&json!({ "network_id": 7, "nick": "Ann", "ref": "uh-0" })),
            Some(Ask {
                network_id: 7,
                nick: "Ann".into()
            })
        );
        // The nick is trimmed once, here: a padded nick is a miss on the server.
        assert_eq!(
            Ask::from_json(&json!({ "network_id": 7, "nick": "  Ann  " })).map(|ask| ask.nick),
            Some("Ann".to_string())
        );
        assert!(Ask::from_json(&json!({ "network_id": "7", "nick": "Ann" })).is_none());
        assert!(Ask::from_json(&json!({ "network_id": 7, "nick": "   " })).is_none());
        assert!(Ask::from_json(&json!({ "nick": "Ann" })).is_none());
    }

    #[test]
    fn an_ok_answer_is_the_two_halves_the_server_cached() {
        let reply = Frame::decode(
            r#"[null,"uh-0","grappa:user:vjt","phx_reply",{"status":"ok","response":{"user":"~ann","host":"host.example"}}]"#,
        )
        .unwrap()
        .reply()
        .unwrap();
        assert_eq!(
            answer(&reply),
            Answer::Host {
                user: "~ann".into(),
                host: "host.example".into()
            }
        );
    }

    #[test]
    fn a_miss_is_the_refusal_it_names_rather_than_an_empty_host() {
        let reply = Frame::decode(
            r#"[null,"uh-1","grappa:user:vjt","phx_reply",{"status":"error","response":{"error":"not_cached"}}]"#,
        )
        .unwrap()
        .reply()
        .unwrap();
        assert_eq!(answer(&reply).refusal(), Some("not_cached"));
        // `invalid_nick` and `user_not_found` are the same envelope.
        let reply = Frame::decode(
            r#"[null,"uh-2","grappa:user:vjt","phx_reply",{"status":"error","response":{"error":"user_not_found"}}]"#,
        )
        .unwrap()
        .reply()
        .unwrap();
        assert_eq!(answer(&reply).refusal(), Some("user_not_found"));
    }

    #[test]
    fn half_an_answer_is_a_refusal_because_the_mask_built_from_it_bans_everything() {
        let reply = Frame::decode(
            r#"[null,"uh-3","grappa:user:vjt","phx_reply",{"status":"ok","response":{"user":"~ann"}}]"#,
        )
        .unwrap()
        .reply()
        .unwrap();
        assert_eq!(answer(&reply).refusal(), Some("invalid_payload"));
    }

    #[test]
    fn the_mask_keeps_the_host_and_wildcards_the_rest() {
        assert_eq!(host_mask("host.example"), "*!*@host.example");
    }
}
