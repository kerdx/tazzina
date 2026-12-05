//! Topics and the permissive `"event"` frame.
//!
//! Two facts from grappa's contract drive this module:
//!
//! 1. **Topics are user-rooted** and the channel segment is ASCII-folded
//!    server-side (`A-Z` only, so any casing lands on the same window, while
//!    `#foo[1]` and `#foo{1}` stay distinct). Building the topic client-side
//!    means folding too — otherwise a client that stores `#Foo` subscribes to a
//!    topic nobody publishes to.
//! 2. **Window state arrives on the USER topic**, not on the channel topic:
//!    `joined`, `join_failed`, `kicked`, `window_pending`, `window_invited`.
//!    A client that waits for a live `joined` on the channel topic waits
//!    forever.

use serde_json::{Map, Value};

/// Topic for the account: the first join of every connection.
pub fn user_topic(user: &str) -> String {
    format!("grappa:user:{user}")
}

pub fn network_topic(user: &str, network_slug: &str) -> String {
    format!("{}/network:{network_slug}", user_topic(user))
}

/// A window: a channel, or a DM whose segment is the peer's nick. Both fold.
pub fn channel_topic(user: &str, network_slug: &str, window: &str) -> String {
    format!(
        "{}/channel:{}",
        network_topic(user, network_slug),
        fold(window)
    )
}

/// grappa's identifier fold: ASCII `A-Z` only, never Unicode case folding.
pub fn fold(window: &str) -> String {
    window.to_ascii_lowercase()
}

/// A topic, parsed back into the three things it names.
///
/// The client needs this because two of the pushes it must act on do not say
/// which window they are about: `read_cursor_set` carries no `channel` at all,
/// and `window_counts` carries a `channel` but no `network`. The topic is the
/// only place both facts live, so it is read rather than guessed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedTopic {
    pub user: String,
    pub network: Option<String>,
    pub window: Option<String>,
}

pub fn parse_topic(topic: &str) -> Option<ParsedTopic> {
    let rest = topic.strip_prefix("grappa:user:")?;
    let mut parts = rest.splitn(2, '/');
    let user = parts.next()?;
    if user.is_empty() {
        return None;
    }
    let tail = parts.next().unwrap_or_default();
    let network = tail
        .strip_prefix("network:")
        .and_then(|after| after.split('/').next())
        .filter(|slug| !slug.is_empty())
        .map(str::to_string);
    // The channel is the **rest of the topic**, not one `/`-separated segment: a slash is
    // legal in an IRC channel name (RFC 2812 §2.3.1), and splitting here truncated `#a/b`
    // to `#a`. The two pushes that name their window only through the topic —
    // `read_cursor_set` and a join reply's `window_counts` — were then dropped for that
    // channel, so its badge never cleared while its rows arrived normally.
    let window = tail
        .split_once("/channel:")
        .map(|(_, name)| name.to_string())
        .filter(|name| !name.is_empty());
    Some(ParsedTopic {
        user: user.to_string(),
        network,
        window,
    })
}

/// One pushed `"event"` frame, kept verbatim.
#[derive(Debug, Clone, PartialEq)]
pub struct Event {
    pub kind: String,
    pub data: Map<String, Value>,
}

