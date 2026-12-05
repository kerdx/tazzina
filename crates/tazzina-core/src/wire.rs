//! Row shapes, taken from the server rather than guessed.
//!
//! grappa generates `cicchetto/src/lib/wireTypes.ts` from its own wire modules
//! (`scripts/mix.sh grappa.gen_wire_types`), so every field name below is read
//! off `ScrollbackWireT`, `NetworksWireChannelJson`, `NetworksWireNetworkWithNickJson`
//! and `BootJSONBootJson` — not invented, and not "close enough".
//!
//! Everything stays permissive on purpose: unknown fields are ignored (the wire
//! is additive-only), an unknown message `kind` is kept as
//! [`MessageKind::Other`] instead of failing the row, and `meta` is passed
//! through untouched until a client actually reads one of its keys.

use std::collections::BTreeMap;
use std::fmt;

use serde::{Deserialize, Deserializer, Serialize, Serializer};
use serde_json::Value;

/// One row of `GET /networks/:slug/directory` and of `/featured`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DirectoryEntry {
    pub name: String,
    #[serde(default)]
    pub topic: String,
    #[serde(default)]
    pub user_count: usize,
    #[serde(default)]
    pub featured: bool,
}

/// `GET /networks/:slug/directory` — the bouncer's cached LIST scan.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Directory {
    pub status: String,
    #[serde(default)]
    pub total: usize,
    #[serde(default)]
    pub entries: Vec<DirectoryEntry>,
    #[serde(default)]
    pub captured_at: Option<String>,
    /// Opaque cursor for the next page, when the scan is not finished.
    #[serde(default)]
    pub next_cursor: Option<String>,
}

/// `GET /networks/:slug/featured` — the channels the server itself recommends.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Featured {
    #[serde(default)]
    pub channels: Vec<DirectoryEntry>,
}

/// `GET /boot` — networks, channels and the newest page per channel, in one
/// request. The shape is `BootJSONBootJson`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Boot {
    /// The generated type spells this `Network | VisitorNetwork[]`; a server
    /// that answers with a bare object must not break the client, so the
    /// decoder accepts either.
    #[serde(default, deserialize_with = "one_or_many")]
    pub networks: Vec<Network>,
    #[serde(default)]
    pub channels: BTreeMap<String, Vec<Channel>>,
    #[serde(default)]
    pub heads: BTreeMap<String, BTreeMap<String, Vec<Row>>>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Network {
    pub id: i64,
    pub slug: String,
    pub nick: String,
    #[serde(default)]
    pub connection_state: Option<String>,
    #[serde(default)]
    pub connection_state_reason: Option<String>,
    #[serde(default)]
    pub connection: Option<Connection>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Connection {
    pub server: String,
    #[serde(default)]
    pub port: Option<u16>,
    #[serde(default)]
    pub tls: bool,
    #[serde(default)]
    pub registered: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Channel {
    pub name: String,
    #[serde(default)]
    pub joined: bool,
    /// `autojoin` or `joined`: why this window exists at all.
    #[serde(default)]
    pub source: Option<String>,
}

/// `GET /me` — the subject and its unread state, in one request.
///
/// The three maps are keyed the same way (`slug → window → …`), and the shape is
/// the one the server answered with, not a guess: `read_cursors` holds message
/// ids, `unread_counts` holds the four counters a badge is painted from. A
/// window with no history is absent from both, rather than mapped to zero.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Me {
    #[serde(default)]
    pub id: Option<String>,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub kind: Option<String>,
    /// Every window's unread state, folded into one number.
    #[serde(default)]
    pub badge_count: i64,
    #[serde(default)]
    pub unread_counts: BTreeMap<String, BTreeMap<String, Unread>>,
    #[serde(default)]
    pub read_cursors: BTreeMap<String, BTreeMap<String, i64>>,
    /// `{networks: […], available_networks: […]}`: kept raw, because a client
    /// that does not use a field should not lose it.
    #[serde(default)]
    pub home_data: Value,
}

impl Me {
    /// `read_cursors[slug][window]`, when the server has one.
    pub fn read_cursor(&self, slug: &str, window: &str) -> Option<i64> {
        self.read_cursors.get(slug)?.get(window).copied()
    }

    /// `unread_counts[slug][window]`, or the zero shape when the window is new.
    pub fn unread(&self, slug: &str, window: &str) -> Unread {
        self.unread_counts
            .get(slug)
            .and_then(|windows| windows.get(window))
            .cloned()
            .unwrap_or_default()
    }
}

/// One window's counters. `severity` is the server's own word (`none`, `low`,
/// `mention`, …); it is carried, never interpreted.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Unread {
    #[serde(default)]
    pub messages: i64,
    #[serde(default)]
    pub events: i64,
    #[serde(default)]
    pub mentions: i64,
    #[serde(default)]
    pub severity: String,
}



