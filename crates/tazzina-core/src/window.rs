//! The screen's state, as Rust holds it: the windows in the list and the rows in them.
//!
//! This is the shape the TypeScript reducer produced (`ui/src/types.ts`), moved here
//! because phase 3 of the porting gives the **fold** to Rust and leaves React the drawing.
//! The names are the JSON names the components already read — camelCase, and absent
//! rather than `null` where the UI's absence is a meaning («the server has not said»,
//! which is not the same as «the server says none»).

use serde::{Deserialize, Serialize};

use crate::isupport::Isupport;
use crate::mode::ModeState;

/// What a window is: a channel, a conversation, or the network's own window.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum WindowKind {
    Channel,
    Dm,
    Server,
}

/// Where a window stands. `Joined` is the only state that carries traffic.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum WindowState {
    Pending,
    Joined,
    Failed,
    Invited,
    Kicked,
    Closed,
}

/// How urgent a window's unread tail is, high to low — the server's own verdict, never a
/// sum this client made up.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Severity {
    Mention,
    Message,
    Event,
    None,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Member {
    pub nick: String,
    /// The IRC mode prefix (`@`, `+`, `%`, `~`), or `""` for a plain member.
    pub mode: String,
}

/// One window, with everything the wire has said about it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Window {
    pub id: String,
    pub name: String,
    pub network: String,
    /// `/boot`'s numeric id: the socket verbs are keyed by it, the REST paths by the slug.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub network_id: Option<i64>,
    pub kind: WindowKind,
    /// Absent until the wire says anything; `""` is «the server says: none».
    #[serde(skip_serializing_if = "Option::is_none")]
    pub topic: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub topic_by: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub topic_at: Option<String>,
    pub unread: u32,
    pub mention: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mentions: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub severity: Option<Severity>,
    pub muted: bool,
    pub e2e: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pinned: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub presence: Option<String>,
    /// The nick this network knows the session by.
    ///
    /// One account can be on two networks under two names, which is what a bouncer is
    /// for: «is this row mine» is a question per network, not per session
    /// (`state::OwnNicks`). Absent means no `/boot` has said, and the caller's own nick is
    /// the only answer there is.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub own_nick: Option<String>,
    /// The clock as the list sorts on it, and the same instant in ms.
    pub last_activity: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_at: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub state: Option<WindowState>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub isupport: Option<Isupport>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub channel_modes: Option<ModeState>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub channel_created_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub umodes: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub supported_umodes: Option<Vec<String>>,
    pub members: Vec<Member>,
}

impl Window {
    /// A window as `/boot` would create it: no state, no topic, no modes.
    ///
    /// A name beginning with a channel sigil is a channel and anything else is a
    /// conversation, which is the same rule the wire's own window payloads follow.
    ///
    /// The sigils are the **wide** set (RFC 2812 §2.3.1): a name carries no `CHANTYPES`
    /// with it, and a network that publishes `+` or `!` would otherwise see the window it
    /// just had joined drawn as a conversation — no rail, no channel menu, no topic —
    /// while the same window read from `/boot` was the channel it is.
    /// The windows a `/boot` answer says exist, in the shape the fold reads.
    ///
    /// The rule is `tazzina_doors::boot_fold::with_boot`'s, because the two lists must
    /// agree: every channel the server declares (a channel by its own word, whatever
    /// marker it wears) and every name that only has history (a conversation, which has
    /// no channel entry). A network's `$server` is not one of these — it is not a
    /// conversation and `/boot` never lists it — and it is minted by the first frame
    /// that speaks on its topic.
    ///
    /// It exists because a session that did not know them answered `untouched` to every
    /// frame about a `/boot` window: no row, no roster, no counter, until the server
    /// happened to re-mint the window from `members_seeded`.
    pub fn of_boot(boot: &crate::wire::Boot) -> Vec<Window> {
        let mut slugs: Vec<&str> = boot.networks.iter().map(|network| network.slug.as_str()).collect();
        for slug in boot.channels.keys().chain(boot.heads.keys()) {
            if !slugs.contains(&slug.as_str()) {
                slugs.push(slug);
            }
        }
        let mut windows = Vec::new();
        for slug in slugs {
            let mut names: Vec<&str> = Vec::new();
            for channel in boot.channels.get(slug).into_iter().flatten() {
                if !names.contains(&channel.name.as_str()) {
                    names.push(&channel.name);
                }
            }
            for name in boot.heads.get(slug).into_iter().flat_map(|heads| heads.keys()) {
                // A name with no sigil lives only in `heads`: a conversation.
                if !names.contains(&name.as_str()) && !Self::looks_like_a_channel(name) {
                    names.push(name);
                }
            }
            for name in names {
                let mut window = Window::blank(slug, name);
                window.network_id = boot
                    .networks
                    .iter()
                    .find(|network| network.slug == slug)
                    .map(|network| network.id);
                windows.push(window);
            }
        }
        windows
    }

