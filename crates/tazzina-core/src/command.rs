//! The IRC verbs — what a human types as `/op`, `/kick`, `/ban` — spelled the
//! way grappa's `GrappaChannel` accepts them.
//!
//! Read off `lib/grappa_web/channels/grappa_channel.ex` (protocol 68), not
//! guessed:
//!
//! - each verb is a **push on the user topic**, fire-and-forget, answered with
//!   `{:reply, :ok}` or `{:reply, {:error, %{error: "<token>"}}}`;
//! - `network_id` is an **integer** here, while every REST path carries the
//!   network's `slug`. One network, two keys: `Boot` carries both, and this
//!   module takes the id;
//! - the **effect is never in the reply**. The reply says "accepted", the ircd
//!   answers later as an event on the channel topic (`:mode`, `:kick`, `:part`,
//!   or a `$server` `:notice` row when it refuses). A client that reads only the
//!   reply cannot tell whether anything happened upstream.
//!
//! There is no `halfop` verb upstream: half-op is `MODE #chan +h <nicks>`, so
//! that is the frame [`Grant::Halfop`] builds — the same request, spelled with
//! the verb grappa does have, instead of inventing one it does not.

use serde_json::{json, Value};

use crate::phoenix::Frame;

/// A channel status change: the six things `/op` and friends do.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Grant {
    Op,
    Deop,
    Halfop,
    Dehalfop,
    Voice,
    Devoice,
}

impl Grant {
    /// The spelling a human types, and what the CLI parses.
    pub fn as_str(self) -> &'static str {
        match self {
            Grant::Op => "op",
            Grant::Deop => "deop",
            Grant::Halfop => "halfop",
            Grant::Dehalfop => "dehalfop",
            Grant::Voice => "voice",
            Grant::Devoice => "devoice",
        }
    }

    pub fn from_word(word: &str) -> Option<Self> {
        match word.trim().to_ascii_lowercase().as_str() {
            "op" => Some(Grant::Op),
            "deop" => Some(Grant::Deop),
            "halfop" | "hop" => Some(Grant::Halfop),
            "dehalfop" | "dehop" => Some(Grant::Dehalfop),
            "voice" => Some(Grant::Voice),
            "devoice" => Some(Grant::Devoice),
            _ => None,
        }
    }

    /// The four that grappa names itself. `None` means "this one is a MODE".
    fn native_event(self) -> Option<&'static str> {
        match self {
            Grant::Op => Some("op"),
            Grant::Deop => Some("deop"),
            Grant::Voice => Some("voice"),
            Grant::Devoice => Some("devoice"),
            Grant::Halfop | Grant::Dehalfop => None,
        }
    }

    /// The MODE letters for the two that are not native verbs.
    pub fn mode_letters(self) -> Option<&'static str> {
        match self {
            Grant::Halfop => Some("+h"),
            Grant::Dehalfop => Some("-h"),
            _ => None,
        }
    }
}

/// One inbound WS verb. Every variant carries the integer network id, because
/// that is what the payload demands.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Command {
    Grant {
        network: i64,
        channel: String,
        grant: Grant,
        nicks: Vec<String>,
    },
    Kick {
        network: i64,
        channel: String,
        nick: String,
        reason: String,
    },
    Ban {
        network: i64,
        channel: String,
        mask: String,
    },
    Unban {
        network: i64,
        channel: String,
        mask: String,
    },
    /// The general form, which is also how an unknown channel mode is set.
    Mode {
        network: i64,
        target: String,
        modes: String,
        params: Vec<String>,
    },
    /// `text: None` clears the topic with an empty trailing, the irssi
    /// convention (`/topic -delete`) that grappa's `topic_clear` documents.
    Topic {
        network: i64,
        channel: String,
        text: Option<String>,
    },
    Invite {
        network: i64,
        channel: String,
        nick: String,
    },
    /// The escape hatch: one line of IRC, handed to the server verbatim.
    Raw { network: i64, line: String },
}