/// One scrollback row (`ScrollbackWireT`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Row {
    pub id: i64,
    pub network: String,
    pub channel: String,
    /// Unix **milliseconds**, as the server mints it (`docs/STATE.md` §3: `1795864159495`).
    ///
    /// The doc here said seconds for long enough that the fixtures below followed it, and
    /// then two units travelled in one payload: `Row::server_time` was multiplied on the
    /// way to a clock (`state::row_to_message`) while `/boot`'s `lastAt` passed through
    /// untouched. One unit, measured, in both.
    pub server_time: i64,
    #[serde(default)]
    pub kind: MessageKind,
    #[serde(default)]
    pub sender: String,
    #[serde(default)]
    pub body: Option<String>,
    #[serde(default)]
    pub meta: Value,
    /// Present on a DM row: the peer the conversation is with.
    #[serde(default)]
    pub dm_with: Option<String>,
}

impl Row {
    /// A row a human wrote, as opposed to a membership or mode change.
    pub fn is_speech(&self) -> bool {
        matches!(
            self.kind,
            MessageKind::Privmsg | MessageKind::Notice | MessageKind::Action
        )
    }

    pub fn text(&self) -> &str {
        self.body.as_deref().unwrap_or("")
    }
}

/// `ScrollbackMessageKind`. `Other` keeps a kind this build has never heard of
/// instead of dropping the row that carries it.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub enum MessageKind {
    Privmsg,
    Notice,
    Action,
    Join,
    Part,
    Quit,
    NickChange,
    Mode,
    Topic,
    Kick,
    ServerEvent,
    #[default]
    Unknown,
    Other(String),
}

impl MessageKind {
    pub fn as_str(&self) -> &str {
        match self {
            Self::Privmsg => "privmsg",
            Self::Notice => "notice",
            Self::Action => "action",
            Self::Join => "join",
            Self::Part => "part",
            Self::Quit => "quit",
            Self::NickChange => "nick_change",
            Self::Mode => "mode",
            Self::Topic => "topic",
            Self::Kick => "kick",
            Self::ServerEvent => "server_event",
            Self::Unknown => "",
            Self::Other(kind) => kind,
        }
    }
}

impl From<&str> for MessageKind {
    fn from(kind: &str) -> Self {
        match kind {
            "privmsg" => Self::Privmsg,
            "notice" => Self::Notice,
            "action" => Self::Action,
            "join" => Self::Join,
            "part" => Self::Part,
            "quit" => Self::Quit,
            "nick_change" => Self::NickChange,
            "mode" => Self::Mode,
            "topic" => Self::Topic,
            "kick" => Self::Kick,
            "server_event" => Self::ServerEvent,
            "" => Self::Unknown,
            other => Self::Other(other.to_string()),
        }
    }
}

impl fmt::Display for MessageKind {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(self.as_str())
    }
}

impl Serialize for MessageKind {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(self.as_str())
    }
}

impl<'de> Deserialize<'de> for MessageKind {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let raw = String::deserialize(deserializer)?;
        Ok(Self::from(raw.as_str()))
    }
}

/// The payload of a `"message"` frame on a channel topic
/// (`ScrollbackWireEvent`): `{"kind": "message", "message": {…}}`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MessageEvent {
    pub message: Row,
}