    /// Whether a bare name can only be a channel: the RFC 2812 §2.3.1 wide marker set,
    /// which is the one `Window::blank` classifies by.
    fn looks_like_a_channel(name: &str) -> bool {
        matches!(
            name.chars().next(),
            Some('#') | Some('&') | Some('+') | Some('!')
        )
    }

    pub fn blank(network: &str, name: &str) -> Window {
        Window {
            id: format!("{network}/{name}"),
            name: name.to_string(),
            network: network.to_string(),
            network_id: None,
            kind: if matches!(name.chars().next(), Some('#') | Some('&') | Some('+') | Some('!'))
            {
                WindowKind::Channel
            } else {
                WindowKind::Dm
            },
            topic: None,
            topic_by: None,
            topic_at: None,
            unread: 0,
            mention: false,
            mentions: None,
            severity: None,
            muted: false,
            e2e: false,
            pinned: None,
            presence: None,
            last_activity: String::new(),
            last_at: None,
            state: None,
            isupport: None,
            channel_modes: None,
            channel_created_at: None,
            umodes: None,
            supported_umodes: None,
            own_nick: None,
            members: Vec::new(),
        }
    }
}

/// One row in a thread.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Message {
    pub id: String,
    pub window_id: String,
    pub author: String,
    /// The clock as it was first drawn; a row with `at` is re-rendered from it.
    pub time: String,
    /// The row's own instant, in epoch ms — `server_time` × 1000. Kept because the clock
    /// format is a **preference**: a row frozen into a string cannot answer a reader who
    /// moves the setting.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub at: Option<i64>,
    pub body: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub own: Option<bool>,
    /// `message` or `system`; absent on the server's own words.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub e2e: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mention: Option<bool>,
    /// The kind the server spelled, when it is not a `privmsg`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub wire: Option<String>,
    /// Present on a system row that came from the wire, never on a local notice.
    ///
    /// The text in `body` is a snapshot in the language of the moment it arrived; the
    /// event is what a thread re-reads when the reader switches language. The Rust fold
    /// therefore leaves `body` **empty** on a phrased row and ships the event: words are
    /// the renderer's job, and this is where that boundary is written down.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub event: Option<MessageEvent>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MessageEvent {
    pub kind: String,
    pub sender: String,
    /// The row's own `meta`, as the server sent it: the arguments a system line needs
    /// (`args`, `member_modes`, `modes`) and nothing this client guessed.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub meta: Option<serde_json::Value>,
}

impl Message {
    /// A row with its identity and nothing else.
    ///
    /// What `/boot` tells this side about a row is an id in a window; the words are
    /// `phrased.rs`'s at render time, and a row the session only has to *count* needs no
    /// more than this.
    pub fn bare(window_id: impl Into<String>, id: impl Into<String>) -> Message {
        Message {
            id: id.into(),
            window_id: window_id.into(),
            author: String::new(),
            time: String::new(),
            at: None,
            body: String::new(),
            own: None,
            kind: None,
            e2e: None,
            mention: None,
            wire: None,
            event: None,
        }
    }
}

