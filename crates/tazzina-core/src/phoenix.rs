//! Phoenix Channels codec, transport serializer v2.
//!
//! grappa mounts Phoenix Channels at `/socket/websocket`. The v2 serializer's
//! frames are JSON **arrays**:
//!
//! ```text
//! [join_ref, ref, topic, event, payload]
//! ```
//!
//! The v1 serializer sent objects with the same five keys, so the decoder
//! accepts both: a wrong `vsn` should be diagnosable from a log line rather
//! than look like a dead socket. Newer Phoenix servers may also append a sixth
//! element (a "status" string); it is ignored here, per the additive-only rule.

use serde_json::{json, Value};
use thiserror::Error;

/// The transport serializer version the endpoint is configured with.
pub const VSN: &str = "2.0.0";

#[derive(Debug, Error)]
pub enum FrameError {
    #[error("frame is neither a JSON array nor a JSON object: {0}")]
    Shape(String),
    #[error("frame field `{0}` is missing or has the wrong type")]
    Field(&'static str),
    #[error("frame is not valid JSON: {0}")]
    Json(#[from] serde_json::Error),
    #[error("frame could not be decoded: {0}")]
    Transport(String),
}

/// One channel frame.
#[derive(Debug, Clone, PartialEq)]
pub struct Frame {
    /// The ref of the join this frame belongs to; `None` before a join reply.
    pub join_ref: Option<String>,
    /// This frame's own ref, echoed back by the server on a reply.
    pub reference: Option<String>,
    pub topic: String,
    pub event: String,
    pub payload: Value,
}

/// The `phx_reply` payload, unwrapped.
#[derive(Debug, Clone, PartialEq)]
pub enum Reply {
    Ok(Value),
    Error(Value),
}

impl Frame {
    pub fn new(topic: impl Into<String>, event: impl Into<String>, payload: Value) -> Self {
        Self {
            join_ref: None,
            reference: None,
            topic: topic.into(),
            event: event.into(),
            payload,
        }
    }

    /// A join. `join_ref` stays `None`: the server treats the frame's own `ref`
    /// as the channel's join reference and echoes it on every later frame.
    pub fn join(topic: impl Into<String>, payload: Value) -> Self {
        Self::new(topic, "phx_join", payload)
    }

    pub fn leave(topic: impl Into<String>) -> Self {
        Self::new(topic, "phx_leave", json!({}))
    }

    /// The transport heartbeat, on the reserved `phoenix` topic.
    pub fn heartbeat() -> Self {
        Self::new("phoenix", "heartbeat", json!({}))
    }

    pub fn with_ref(mut self, reference: impl Into<String>) -> Self {
        self.reference = Some(reference.into());
        self
    }

    pub fn encode(&self) -> String {
        serde_json::to_string(&json!([
            self.join_ref,
            self.reference,
            self.topic,
            self.event,
            self.payload
        ]))
        .expect("a Frame is always serialisable")
    }

    pub fn decode(text: &str) -> Result<Self, FrameError> {
        let value: Value = serde_json::from_str(text)?;
        match value {
            Value::Array(items) => Self::from_array(&items),
            Value::Object(map) => {
                let field = |key: &str| map.get(key).cloned().unwrap_or(Value::Null);
                Ok(Self {
                    join_ref: optional_string(&field("join_ref")),
                    reference: optional_string(&field("ref")),
                    topic: required_string(&field("topic"), "topic")?,
                    event: required_string(&field("event"), "event")?,
                    payload: field("payload"),
                })
            }
            other => Err(FrameError::Shape(other.to_string())),
        }
    }

    fn from_array(items: &[Value]) -> Result<Self, FrameError> {
        if items.len() < 5 {
            return Err(FrameError::Shape(format!(
                "array of {} elements, expected at least 5",
                items.len()
            )));
        }
        Ok(Self {
            join_ref: optional_string(&items[0]),
            reference: optional_string(&items[1]),
            topic: required_string(&items[2], "topic")?,
            event: required_string(&items[3], "event")?,
            payload: items[4].clone(),
        })
    }

    /// The unwrapped `phx_reply`, when this frame is one.
    pub fn reply(&self) -> Option<Reply> {
        if self.event != "phx_reply" {
            return None;
        }
        let status = self.payload.get("status")?.as_str()?;
        let response = self.payload.get("response").cloned().unwrap_or(Value::Null);
        match status {
            "ok" => Some(Reply::Ok(response)),
            "error" => Some(Reply::Error(response)),
            _ => None,
        }
    }

    pub fn is_heartbeat(&self) -> bool {
        self.topic == "phoenix" && self.event == "heartbeat"
    }
}

fn optional_string(value: &Value) -> Option<String> {
    match value {
        Value::String(s) if !s.is_empty() => Some(s.clone()),
        _ => None,
    }
}

fn required_string(value: &Value, field: &'static str) -> Result<String, FrameError> {
    value
        .as_str()
        .map(str::to_string)
        .ok_or(FrameError::Field(field))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn v2_frames_are_arrays_and_round_trip() {
        let frame = Frame::join("grappa:user:vjt", json!({"presence": false})).with_ref("7");
        let encoded = frame.encode();
        assert_eq!(
            encoded,
            r#"[null,"7","grappa:user:vjt","phx_join",{"presence":false}]"#
        );
        assert_eq!(Frame::decode(&encoded).unwrap(), frame);
    }

    #[test]
    fn v1_object_frames_still_decode() {
        let legacy =
            r#"{"topic":"phoenix","event":"heartbeat","payload":{},"ref":"3","join_ref":null}"#;
        let frame = Frame::decode(legacy).unwrap();
        assert_eq!(frame.topic, "phoenix");
        assert_eq!(frame.reference.as_deref(), Some("3"));
        assert!(frame.is_heartbeat());
    }

    #[test]
    fn a_sixth_element_is_ignored() {
        let frame = Frame::decode(r#"[null,"1","t","e",{},"ignored"]"#).unwrap();
        assert_eq!(frame.topic, "t");
    }

    #[test]
    fn short_arrays_and_non_frames_are_rejected() {
        assert!(matches!(
            Frame::decode(r#"[null,"1","t"]"#),
            Err(FrameError::Shape(_))
        ));
        assert!(matches!(Frame::decode("42"), Err(FrameError::Shape(_))));
        assert!(matches!(Frame::decode("{"), Err(FrameError::Json(_))));
    }

    #[test]
    fn join_replies_carry_a_status_and_a_response() {
        let ok = Frame::decode(
            r#"[null,"9","grappa:user:vjt","phx_reply",{"status":"ok","response":{"protocol_version":68}}]"#,
        )
        .unwrap();
        assert_eq!(ok.reply(), Some(Reply::Ok(json!({"protocol_version": 68}))));

        let refused = Frame::decode(
            r#"[null,"9","grappa:user:vjt","phx_reply",{"status":"error","response":{"reason":"unauthorized"}}]"#,
        )
        .unwrap();
        assert_eq!(
            refused.reply(),
            Some(Reply::Error(json!({"reason": "unauthorized"})))
        );
    }

    #[test]
    fn only_replies_answer_as_replies() {
        let event = Frame::new("topic", "event", json!({"kind": "message"}));
        assert_eq!(event.reply(), None);
    }
}