impl Command {
    /// The WS event name, exactly as `do_handle_in/3` spells it.
    pub fn event(&self) -> &'static str {
        match self {
            Command::Grant { grant, .. } => grant.native_event().unwrap_or("mode"),
            Command::Kick { .. } => "kick",
            Command::Ban { .. } => "ban",
            Command::Unban { .. } => "unban",
            Command::Mode { .. } => "mode",
            Command::Topic { text: Some(_), .. } => "topic_set",
            Command::Topic { text: None, .. } => "topic_clear",
            Command::Invite { .. } => "invite",
            Command::Raw { .. } => "raw",
        }
    }

    pub fn payload(&self) -> Value {
        match self {
            Command::Grant {
                network,
                channel,
                grant,
                nicks,
            } => match grant.mode_letters() {
                // Only `mode` takes a target plus a letter list; the others take
                // the channel and the nicks and build the MODE server-side.
                Some(letters) => json!({
                    "network_id": network,
                    "target": channel,
                    "modes": letters,
                    "params": nicks,
                }),
                None => json!({
                    "network_id": network,
                    "channel": channel,
                    "nicks": nicks,
                }),
            },
            Command::Kick {
                network,
                channel,
                nick,
                reason,
            } => json!({
                "network_id": network,
                "channel": channel,
                "nick": nick,
                "reason": reason,
            }),
            Command::Ban {
                network,
                channel,
                mask,
            }
            | Command::Unban {
                network,
                channel,
                mask,
            } => json!({
                "network_id": network,
                "channel": channel,
                "mask": mask,
            }),
            Command::Mode {
                network,
                target,
                modes,
                params,
            } => json!({
                "network_id": network,
                "target": target,
                "modes": modes,
                "params": params,
            }),
            Command::Topic {
                network,
                channel,
                text,
            } => json!({
                "network_id": network,
                "channel": channel,
                "text": text.clone().unwrap_or_default(),
            }),
            Command::Invite {
                network,
                channel,
                nick,
            } => json!({
                "network_id": network,
                "channel": channel,
                "nick": nick,
            }),
            Command::Raw { network, line } => json!({
                "network_id": network,
                "line": line,
            }),
        }
    }

    /// The network this command belongs to, for callers that route by it.
    pub fn network(&self) -> i64 {
        match self {
            Command::Grant { network, .. }
            | Command::Kick { network, .. }
            | Command::Ban { network, .. }
            | Command::Unban { network, .. }
            | Command::Mode { network, .. }
            | Command::Topic { network, .. }
            | Command::Invite { network, .. }
            | Command::Raw { network, .. } => *network,
        }
    }

    /// The window this command renders in, when it names one. `None` for a raw
    /// line and for a mode aimed at a nick (`/mode alice +i`).
    pub fn channel(&self) -> Option<&str> {
        match self {
            Command::Grant { channel, .. }
            | Command::Ban { channel, .. }
            | Command::Unban { channel, .. }
            | Command::Topic { channel, .. }
            | Command::Invite { channel, .. }
            | Command::Kick { channel, .. } => Some(channel),
            Command::Mode { target, .. } => Some(target),
            Command::Raw { .. } => None,
        }
    }

    /// The push: `[null, ref, topic, event, payload]`, on the user topic.
    pub fn frame(&self, topic: impl Into<String>, reference: impl Into<String>) -> Frame {
        Frame::new(topic, self.event(), self.payload()).with_ref(reference)
    }
}

/// The error tokens `dispatch_subject_verb/3` and the clauses around it can
/// answer with. Kept as a list so a test can prove the CLI knows each one.
pub const ERROR_TOKENS: &[&str] = &[
    "invalid_payload",
    "invalid_channel",
    "invalid_nick",
    "invalid_mask",
    "invalid_line",
    "user_not_found",
    "no_session",
    "network_not_found",
    "not_explicit",
    "forbidden",
    "rate_limited",
];

/// The `error` token of a refused command, read out of a `phx_reply` payload.
///
/// A reply is `{"status": "error", "response": {"error": "…"}}`; a rate-limited
/// one also carries `retry_after_ms`. Anything else is reported as `None` so the
/// caller can print the raw payload rather than a wrong token.
pub fn error_token(payload: &Value) -> Option<&str> {
    payload
        .get("response")
        .and_then(|response| response.get("error"))
        .or_else(|| payload.get("error"))
        .and_then(Value::as_str)
}