/// The kinds this crate acts on today. Everything else is still delivered to
/// the caller as an `Event`, so a new server kind is visible without a rebuild
/// — it is simply not classified.
pub const HANDLED: &[&str] = &[
    // window state, on the user topic
    "joined",
    "join_failed",
    "kicked",
    "window_pending",
    "window_invited",
    "window_invite_declined",
    // per-channel traffic
    "message",
    "topic_changed",
    "channel_created",
    "channel_modes_changed",
    "window_counts",
    // the 341 behind an INVITE this client sent, on the user topic: a
    // notification, not state — it names the channel and the peer and is not
    // replayed (§9)
    "invite_ack",
    // a nick somebody wrote to is not on the network (§4j, v54): the 401 the
    // server keeps as a `notice` row, pushed for the conversations it cannot
    // speak in — the encrypted one
    "no_such_nick",
    // what the server says about itself: the front-end bundle it serves, and the
    // operator's own block when it moves (§8b/§8e). Facts to draw, never written
    "bundle_hash",
    "server_settings_changed",
    // the network's tracking list is full (§5e): a closed set of one reason, and
    // a state about a network rather than a row
    "presence_error",
    // a `/LIST` scan reporting on itself: a tally, a total, or the reason it gave
    // up. Three frames, one job, no rows — the snapshot is `GET …/directory`
    "directory_progress",
    "directory_complete",
    "directory_failed",
    // §9: the push is `read_cursor_set`; `read_cursor` is the REST write's name.
    "read_cursor_set",
    // membership and identity
    "nick_change",
    "session_identity_changed",
    // ghost recovery (#581): the steps of one sequence, then its outcome. Both
    // name the network by **slug**, and neither is replayed
    "recover_progress",
    "recover_result",
    // the reader's own modes, per network, on the user topic
    "umode_changed",
    "supported_umodes_changed",
    // the read-only queries answered on the user topic: two rosters and the
    // network's own tally, none of them a row of scrollback upstream
    "who_reply",
    "names_reply",
    "lusers_bundle",
    // the rest of what this client will grow into
    "whois_avatar_ready",
    "dcc_offer",
    "e2e_message",
    // the traffic around an encrypted message: a multi-line pkmsg announced
    // before it is whole, the announcement taken back, and a send of ours that
    // fell after its 202 (§4f, §4l). None of the three carries a message
    "e2e_incoming",
    "e2e_incoming_lost",
    "e2e_send_dropped",
    // pairing (grappa-irc#2430, §4g): a rendezvous offered to the account's other
    // devices, a doorbell saying the other side posted message `seq`, and the
    // close. None of the three carries a payload — that is a REST read the two
    // sides alone can make, and the push reaches every device of the account
    "e2e_pairing_offered",
    "e2e_pairing_message",
    "e2e_pairing_closed",
    "archive_changed",
];

impl Event {
    /// `None` only when the payload is not an object with a string `kind`:
    /// unknown kinds are data, a payload without a kind is not an event.
    pub fn decode(payload: &Value) -> Option<Self> {
        let data = payload.as_object()?;
        let kind = data.get("kind")?.as_str()?.to_string();
        Some(Self {
            kind,
            data: data.clone(),
        })
    }

    pub fn is_handled(&self) -> bool {
        HANDLED.contains(&self.kind.as_str())
    }

    pub fn str(&self, key: &str) -> Option<&str> {
        self.data.get(key).and_then(Value::as_str)
    }

    pub fn i64(&self, key: &str) -> Option<i64> {
        self.data.get(key).and_then(Value::as_i64)
    }

    pub fn bool(&self, key: &str) -> Option<bool> {
        self.data.get(key).and_then(Value::as_bool)
    }