/// What one frame did, in the shape the UI already applies (`live.ts`'s `Applied`).
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Applied {
    /// The windows after the frame — the whole list, because a fold over one window is
    /// still a list and handing back a sparse answer would make every caller merge.
    pub windows: Vec<Window>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub row: Option<Message>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rows: Option<Vec<Message>>,
    /// Whether the window list itself changed, as opposed to a row landing in one.
    pub changed: bool,
    /// The bearer was severed: the caller goes back to the door.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub severed: Option<bool>,
    /// `/me`'s badge, when the server pushed a count instead of a row.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub badge: Option<u32>,
    /// A `window_counts` frame landed; the caller re-reads `/me` once the burst is over.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub counts: Option<bool>,
    /// The nick a rename put on this session, and the network that renamed us: the
    /// nick is the app's, and a client with two networks has two of them.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub own_nick: Option<OwnNick>,
    /// The credential's state moved: the row `/networks` would answer with, folded instead
    /// of re-read, because a badge that waits for a round trip shows the old state.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub network_state: Option<NetworkState>,
    /// `connecting` / `connected`, for the badge only. Not a state: the state arrives on
    /// its own event, and a client that stored this one would report a link as a
    /// credential.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub progress: Option<Progress>,
    /// The attached set or the channel set moved: re-read `/boot` and `/networks`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub networks_changed: Option<bool>,
    /// The archive listing moved, on the network named.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub archive_changed: Option<ArchiveChanged>,
    /// The per-network keepnick value, as a switch a settings pane draws.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub keep_nick: Option<KeepNick>,
    /// A watch-frame payload, handed up raw: the app holds the id → slug pairs.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub watch: Option<serde_json::Value>,
    /// A DCC frame, handed up raw: the banner files it under the window it names.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dcc: Option<serde_json::Value>,
    /// A frame that names something rather than changing a window: a whois, a
    /// `NAMES` burst, a settings push, a scan. The windows are untouched.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub frame: Option<crate::digest::Frame>,
    /// The windows this frame brought into being or reopened: the relay joined its
    /// topics at connect time, so it has to be told about these or they would never
    /// carry a line. A list, because one frame can mint more than one — a
    /// `query_windows_list` from another device carries every conversation at once.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub opened: Vec<Opened>,
    /// Ids the scrollback ceiling forgot (`thread::Thread`): the shell draws from its
    /// own array, so it can only let go of a row this session names.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub trimmed: Option<Vec<String>>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Opened {
    pub network: String,
    pub window: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OwnNick {
    pub network_id: Option<i64>,
    pub nick: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NetworkState {
    pub slug: String,
    pub state: String,
    pub reason: Option<String>,
    pub nick: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    pub slug: String,
    pub state: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveChanged {
    pub slug: String,
    pub target: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KeepNick {
    pub slug: String,
    pub keep_nick: bool,
}

impl Applied {
    /// Nothing changed: the answer for a frame that names nothing this client holds.
    pub fn untouched(windows: Vec<Window>) -> Applied {
        Applied {
            windows,
            ..Applied::default()
        }
    }

    pub fn changed(windows: Vec<Window>) -> Applied {
        Applied {
            windows,
            changed: true,
            ..Applied::default()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_sigil_the_rfc_allows_makes_a_channel() {
        // A name carries no `CHANTYPES`: a network that publishes `+` or `!` had the
        // window it just joined drawn as a conversation, with no rail and no menu, while
        // `/boot` called the same window a channel.
        for name in ["#tazzina", "&altro", "+prova", "!gruppo"] {
            assert_eq!(Window::blank("azzurra", name).kind, WindowKind::Channel, "{name}");
        }
        assert_eq!(Window::blank("azzurra", "pippo").kind, WindowKind::Dm);
    }

    #[test]
    fn a_channel_name_makes_a_channel_and_anything_else_a_conversation() {
        assert_eq!(
            Window::blank("azzurra", "#tazzina").kind,
            WindowKind::Channel
        );
        assert_eq!(Window::blank("azzurra", "&altro").kind, WindowKind::Channel);
        assert_eq!(Window::blank("azzurra", "vjt").kind, WindowKind::Dm);
        assert_eq!(Window::blank("azzurra", "#a").id, "azzurra/#a");
    }

    #[test]
    fn a_window_serialises_with_the_names_the_components_read() {
        let window = Window::blank("azzurra", "#tazzina");
        let value = serde_json::to_value(&window).expect("json");
        assert_eq!(value["kind"], "channel");
        assert_eq!(value["id"], "azzurra/#tazzina");
        // An absent fact is absent, not `null`: «the server has not said» and «the server
        // says none» are two different screens.
        assert!(value.get("topic").is_none());
        assert!(value.get("state").is_none());
        assert_eq!(value["unread"], 0);
    }

    #[test]
    fn a_message_keeps_the_instant_separate_from_the_clock_it_was_drawn_with() {
        let row = Message {
            id: "1".into(),
            window_id: "azzurra/#a".into(),
            author: "vjt".into(),
            time: "12:00".into(),
            at: Some(1_700_000_000_000),
            body: "ciao".into(),
            own: Some(false),
            kind: Some("message".into()),
            e2e: None,
            mention: None,
            wire: None,
            event: None,
        };
        let value = serde_json::to_value(&row).expect("json");
        assert_eq!(value["windowId"], "azzurra/#a");
        assert_eq!(value["at"], 1_700_000_000_000i64);
        // The preference-driven fields are absent, so the renderer's fallback is used.
        assert!(value.get("e2e").is_none());
    }

    #[test]
    fn untouched_and_changed_differ_only_in_the_flag_they_exist_for() {
        let windows = vec![Window::blank("azzurra", "#a")];
        let same = Applied::untouched(windows.clone());
        assert!(!same.changed);
        assert!(same.row.is_none());
        let changed = Applied::changed(windows);
        assert!(changed.changed);
        // And an untouched answer still carries the list: a caller that spread it would
        // otherwise wipe every window.
        assert_eq!(changed.windows.len(), 1);
    }
}