/// The user-topic answer to a read-marker move (`ReadCursorWireReadCursorSet`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ReadCursorSet {
    pub last_read_message_id: i64,
    #[serde(default)]
    pub badge_count: i64,
}

fn one_or_many<'de, D>(deserializer: D) -> Result<Vec<Network>, D::Error>
where
    D: Deserializer<'de>,
{
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum OneOrMany {
        One(Box<Network>),
        Many(Vec<Network>),
    }

    Ok(match OneOrMany::deserialize(deserializer)? {
        OneOrMany::One(network) => vec![*network],
        OneOrMany::Many(networks) => networks,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// Trimmed from the generated types, not from a live capture: every key
    /// here also exists on the wire, and the ones left out must be ignorable.
    fn boot_json() -> serde_json::Value {
        json!({
            "networks": [{
                "kind": "user",
                "id": 3,
                "slug": "azzurra",
                "nick": "vjt",
                "connection_state": "connected",
                "connection_state_reason": null,
                "connection": {"server": "irc.azzurra.chat", "port": 6697, "tls": true, "registered": true},
                "inserted_at": "2026-11-01T00:00:00Z",
                "updated_at": "2026-11-01T00:00:00Z",
                "avatar_url": null
            }],
            "channels": {
                "azzurra": [
                    {"name": "#it-opers", "joined": true, "source": "joined"},
                    {"name": "#rust", "joined": false, "source": "autojoin"}
                ]
            },
            "heads": {
                "azzurra": {
                    "#it-opers": [
                        {"id": 4711, "network": "azzurra", "channel": "#it-opers", "server_time": 1_795_000_000_000_i64,
                         "kind": "privmsg", "sender": "Sonic", "body": "buongiorno", "meta": {"sender_user": "Sonic"}},
                        {"id": 4712, "network": "azzurra", "channel": "#it-opers", "server_time": 1_795_000_060_000_i64,
                         "kind": "join", "sender": "Lucy", "body": null, "meta": {}}
                    ]
                }
            }
        })
    }

    #[test]
    fn the_boot_payload_decodes_into_channels_and_heads() {
        let boot: Boot = serde_json::from_value(boot_json()).unwrap();
        assert_eq!(boot.networks.len(), 1);
        assert_eq!(boot.networks[0].slug, "azzurra");
        assert_eq!(boot.networks[0].nick, "vjt");
        assert_eq!(
            boot.networks[0].connection.as_ref().unwrap().server,
            "irc.azzurra.chat"
        );
        assert_eq!(boot.channels["azzurra"][0].name, "#it-opers");
        assert!(!boot.channels["azzurra"][1].joined);
        let head = &boot.heads["azzurra"]["#it-opers"];
        assert_eq!(head.len(), 2);
        assert_eq!(head[0].kind, MessageKind::Privmsg);
        assert_eq!(head[0].text(), "buongiorno");
        assert!(head[0].is_speech());
        assert_eq!(head[1].kind, MessageKind::Join);
        assert!(!head[1].is_speech());
        assert_eq!(head[1].body, None);
        // meta is passed through untouched.
        assert_eq!(head[0].meta["sender_user"], "Sonic");
    }

    #[test]
    fn a_bare_network_object_is_accepted() {
        // The generated type reads `Network | VisitorNetwork[]`: both must work.
        let boot: Boot = serde_json::from_value(json!({
            "networks": {"kind": "visitor", "id": 9, "slug": "libera", "nick": "guest"},
            "channels": {},
            "heads": {}
        }))
        .unwrap();
        assert_eq!(boot.networks.len(), 1);
        assert_eq!(boot.networks[0].slug, "libera");
    }

    #[test]
    fn unknown_fields_and_kinds_never_fail_a_row() {
        let row: Row = serde_json::from_value(json!({
            "id": 1, "network": "n", "channel": "#c", "server_time": 1,
            "kind": "ctcp_ping_from_the_future", "sender": "x",
            "body": null, "meta": {}, "dm_with": null,
            "field_a_newer_server_added": {"nested": true}
        }))
        .unwrap();
        assert_eq!(row.kind, MessageKind::Other("ctcp_ping_from_the_future".into()));
        assert_eq!(row.kind.to_string(), "ctcp_ping_from_the_future");
        assert_eq!(row.dm_with, None);
    }

    #[test]
    fn a_row_without_a_kind_is_not_a_speech_row() {
        let row: Row = serde_json::from_value(json!({
            "id": 2, "network": "n", "channel": "#c", "server_time": 1
        }))
        .unwrap();
        assert_eq!(row.kind, MessageKind::Unknown);
        assert!(!row.is_speech());
        assert_eq!(row.text(), "");
    }

    #[test]
    fn the_message_event_and_the_read_cursor_decode() {
        let event: MessageEvent = serde_json::from_value(json!({
            "kind": "message",
            "message": {"id": 5, "network": "azzurra", "channel": "#it-opers",
                        "server_time": 1_795_000_120_000_i64, "kind": "notice", "sender": "vjt",
                        "body": "manutenzione alle 22", "meta": {}}
        }))
        .unwrap();
        assert_eq!(event.message.id, 5);
        assert_eq!(event.message.kind, MessageKind::Notice);

        let cursor: ReadCursorSet =
            serde_json::from_value(json!({"last_read_message_id": 4711, "badge_count": 2})).unwrap();
        assert_eq!(cursor.last_read_message_id, 4711);
        assert_eq!(cursor.badge_count, 2);
    }

    #[test]
    fn kinds_round_trip_through_the_wire_spelling() {
        for kind in [
            MessageKind::Privmsg,
            MessageKind::Notice,
            MessageKind::Action,
            MessageKind::Join,
            MessageKind::Part,
            MessageKind::Quit,
            MessageKind::NickChange,
            MessageKind::Mode,
            MessageKind::Topic,
            MessageKind::Kick,
            MessageKind::ServerEvent,
        ] {
            let text = serde_json::to_string(&kind).unwrap();
            let back: MessageKind = serde_json::from_str(&text).unwrap();
            assert_eq!(back, kind, "{text}");
        }
    }
    #[test]
    fn me_carries_the_badge_and_per_window_counters() {
        // This body is a copy of what `GET /me` answered against a local grappa,
        // field for field; the decoder is not allowed to need more than it says.
        let me: Me = serde_json::from_value(serde_json::json!({
            "id": "ff3ef854",
            "name": "tazzina",
            "kind": "user",
            "badge_count": 3,
            "unread_counts": {"azzurra": {"#tazzina": {
                "messages": 2, "events": 1, "severity": "mention", "mentions": 2
            }}},
            "read_cursors": {"azzurra": {"#tazzina": 61}},
            "home_data": {"networks": [], "available_networks": []}
        }))
        .unwrap();

        assert_eq!(me.badge_count, 3);
        assert_eq!(me.read_cursor("azzurra", "#tazzina"), Some(61));
        let unread = me.unread("azzurra", "#tazzina");
        assert_eq!(unread.messages, 2);
        assert_eq!(unread.events, 1);
        assert_eq!(unread.mentions, 2);
        assert_eq!(unread.severity, "mention");
        // A window the server has never counted is zero, not an error.
        assert_eq!(me.unread("azzurra", "#altra"), Unread::default());
        assert_eq!(me.read_cursor("azzurra", "#altra"), None);
    }

    #[test]
    fn a_me_body_without_the_maps_still_decodes() {
        let me: Me = serde_json::from_value(serde_json::json!({"kind": "visitor"})).unwrap();
        assert_eq!(me.badge_count, 0);
        assert!(me.unread_counts.is_empty());
    }
}

/// `AuthJSONSubjectWire`: who the bearer belongs to.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Subject {
    User { id: String, name: String },
    Visitor {
        id: String,
        #[serde(default)]
        registered: bool,
        #[serde(default)]
        incognito: bool,
    },
    /// A subject kind this build does not know: the token still works, the
    /// client just cannot name it.
    #[serde(other)]
    Unknown,
}

impl Subject {
    /// The nick to root topics at, when the subject is a real account.
    pub fn nick(&self) -> Option<&str> {
        match self {
            Self::User { name, .. } => Some(name),
            _ => None,
        }
    }

}