    /// True when the key is present and explicitly `null` — grappa's way of
    /// saying "this DM has no channel" or "this account exposes no name".
    pub fn is_null(&self, key: &str) -> bool {
        matches!(self.data.get(key), Some(Value::Null))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_channel_name_with_a_slash_survives_the_round_trip() {
        // RFC 2812 lets a channel be called `#a/b`, and the topic carries the name verbatim:
        // a parser that split the segment on `/` answered `#a`, so the pushes that read
        // their window out of the topic named a window nobody has.
        let built = channel_topic("vjt", "azzurra", "#a/b");
        assert_eq!(built, "grappa:user:vjt/network:azzurra/channel:#a/b");
        let parsed = parse_topic(&built).expect("a topic");
        assert_eq!(parsed.window.as_deref(), Some("#a/b"));
        assert_eq!(parsed.network.as_deref(), Some("azzurra"));
        assert_eq!(parsed.user, "vjt");
        // ...and the network is still one segment, whatever the window holds.
        let nested = parse_topic("grappa:user:vjt/network:azzurra/channel:#x/y/z").unwrap();
        assert_eq!(nested.network.as_deref(), Some("azzurra"));
        assert_eq!(nested.window.as_deref(), Some("#x/y/z"));
    }

    #[test]
    fn a_topic_names_its_user_its_network_and_its_window() {
        let channel = parse_topic("grappa:user:vjt/network:azzurra/channel:#tazzina").unwrap();
        assert_eq!(channel.user, "vjt");
        assert_eq!(channel.network.as_deref(), Some("azzurra"));
        assert_eq!(channel.window.as_deref(), Some("#tazzina"));

        // The user topic is the same type with both tails absent.
        let user = parse_topic("grappa:user:vjt").unwrap();
        assert_eq!(user.network, None);
        assert_eq!(user.window, None);

        let network = parse_topic("grappa:user:vjt/network:libera").unwrap();
        assert_eq!(network.network.as_deref(), Some("libera"));
        assert_eq!(network.window, None);

        // A DM's window segment is a nick and folds like one.
        let dm = parse_topic("grappa:user:vjt/network:azzurra/channel:guest87449").unwrap();
        assert_eq!(dm.window.as_deref(), Some("guest87449"));

        assert_eq!(parse_topic("grappa:admin"), None);
        assert_eq!(parse_topic("grappa:user:"), None);
    }

    #[test]
    fn the_classified_events_are_spelled_the_way_the_server_pushes_them() {
        // §9's table is the authority: `read_cursor_set` (not `read_cursor`,
        // which is the REST write) and `nick_change` as a message kind.
        let read = Event::decode(&json!({"kind": "read_cursor_set"})).unwrap();
        assert!(read.is_handled());
        let nick = Event::decode(&json!({"kind": "nick_change"})).unwrap();
        assert!(nick.is_handled());
        // §9: the ack behind an INVITE this client sent is classified — the CLI
        // prints one line for it instead of marking it "new".
        let ack = Event::decode(&json!({
            "kind": "invite_ack",
            "network": "azzurra",
            "channel": "#prova",
            "peer": "alice"
        }))
        .unwrap();
        assert!(ack.is_handled());
        assert_eq!(ack.str("peer"), Some("alice"));
        // #976: a declined invite is a window event like the invite that drew it,
        // and it carries no `state` — the window is gone, not a seventh state.
        let declined = Event::decode(&json!({"kind": "window_invite_declined"})).unwrap();
        assert!(declined.is_handled());
        // The REST write's name is not the push's name: a client that listens
        // for `read_cursor` hears nothing, which is why the test exists.
        let rest = Event::decode(&json!({"kind": "read_cursor"})).unwrap();
        assert!(!rest.is_handled());
    }

    #[test]
    fn topics_are_user_rooted_and_fold_the_channel_segment() {
        assert_eq!(user_topic("vjt"), "grappa:user:vjt");
        assert_eq!(
            network_topic("vjt", "azzurra"),
            "grappa:user:vjt/network:azzurra"
        );
        assert_eq!(
            channel_topic("vjt", "azzurra", "#It-Opers"),
            "grappa:user:vjt/network:azzurra/channel:#it-opers"
        );
        // A DM window's segment is the peer nick, and folds the same way.
        assert_eq!(
            channel_topic("vjt", "azzurra", "Guest87449"),
            "grappa:user:vjt/network:azzurra/channel:guest87449"
        );
    }

    #[test]
    fn the_fold_is_ascii_only() {
        // #CAFÉ and #café are DIFFERENT windows on grappa: no Unicode folding.
        assert_ne!(fold("#CAFÉ"), fold("#café"));
        assert_eq!(fold("#CAFÉ"), "#cafÉ");
    }

    #[test]
    fn a_known_kind_is_classified_and_its_fields_are_typed() {
        let event = Event::decode(&json!({
            "kind": "session_identity_changed",
            "network_id": 3,
            "identified": true,
            "account": null,
        }))
        .unwrap();
        assert!(event.is_handled());
        assert_eq!(event.i64("network_id"), Some(3));
        assert_eq!(event.bool("identified"), Some(true));
        assert!(event.is_null("account"));
    }

    #[test]
    fn an_unknown_kind_is_data_not_an_error() {
        let event = Event::decode(&json!({"kind": "brand_new_thing", "x": [1, 2]})).unwrap();
        assert_eq!(event.kind, "brand_new_thing");
        assert!(!event.is_handled());
    }

    #[test]
    fn unknown_fields_never_break_a_known_kind() {
        let event = Event::decode(&json!({
            "kind": "message",
            "id": 4711,
            "field_from_a_newer_server": {"nested": true},
        }))
        .unwrap();
        assert!(event.is_handled());
        assert_eq!(event.i64("id"), Some(4711));
    }

    #[test]
    fn a_payload_without_a_kind_is_not_an_event() {
        assert!(Event::decode(&json!({"id": 1})).is_none());
        assert!(Event::decode(&json!({"kind": 4})).is_none());
        assert!(Event::decode(&json!("nope")).is_none());
    }
}