/// `retry_after_ms`, when the refusal was the coarse request budget.
pub fn retry_after_ms(payload: &Value) -> Option<u64> {
    payload
        .get("response")
        .and_then(|response| response.get("retry_after_ms"))
        .or_else(|| payload.get("retry_after_ms"))
        .and_then(Value::as_u64)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn op() -> Command {
        Command::Grant {
            network: 3,
            channel: "#it-opers".into(),
            grant: Grant::Op,
            nicks: vec!["alice".into(), "bob".into()],
        }
    }

    #[test]
    fn a_native_grant_carries_the_channel_and_the_nicks() {
        assert_eq!(op().event(), "op");
        assert_eq!(
            op().payload(),
            json!({"network_id": 3, "channel": "#it-opers", "nicks": ["alice", "bob"]})
        );
    }

    #[test]
    fn halfop_is_a_mode_because_grappa_has_no_such_verb() {
        let half = Command::Grant {
            network: 3,
            channel: "#it-opers".into(),
            grant: Grant::Halfop,
            nicks: vec!["alice".into()],
        };
        assert_eq!(half.event(), "mode");
        assert_eq!(
            half.payload(),
            json!({"network_id": 3, "target": "#it-opers", "modes": "+h", "params": ["alice"]})
        );
        assert_eq!(Grant::Dehalfop.mode_letters(), Some("-h"));
        assert_eq!(Grant::Op.mode_letters(), None);
    }

    #[test]
    fn the_six_grants_survive_a_round_trip_through_their_spelling() {
        for grant in [
            Grant::Op,
            Grant::Deop,
            Grant::Halfop,
            Grant::Dehalfop,
            Grant::Voice,
            Grant::Devoice,
        ] {
            assert_eq!(Grant::from_word(grant.as_str()), Some(grant));
        }
        assert_eq!(Grant::from_word("  OP "), Some(Grant::Op));
        assert_eq!(Grant::from_word("oper"), None);
    }

    #[test]
    fn kick_names_a_nick_and_a_reason_and_ban_names_a_mask() {
        let kick = Command::Kick {
            network: 7,
            channel: "#rust".into(),
            nick: "spammer".into(),
            reason: "flood".into(),
        };
        assert_eq!(kick.event(), "kick");
        assert_eq!(
            kick.payload(),
            json!({"network_id": 7, "channel": "#rust", "nick": "spammer", "reason": "flood"})
        );

        let ban = Command::Ban {
            network: 7,
            channel: "#rust".into(),
            mask: "*!*@evil.example".into(),
        };
        assert_eq!(
            ban.payload(),
            json!({"network_id": 7, "channel": "#rust", "mask": "*!*@evil.example"})
        );
        assert_eq!(ban.event(), "ban");
    }

    #[test]
    fn clearing_a_topic_is_the_empty_trailing_irssi_sends() {
        let clear = Command::Topic {
            network: 1,
            channel: "#tazzina".into(),
            text: None,
        };
        assert_eq!(clear.event(), "topic_clear");
        assert_eq!(clear.payload().get("text"), Some(&json!("")));

        let set = Command::Topic {
            network: 1,
            channel: "#tazzina".into(),
            text: Some("IRC a bolle".into()),
        };
        assert_eq!(set.event(), "topic_set");
        assert_eq!(set.payload().get("text").unwrap(), "IRC a bolle");
    }

    #[test]
    fn a_mode_passes_its_params_as_a_list_never_as_a_string() {
        let mode = Command::Mode {
            network: 2,
            target: "#tazzina".into(),
            modes: "+k".into(),
            params: vec!["secret".into()],
        };
        let payload = mode.payload();
        assert_eq!(payload["modes"], "+k");
        assert_eq!(payload["params"], json!(["secret"]));
        assert!(payload["params"].is_array());
    }

    #[test]
    fn the_frame_is_a_v2_array_on_the_user_topic() {
        let frame = op().frame("grappa:user:vjt", "9");
        assert_eq!(
            frame.encode(),
            concat!(
                r##"[null,"9","grappa:user:vjt","op","##,
                r##"{"channel":"#it-opers","network_id":3,"nicks":["alice","bob"]}]"##
            )
        );
    }

    #[test]
    fn every_command_reports_its_network_and_its_window() {
        assert_eq!(op().network(), 3);
        assert_eq!(op().channel(), Some("#it-opers"));
        let raw = Command::Raw {
            network: 3,
            line: "VERSION".into(),
        };
        assert_eq!(raw.channel(), None);
    }

    #[test]
    fn a_refusal_is_read_from_the_reply_not_from_a_guess() {
        let refused = json!({"status": "error", "response": {"error": "invalid_nick"}});
        assert_eq!(error_token(&refused), Some("invalid_nick"));

        let limited = json!({"status": "error", "response": {"error": "rate_limited", "retry_after_ms": 1200}});
        assert_eq!(error_token(&limited), Some("rate_limited"));
        assert_eq!(retry_after_ms(&limited), Some(1200));

        let ok = json!({"status": "ok", "response": {}});
        assert_eq!(error_token(&ok), None);
        assert_eq!(retry_after_ms(&ok), None);
    }
}
