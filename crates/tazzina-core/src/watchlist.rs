//! The highlight watchlist: grappa's `watchlist` push, and its answer.
//!
//! Read off the server, never guessed: `lib/grappa_web/channels/grappa_channel.ex`
//! (`do_handle_in("watchlist", …)`) answers each of three actions with
//! `{:ok, %{patterns: [...]}}`, or `{:error, %{error: "not_found" | "save_failed" |
//! "unknown_event"}}` — the same envelope the `away` handler uses. `add` is
//! idempotent and prepends; `del` refuses a pattern that is not in the list.
//!
//! The shape that matters for a client: unlike the notify watch list, this one
//! has **no broadcast**. Every mutation replies with the authoritative full list,
//! so a client that loses a reply is wrong until it asks `list` again, and the
//! reply — not an optimistic local edit — is what the screen may show.

use serde_json::{json, Value};

use crate::phoenix::{Frame, Reply};

/// One thing the webview can ask of the list.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Action {
    /// Read it. The only way in: nothing pushes this list unprompted.
    List,
    Add(String),
    Del(String),
}

impl Action {
    /// The channel event, on the user topic.
    pub fn event(&self) -> &'static str {
        "watchlist"
    }

    pub fn payload(&self) -> Value {
        match self {
            Action::List => json!({ "action": "list" }),
            Action::Add(pattern) => json!({ "action": "add", "pattern": pattern }),
            Action::Del(pattern) => json!({ "action": "del", "pattern": pattern }),
        }
    }

    /// The frame to push, carrying the caller's own `ref`: the answer comes back
    /// on the same `ref`, and that is the only thing that tells two replies apart.
    pub fn frame(&self, topic: &str, reference: impl Into<String>) -> Frame {
        Frame::new(topic, self.event(), self.payload()).with_ref(reference)
    }

    /// The control line the two shells read, so neither invents its own decoder.
    pub fn from_json(value: &Value) -> Option<Self> {
        let action = value.get("action")?.as_str()?;
        let pattern = || match value.get("pattern").and_then(Value::as_str) {
            Some(pattern) if !pattern.trim().is_empty() => Some(pattern.to_string()),
            _ => None,
        };
        match action {
            "list" => Some(Action::List),
            "add" => Some(Action::Add(pattern()?)),
            "del" => Some(Action::Del(pattern()?)),
            _ => None,
        }
    }
}

/// What the server said.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Answer {
    /// The whole list, in the server's order — `add` and `del` answer it too.
    Patterns(Vec<String>),
    /// A refusal, as the token the server used (`not_found`, `save_failed`, …).
    Refused(String),
}

/// Decode a `phx_reply` to `watchlist`.
///
/// An `ok` without a `patterns` array is an empty list rather than an error: the
/// wire is additive-only, and a client that fails a row over a field it does not
/// read is worse than one that shows what it got.
pub fn answer(reply: &Reply) -> Answer {
    match reply {
        Reply::Ok(response) => Answer::Patterns(
            response
                .get("patterns")
                .and_then(Value::as_array)
                .map(|patterns| {
                    patterns
                        .iter()
                        .filter_map(Value::as_str)
                        .map(str::to_string)
                        .collect()
                })
                .unwrap_or_default(),
        ),
        Reply::Error(response) => Answer::Refused(
            response
                .get("error")
                .and_then(Value::as_str)
                .unwrap_or("unknown_event")
                .to_string(),
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_three_actions_carry_the_shape_the_server_matches_on() {
        assert_eq!(Action::List.payload(), json!({ "action": "list" }));
        assert_eq!(
            Action::Add("grappa".into()).payload(),
            json!({ "action": "add", "pattern": "grappa" })
        );
        assert_eq!(
            Action::Del("grappa".into()).payload(),
            json!({ "action": "del", "pattern": "grappa" })
        );
    }

    #[test]
    fn a_push_carries_the_callers_ref_and_survives_the_codec() {
        let frame = Action::Add("caffè".into()).frame("grappa:user:vjt", "hi-3");
        assert_eq!(frame.topic, "grappa:user:vjt");
        assert_eq!(frame.event, "watchlist");
        assert_eq!(frame.reference.as_deref(), Some("hi-3"));
        let decoded = Frame::decode(&frame.encode()).unwrap();
        assert_eq!(decoded, frame);
    }

    #[test]
    fn an_ok_answer_is_the_whole_list_in_the_servers_order() {
        let reply = Frame::decode(
            r#"[null,"hi-3","grappa:user:vjt","phx_reply",{"status":"ok","response":{"patterns":["grappa","caffè"]}}]"#,
        )
        .unwrap();
        assert_eq!(
            answer(&reply.reply().unwrap()),
            Answer::Patterns(vec!["grappa".into(), "caffè".into()])
        );
    }

    #[test]
    fn a_refused_answer_keeps_the_servers_own_token() {
        let reply = Frame::decode(
            r#"[null,"hi-4","grappa:user:vjt","phx_reply",{"status":"error","response":{"error":"not_found"}}]"#,
        )
        .unwrap();
        assert_eq!(answer(&reply.reply().unwrap()), Answer::Refused("not_found".into()));
    }

    #[test]
    fn an_ok_answer_without_patterns_is_an_empty_list_not_a_failure() {
        let reply = Frame::decode(
            r#"[null,"hi-5","grappa:user:vjt","phx_reply",{"status":"ok","response":{}}]"#,
        )
        .unwrap();
        assert_eq!(answer(&reply.reply().unwrap()), Answer::Patterns(vec![]));
    }

    #[test]
    fn the_control_line_refuses_what_it_cannot_send() {
        assert_eq!(
            Action::from_json(&json!({ "action": "list" })),
            Some(Action::List)
        );
        assert_eq!(
            Action::from_json(&json!({ "action": "add", "pattern": "ax" })),
            Some(Action::Add("ax".into()))
        );
        // A pattern is the whole point: an `add` without one is not an `add`.
        assert_eq!(Action::from_json(&json!({ "action": "add" })), None);
        assert_eq!(Action::from_json(&json!({ "action": "add", "pattern": "   " })), None);
        assert_eq!(Action::from_json(&json!({ "action": "wipe" })), None);
    }
}
