//! The fold: one frame from the socket, and what the screen should do with it.
//!
//! This is `live.ts`'s `applyLive`, moved to Rust a kind at a time. The rule that makes the
//! move possible without a rewrite of the components is that the answer keeps the **same
//! shape**: `Applied`, camelCase, an absent field rather than `null`, and the whole window
//! list in every answer (a fold over one window is still a list, and a sparse answer would
//! make every caller merge).
//!
//! It is now the whole fold: every kind `live.ts` knew — the credential's state, the
//! network's own facts, the channel's mode set and creation time, a rename, the three
//! «re-read the surfaces» instructions, the rows, the digests (`digest.rs`), and the two
//! families the app folds itself (`watch`, `dcc`). What a row *says* is not here: the
//! sentence is i18n and the clock is the reader's, so a phrased row leaves `body` empty
//! and carries its `event` instead (`systemLine` in the UI does the words).
//!
//! A kind nobody knows still comes back untouched, which is safe for a frame that changes
//! nothing and a lie for one that does. The list of those kinds is not in this tree — the
//! protocol document is upstream — so it is **measured** instead of read: [`unknown_kinds`]
//! remembers every kind that reached the fallthrough, and the fallthrough prints it once.
//! Run the client against a live server for a while and the list writes itself.

use std::collections::BTreeSet;
use std::sync::{Mutex, OnceLock};

use serde_json::{json, Value};

use crate::digest;
use crate::isupport;
use crate::isupport::ranks_of;
use crate::mode::ModeState;
use crate::window::{
    Applied, ArchiveChanged, KeepNick, Message, MessageEvent, NetworkState, Opened, OwnNick,
    Progress, Severity, Window, WindowKind, WindowState,
};

/// Every kind this build was handed and could not fold, in the order it first
/// arrived.
///
/// The protocol document is upstream of this tree, so the set of kinds this client
/// must know cannot be read here — and a kind that changes state while answering
/// `untouched` fails silently, which is the worst way to find out. So the fallthrough
/// writes the name down (and prints it once, on stderr, where a `cargo run` shows it),
/// and a session against a live server turns «I hope we know them all» into a list.
fn ledger() -> &'static Mutex<BTreeSet<String>> {
    static LEDGER: OnceLock<Mutex<BTreeSet<String>>> = OnceLock::new();
    LEDGER.get_or_init(|| Mutex::new(BTreeSet::new()))
}

/// The kind was not folded: remember it, and say so once.
fn note_unknown(kind: &str) {
    let Ok(mut known) = ledger().lock() else { return };
    if known.insert(kind.to_string()) {
        // One line per kind per process: a frame that arrives with every reconnect
        // is not a wall of the same sentence.
        eprintln!("tazzina: kind `{kind}` is not folded by this build: it changes nothing on screen");
    }
}

/// What this process was handed and did not fold, sorted.
pub fn unknown_kinds() -> Vec<String> {
    ledger()
        .lock()
        .map(|known| known.iter().cloned().collect())
        .unwrap_or_default()
}

/// The window a network talks to itself in — the channel topic the shells join as
/// `$server`, and where a network's own news lands.
pub const SERVER_WINDOW: &str = "$server";

/// The kinds a row can have and still be a person speaking, plus the server's own words.
pub fn is_speech(kind: &str) -> bool {
    matches!(kind, "privmsg" | "notice" | "action")
}

/// The kinds the renderer can phrase from the event alone.
///
/// The sentence is the renderer's job (`systemLine` lives with the translations); the fold
/// only has to say whether a row with an empty body is something to draw or nothing. A row
/// whose kind nobody knows and whose body is empty is dropped — inventing a sentence for it
/// would be worse than the silence.
pub fn is_phrased(kind: &str) -> bool {
    matches!(
        kind,
        "join"
            | "part"
            | "quit"
            | "kick"
            | "mode"
            | "topic"
            | "nick_change"
            | "invite"
            | "away"
            | "unaway"
            | "server_event"
            | "error"
            | "notice"
    )
}

/// One frame's topic, split the way grappa spells it — by `event::parse_topic`, which is
/// the only parser this tree has.
///
/// The duplicate that used to live here split on the **first** `:` and `/`, so
/// `grappa:user:vjt/network:azzurra/channel:#tazzina` answered the whole tail as the
/// window's name and no network at all. The two pushes that name their window only on the
/// topic — `read_cursor_set`, which carries no `channel`, and `window_counts`, which
/// carries a `channel` but no `network` — therefore matched nothing, and a badge neither
/// moved nor cleared while the socket was open (`docs/STATE.md` §5.19, §5.39).
fn parsed(topic: &str) -> Option<crate::event::ParsedTopic> {
    crate::event::parse_topic(topic)
}

/// Whose rows are whose: the nick this session writes with, and the nick each network
/// knows it by.
///
/// One account can be connected to two networks under two names — that is what a bouncer
/// is for — and `own` is a question per network. A single session-wide nick (the first
/// one `/boot` carried) left every line written on the second network looking like somebody
/// else's, and the member list's «what may I do» blind there too (`roster::PLAIN`).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct OwnNicks {
    /// The nick the account writes with, when no network says otherwise.
    session: Option<String>,
    /// `(network slug, the nick there)`, as `/boot` answered it.
    per_network: Vec<(String, String)>,
}

impl OwnNicks {
    /// Nobody: a fold with no `/boot` behind it (`apply`), which says `own: false` rather
    /// than guessing.
    pub fn none() -> OwnNicks {
        OwnNicks::default()
    }

    /// One nick for the whole account: the answer before `/boot` has said more.
    pub fn one(nick: impl Into<String>) -> OwnNicks {
        OwnNicks {
            session: Some(nick.into()),
            per_network: Vec::new(),
        }
    }

    /// The same, plus what one network calls this session.
    pub fn with(mut self, network: impl Into<String>, nick: impl Into<String>) -> OwnNicks {
        let network = network.into();
        let nick = nick.into();
        if nick.is_empty() {
            return self;
        }
        match self.per_network.iter_mut().find(|(known, _)| *known == network) {
            Some(entry) => entry.1 = nick,
            None => self.per_network.push((network, nick)),
        }
        self
    }

    /// The account's own fallback nick, keeping whatever each network said.
    ///
    /// A rename arrives per network (`own_nick_changed` names an id); one that names a
    /// network this session cannot resolve is the account's, and it must not wipe the
    /// per-network answers that are already right.
    pub fn renamed(mut self, nick: impl Into<String>) -> OwnNicks {
        self.session = Some(nick.into());
        self
    }

    /// The nick on `network`: what that network calls this session, else the session's.
    pub fn on(&self, network: Option<&str>) -> Option<&str> {
        network
            .and_then(|slug| {
                self.per_network
                    .iter()
                    .find(|(known, _)| known == slug)
                    .map(|(_, nick)| nick.as_str())
            })
            .or(self.session.as_deref())
    }

    /// Whether `nick` is this session, on `network`.
    ///
    /// IRC names are case-insensitive, so the comparison folds — the wire keeps its own
    /// spelling and a client that compared bytes left `Pluto`'s lines as somebody else's.
    pub fn is_me(&self, network: Option<&str>, nick: &str) -> bool {
        match self.on(network) {
            Some(ours) => same_nick(ours, nick),
            None => false,
        }
    }
}

/// Two IRC names are the same name without regard to case.
///
/// ASCII folding only: grappa folds `A-Z` server-side, and Unicode case folding would call
/// two different nicks one (`İ` is not `i` on a wire that never folds it).
pub fn same_nick(left: &str, right: &str) -> bool {
    left.eq_ignore_ascii_case(right)
}

/// The same question, answered with the network's own folding (`casemapping`).
///
/// `rfc1459` — what the ircds this client has met advertise — calls `anna[` and `anna{` one
/// person, and a byte comparison left a second copy of that member in the rail. With no
/// table the answer is the ASCII fold, which is what the wire itself does.
pub fn same_nick_on(
    left: &str,
    right: &str,
    table: Option<&crate::isupport::Isupport>,
) -> bool {
    match table {
        Some(table) => crate::isupport::same_in(left, right, &table.casemapping),
        None => same_nick(left, right),
    }
}

/// Fold one event into the screen's state.
///
/// `topic` is the Phoenix topic the frame arrived on, `payload` the event body. A payload
/// without a `kind` is not an event and changes nothing.
pub fn apply(topic: &str, payload: &Value, windows: Vec<Window>) -> Applied {
    apply_with(topic, payload, windows, None, &[])
}

/// The same fold, told which nick is ours — a row is «mine» by that comparison alone, and
/// without it every line of our own reads as somebody else's.
pub fn apply_as(
    topic: &str,
    payload: &Value,
    windows: Vec<Window>,
    own_nick: Option<&str>,
) -> Applied {
    apply_with(topic, payload, windows, own_nick, &[])
}

/// The full fold: our nick, and the id → slug pairs `/boot` gave.
///
/// The pairs are a parameter and not state because a network's number is only knowable
/// from `/boot`, and the fold must not grow a copy of what the caller already holds. A
/// window's own `network_id` is the second door, for a list pushed before `/boot` was
/// read — it still names a network the first window already knows.
pub fn apply_with(
    topic: &str,
    payload: &Value,
    windows: Vec<Window>,
    own_nick: Option<&str>,
    networks: &[(i64, String)],
) -> Applied {
    let own = match own_nick {
        Some(nick) => OwnNicks::one(nick),
        None => OwnNicks::none(),
    };
    apply_owned(topic, payload, windows, &own, networks)
}

/// The same fold, told whose rows are whose on **every** network the account is on.
pub fn apply_owned(
    topic: &str,
    payload: &Value,
    windows: Vec<Window>,
    own: &OwnNicks,
    networks: &[(i64, String)],
) -> Applied {
    let kind = payload.get("kind").and_then(Value::as_str).unwrap_or("");
    let parsed = parsed(topic);
    let network = payload
        .get("network")
        .and_then(Value::as_str)
        .or_else(|| parsed.as_ref().and_then(|parsed| parsed.network.as_deref()));

    match kind {
        "web_session_severed" => Applied {
            severed: Some(true),
            ..Applied::untouched(windows)
        },
        "connection_state_changed" => {
            let row = payload.get("network").filter(|row| row.is_object());
            let slug = payload
                .get("network_slug")
                .and_then(Value::as_str)
                .or_else(|| row.and_then(|row| row.get("slug")).and_then(Value::as_str))
                .unwrap_or("");
            let state = payload.get("to").and_then(Value::as_str).unwrap_or("");
            if slug.is_empty() || state.is_empty() {
                return Applied::untouched(windows);
            }
            Applied {
                network_state: Some(NetworkState {
                    slug: slug.to_string(),
                    state: state.to_string(),
                    reason: text(payload, "reason"),
                    nick: row
                        .and_then(|row| row.get("nick"))
                        .and_then(Value::as_str)
                        .map(str::to_string),
                }),
                ..Applied::untouched(windows)
            }
        }
        "connection_progress" => {
            let state = payload.get("state").and_then(Value::as_str).unwrap_or("");
            let Some(slug) = network else {
                return Applied::untouched(windows);
            };
            // Transient, and only two values are worth a dot: anything else is a state,
            // and states arrive on their own event.
            if state != "connecting" && state != "connected" {
                return Applied::untouched(windows);
            }
            Applied {
                progress: Some(Progress {
                    slug: slug.to_string(),
                    state: state.to_string(),
                }),
                ..Applied::untouched(windows)
            }
        }
        "network_attached" | "network_detached" | "channels_changed" => Applied {
            // Three frames, one instruction: re-read the surfaces that own the answer.
            networks_changed: Some(true),
            ..Applied::untouched(windows)
        },
        "archive_changed" | "archive_purged" => {
            let slug = payload
                .get("network_slug")
                .and_then(Value::as_str)
                .unwrap_or("");
            if slug.is_empty() {
                return Applied::untouched(windows);
            }
            Applied {
                archive_changed: Some(ArchiveChanged {
                    slug: slug.to_string(),
                    target: text(payload, "target"),
                }),
                ..Applied::untouched(windows)
            }
        }
        "keep_nick_changed" => {
            let slug = payload
                .get("network_slug")
                .and_then(Value::as_str)
                .unwrap_or("");
            let Some(keep) = payload.get("keep_nick").and_then(Value::as_bool) else {
                return Applied::untouched(windows);
            };
            if slug.is_empty() {
                return Applied::untouched(windows);
            }
            Applied {
                keep_nick: Some(KeepNick {
                    slug: slug.to_string(),
                    keep_nick: keep,
                }),
                ..Applied::untouched(windows)
            }
        }
        "isupport_changed" => {
            let Some(table) = isupport::fold(payload) else {
                return Applied::untouched(windows);
            };
            let Some(id) = payload.get("network_id").and_then(Value::as_i64) else {
                return Applied::untouched(windows);
            };
            let mut changed = false;
            let next: Vec<Window> = windows
                .into_iter()
                .map(|window| {
                    if window.network_id != Some(id) {
                        return window;
                    }
                    changed = true;
                    Window {
                        isupport: Some(table.clone()),
                        ..window
                    }
                })
                .collect();
            if changed {
                Applied::changed(next)
            } else {
                Applied::untouched(next)
            }
        }
        "own_nick_changed" => {
            // The nick is the app's, not a window's: it decides «is this row mine» in
            // every window at once, so it goes up rather than being folded here.
            match payload.get("nick").and_then(Value::as_str) {
                Some(nick) if !nick.is_empty() => Applied {
                    own_nick: Some(OwnNick {
                        network_id: payload.get("network_id").and_then(Value::as_i64),
                        nick: nick.to_string(),
                    }),
                    ..Applied::untouched(windows)
                },
                _ => Applied::untouched(windows),
            }
        }
        "channel_modes_changed" => {
            let Some(channel) = payload.get("channel").and_then(Value::as_str) else {
                return Applied::untouched(windows);
            };
            let Some(raw) = payload.get("modes").filter(|raw| raw.is_object()) else {
                return Applied::untouched(windows);
            };
            let Some(letters) = raw.get("modes").and_then(Value::as_array) else {
                return Applied::untouched(windows);
            };
            let letters: Vec<String> = letters
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect();
            let mut params = std::collections::BTreeMap::new();
            if let Some(map) = raw.get("params").and_then(Value::as_object) {
                for (letter, value) in map {
                    params.insert(letter.clone(), value.as_str().map(str::to_string));
                }
            }
            with_window(windows, network, channel, |window| Window {
                channel_modes: Some(ModeState {
                    letters: letters.clone(),
                    params: params.clone(),
                }),
                ..window.clone()
            })
        }
        "channel_created" => {
            let Some(channel) = payload.get("channel").and_then(Value::as_str) else {
                return Applied::untouched(windows);
            };
            let Some(created) = payload.get("created_at").and_then(Value::as_str) else {
                return Applied::untouched(windows);
            };
            with_window(windows, network, channel, |window| Window {
                channel_created_at: Some(created.to_string()),
                ..window.clone()
            })
        }
        // The five window states the wire pushes, and only those. `parted` is not one
        // of them, and `CLIENT_PROTOCOL.md` §9a says so twice: an own-PART archives the
        // window by **removing** it from the window-state map — absence is the signal,
        // and the `:part` row beside it is the feed line. The arm this used to carry
        // was drawn from a regex over the server's own comments.
        "joined" | "window_pending" | "window_invited" | "join_failed" | "kicked" => {
            let Some(state) = state_of(kind) else {
                return Applied::untouched(windows);
            };
            let Some(name) = payload
                .get("channel")
                .and_then(Value::as_str)
                .or_else(|| parsed.as_ref().and_then(|parsed| parsed.window.as_deref()))
            else {
                return Applied::untouched(windows);
            };
            let Some(slug) = network else {
                return Applied::untouched(windows);
            };
            let folded = name.to_ascii_lowercase();
            let at = windows
                .iter()
                .position(|window| window.network == slug && window.name.to_ascii_lowercase() == folded);
            // Only the five frames that say a channel **exists** may create a window;
            // everything else — a PART, a `closed` — is a fact about one, and a fact with
            // nothing to be about is dropped rather than turned into an empty row.
            let opens = matches!(
                state,
                WindowState::Pending
                    | WindowState::Invited
                    | WindowState::Joined
                    | WindowState::Failed
                    | WindowState::Kicked
            );
            let Some(at) = at else {
                if !opens {
                    return Applied::untouched(windows);
                }
                let mut next = windows;
                let mut window = Window::blank(slug, name);
                window.state = Some(state);
                // A window the fold brings into being needs the network's number as much
                // as a `/boot` one does: `isupport_changed` names a network by **id**, so
                // a channel opened by a live `joined` never received the 005 table — no
                // MODE dialog, `DEFAULT_RANKS` instead of the network's ladder, no
                // `nicklen`. The pairs `/boot` gave are the first door; a window of the
                // same network already open is the second.
                window.network_id = network_id_of(slug, &next, networks);
                next.push(window);
                let mut applied = Applied::changed(next);
                // The relay joined its topics at connect time, so it has to be told
                // about this window or it would never carry a line.
                applied.opened = vec![Opened {
                    network: slug.to_string(),
                    window: name.to_string(),
                }];
                applied.rows = state_row(kind, payload, &format!("{slug}/{name}"));
                return applied;
            };
            let mut next = windows;
            let mut window = next[at].clone();
            window.state = Some(state);
            // A PART or a KICK ends the traffic but keeps the thread: the rows are still
            // worth reading, so the window stays and only `state` moves.
            let id = window.id.clone();
            next[at] = window;
            let mut applied = Applied::changed(next);
            applied.rows = state_row(kind, payload, &id);
            applied
        }
        "window_invite_declined" => {
            // #976: the invite was refused — here or on another device — and the window
            // it drew is gone, not emptied: a declined invite lands in no state at all,
            // and a greyed pseudo-row is the very line the reader just took away. A
            // window that already joined is not an invite, and stays.
            let Some(name) = name(payload, parsed.as_ref()) else {
                return Applied::untouched(windows);
            };
            let Some(slug) = network else {
                return Applied::untouched(windows);
            };
            let folded = name.to_ascii_lowercase();
            let Some(at) = windows
                .iter()
                .position(|window| window.network == slug && window.name.to_ascii_lowercase() == folded)
            else {
                return Applied::untouched(windows);
            };
            if windows[at].state != Some(WindowState::Invited) {
                return Applied::untouched(windows);
            }
            let mut next = windows;
            next.remove(at);
            Applied::changed(next)
        }
        "message" => apply_row(payload, windows, own),
        "window_counts" => {
            let Some(name) = name(payload, parsed.as_ref()) else {
                return Applied::untouched(windows);
            };
            let Some(slug) = network else {
                return Applied::untouched(windows);
            };
            let mut applied = with_window(windows, Some(slug), name, |window| Window {
                unread: number(payload, "messages"),
                mentions: Some(number(payload, "mentions")),
                mention: number(payload, "mentions") > 0,
                severity: severity_of(payload.get("severity")),
                ..window.clone()
            });
            // A counts frame carries one window's counters and no badge: the subject's
            // total is a sum only the server can make, so the caller re-reads `/me`.
            applied.counts = applied.changed.then_some(true);
            applied
        }
        "read_cursor_set" => {
            let Some(name) = name(payload, parsed.as_ref()) else {
                return Applied::untouched(windows);
            };
            let mut applied = with_window(windows, network, name, |window| Window {
                unread: 0,
                mention: false,
                mentions: Some(0),
                severity: Some(Severity::None),
                ..window.clone()
            });
            // The frame that *lowers* a count is the one that most needs the badge re-read:
            // the subject's total is a sum only `/me` can make, and a read on another
            // device arrives exactly here. `window_counts` arms it; this one used to not.
            applied.counts = applied.changed.then_some(true);
            applied
        }
        "members_seeded" => {
            let Some(name) = name(payload, parsed.as_ref()) else {
                return Applied::untouched(windows);
            };
            with_window(windows, network, name, |window| Window {
                members: members_from(payload.get("members"), window.isupport.as_ref()),
                ..window.clone()
            })
        }
        "topic_changed" => {
            let Some(name) = name(payload, parsed.as_ref()) else {
                return Applied::untouched(windows);
            };
            let topic = payload.get("topic");
            with_window(windows, network, name, |window| Window {
                topic: Some(
                    topic
                        .and_then(|topic| topic.get("text"))
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string(),
                ),
                topic_by: topic
                    .and_then(|topic| topic.get("set_by"))
                    .and_then(nick_of),
                topic_at: topic
                    .and_then(|topic| topic.get("set_at"))
                    .and_then(Value::as_str)
                    .map(str::to_string),
                ..window.clone()
            })
        }
        // A network's own news: frames that are not a conversation but a fact about
        // one, and that land in `$server` where a connection's own words already go.
        // The row carries the event and the server's tokens; the sentence is the
        // renderer's, in the reader's language.
        "peer_away" => {
            // A bare 301 for a peer we messaged, once, and no «back» on the wire (§9a).
            // So it is one row in the conversation it concerns: a banner that never
            // clears would claim more than the wire can retract.
            let peer = text(payload, "peer").unwrap_or_default();
            let message = text(payload, "message").unwrap_or_default();
            if peer.is_empty() || message.is_empty() {
                return Applied::untouched(windows);
            }
            // The DM it is about, else the network's own window.
            let folded = peer.to_ascii_lowercase();
            let target = network.and_then(|slug| {
                windows
                    .iter()
                    .find(|window| {
                        window.network == slug
                            && window.kind == WindowKind::Dm
                            && window.name.to_ascii_lowercase() == folded
                    })
                    .or_else(|| {
                        windows
                            .iter()
                            .find(|window| window.network == slug && window.name == SERVER_WINDOW)
                    })
            });
            match target {
                Some(window) => {
                    let row = event_row(
                        &window.id,
                        "peer_away",
                        json!({ "peer": peer, "message": message }),
                    );
                    Applied {
                        rows: Some(vec![row]),
                        ..Applied::untouched(windows)
                    }
                }
                None => Applied::untouched(windows),
            }
        }
        "away_confirmed" => {
            // `{network (slug), state: present|away}`, and no reason: the reason is what
            // the client sent, so the row says which side of the line the session is on.
            let state = text(payload, "state").unwrap_or_default();
            if state != "present" && state != "away" {
                return Applied::untouched(windows);
            }
            server_event(windows, network, "away", json!({ "state": state }))
        }
        "e2e_send_dropped" => {
            // The only word a reader ever gets about a message the server accepted and
            // then lost: `202` means accepted, not delivered (§4f).
            let Some(dropped) = digest::dropped_of(payload) else {
                return Applied::untouched(windows);
            };
            server_event(
                windows,
                Some(dropped.network.as_str()),
                "e2e_dropped",
                json!({ "target": dropped.target, "msgid": dropped.msgid, "reason": dropped.reason }),
            )
        }
        "recover_progress" | "recover_result" => {
            // Ghost recovery (#581): the verb acks at once and the sequence arrives as
            // rows — one per step, then one terminal outcome. A name this build does not
            // know is not drawn: the steps are the server's, and inventing a sixth would
            // be drawing a sequence the client cannot know.
            let step = text(payload, "step").unwrap_or_default();
            let status = text(payload, "status").unwrap_or_default();
            let outcome = text(payload, "outcome").unwrap_or_default();
            let reason = text(payload, "reason");
            let event = if kind == "recover_progress" {
                let known =
                    ["identify", "register", "nick", "recover", "release"].contains(&step.as_str());
                let stated = ["running", "ok", "failed"].contains(&status.as_str());
                if !known || !stated {
                    return Applied::untouched(windows);
                }
                json!({ "step": step, "status": status, "reason": reason })
            } else {
                if outcome != "succeeded" && outcome != "failed" {
                    return Applied::untouched(windows);
                }
                json!({ "outcome": outcome, "reason": reason })
            };
            server_event(
                windows,
                network,
                if kind == "recover_progress" {
                    "recover_progress"
                } else {
                    "recover_result"
                },
                event,
            )
        }
        "mentions_bundle" => {
            // What arrived while you were away, per network, as one flat list: each row
            // names its own window, and muted conversations are already dropped
            // upstream. It lands in `$server`, where a network's own news already goes.
            let list = payload
                .get("messages")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            let mut rows = Vec::new();
            let Some(window) = server_of(&windows, network) else {
                return Applied::untouched(windows);
            };
            rows.push(event_row(
                &window.id,
                "mentions_head",
                json!({
                    "count": list.len(),
                    "away_started_at": text(payload, "away_started_at"),
                    "away_ended_at": text(payload, "away_ended_at"),
                }),
            ));
            for entry in &list {
                let where_ = entry
                    .get("dm_with")
                    .and_then(Value::as_str)
                    .map(str::to_string)
                    .or_else(|| {
                        entry.get("channel").map(|channel| match channel {
                            Value::String(text) => text.clone(),
                            other => other.to_string(),
                        })
                    })
                    .unwrap_or_default();
                let sender = entry.get("sender").and_then(Value::as_str).unwrap_or("");
                // A row with no window and no sender is not one a reader can act on.
                if where_.is_empty() || sender.is_empty() {
                    continue;
                }
                rows.push(event_row(
                    &window.id,
                    "mentions_row",
                    json!({
                        "where": where_,
                        "sender": sender,
                        "body": entry.get("body").and_then(Value::as_str),
                        "server_time": entry.get("server_time"),
                    }),
                ));
            }
            if payload.get("truncated").and_then(Value::as_bool) == Some(true) {
                // A cap the server hit is a fact the reader needs: «that is all» and
                // «that is all I looked at» are different sentences.
                rows.push(event_row(&window.id, "mentions_truncated", json!({})));
            }
            Applied {
                rows: Some(rows),
                ..Applied::untouched(windows)
            }
        }
        "links_bundle" => {
            // The network's mesh: a topology is a set of nodes, so it is one row per
            // server, in the order the ircd sent them. A restricted network answers an
            // empty bundle — hiding the topology is a legitimate answer — so the empty
            // case has to say something rather than leave the window silent.
            let entries = objects(payload, "entries");
            let mask = text(payload, "mask").filter(|mask| !mask.is_empty());
            let Some(window) = server_of(&windows, network) else {
                return Applied::untouched(windows);
            };
            let mut rows = vec![event_row(
                &window.id,
                "links_head",
                json!({ "count": entries.len(), "mask": mask }),
            )];
            if entries.is_empty() {
                rows.push(event_row(&window.id, "links_empty", json!({})));
            } else {
                for entry in &entries {
                    rows.push(event_row(
                        &window.id,
                        "links_row",
                        json!({
                            "server": entry.get("server").and_then(Value::as_str),
                            "linked_to": entry.get("linked_to").and_then(Value::as_str),
                            "hopcount": entry.get("hopcount").and_then(Value::as_i64),
                            "description": entry.get("description").and_then(Value::as_str),
                        }),
                    ));
                }
            }
            Applied {
                rows: Some(rows),
                ..Applied::untouched(windows)
            }
        }
        "server_reply" => {
            // A `/info`, `/version`, `/motd` or `/admin` answer: the lines are the
            // server's own text in wire order, never re-flowed here, because a MOTD's
            // shapes are the network's and not ours.
            let source = text(payload, "source").unwrap_or_default();
            let lines: Vec<&str> = payload
                .get("lines")
                .and_then(Value::as_array)
                .map(|lines| lines.iter().filter_map(Value::as_str).collect())
                .unwrap_or_default();
            if source.is_empty() || lines.is_empty() {
                return Applied::untouched(windows);
            }
            let Some(window) = server_of(&windows, network) else {
                return Applied::untouched(windows);
            };
            let mut rows = vec![event_row(
                &window.id,
                "server_reply",
                json!({ "source": source.to_uppercase() }),
            )];
            for line in lines {
                // No event: the words *are* the row.
                rows.push(Message {
                    body: line.to_string(),
                    ..event_row(&window.id, "", json!({}))
                });
            }
            Applied {
                rows: Some(rows),
                ..Applied::untouched(windows)
            }
        }
        "umode_changed" | "supported_umodes_changed" => {
            // Our own modes, per network, on the user topic: `umode_changed` is what is
            // set now, `supported_umodes_changed` what the network would accept. The
            // event names the network by **id**, so `/boot`'s pairs turn it into a slug.
            let modes: Vec<String> = payload
                .get("modes")
                .and_then(Value::as_array)
                .map(|modes| {
                    modes
                        .iter()
                        .filter_map(Value::as_str)
                        .map(str::to_string)
                        .collect()
                })
                .unwrap_or_default();
            // The event names the network by **id** and never by slug (§3), so the
            // window that carries that id is the answer, and `/boot`'s pairs are only
            // needed by a session whose windows were never stamped.
            let id = payload.get("network_id").and_then(Value::as_i64);
            let slug = |id: i64| {
                networks
                    .iter()
                    .find(|(known, _)| *known == id)
                    .map(|(_, slug)| slug.clone())
            };
            // The id is on the windows `/boot` stamped, and the name is the one window
            // per network the row belongs to; a session that was never stamped (or a
            // frame that named no id) still resolves through `/boot`'s pairs, and a
            // frame that names the slug at all is the last road.
            let window = id
                .and_then(|id| {
                    windows
                        .iter()
                        .find(|window| window.name == SERVER_WINDOW && window.network_id == Some(id))
                })
                .or_else(|| {
                    let slug = id.and_then(slug).or_else(|| network.map(str::to_string))?;
                    server_of(&windows, Some(&slug))
                });
            let Some(window) = window else {
                return Applied::untouched(windows);
            };
            let supported = kind == "supported_umodes_changed";
            let target = window.id.clone();
            let next: Vec<Window> = windows
                .iter()
                .map(|candidate| {
                    if candidate.id != target {
                        return candidate.clone();
                    }
                    let mut candidate = candidate.clone();
                    // Both land on the window, because the umode dialog needs both: the
                    // supported list to know which switches exist, this one which are on.
                    if supported {
                        candidate.supported_umodes = Some(modes.clone());
                    } else {
                        candidate.umodes = Some(modes.clone());
                    }
                    candidate
                })
                .collect();
            let row = event_row(&target, "umode", json!({ "modes": modes }));
            Applied {
                windows: next,
                row: Some(row),
                changed: !supported,
                ..Applied::untouched(windows)
            }
        }

        "query_windows_list" => {
            // The open conversations, pushed at every join and after every open or close.
            // Measured on the local grappa: `{windows: {"1": [{network_id: 1,
            // target_nick: "pluto", opened_at: …}]}}` — the map is keyed by the network's
            // **numeric id as a string**, and the entry repeats it beside the nick.
            let Some(listed) = payload.get("windows").and_then(Value::as_object) else {
                return Applied::untouched(windows);
            };
            let slug_of = |id: i64, windows: &[Window]| -> Option<String> {
                networks
                    .iter()
                    .find(|(known, _)| *known == id)
                    .map(|(_, slug)| slug.clone())
                    .or_else(|| {
                        windows
                            .iter()
                            .find(|window| window.network_id == Some(id))
                            .map(|window| window.network.clone())
                    })
            };
            let mut copy = windows.clone();
            // The windows this frame brings into being or reopens: each one owes a topic,
            // and a relay that only heard about the first would carry nothing for the
            // rest (§7: a window born from a frame is a subscription the shell must
            // write, or it stays mute for the session).
            let mut owed: Vec<Opened> = Vec::new();
            // What the server says it holds, as `slug\0folded nick`: the list is the whole
            // set and not a delta, so both directions are readable off it.
            let mut held: std::collections::HashSet<String> = std::collections::HashSet::new();
            for (key, entries) in listed {
                let Some(entries) = entries.as_array() else {
                    continue;
                };
                for entry in entries {
                    let target = entry
                        .get("target_nick")
                        .and_then(Value::as_str)
                        .unwrap_or("");
                    if target.is_empty() {
                        continue;
                    }
                    let lower = target.to_ascii_lowercase();
                    // A key that is not a number is a slug: an older server named the
                    // network instead of numbering it, and the name is used as it stands.
                    let numbered = entry
                        .get("network_id")
                        .and_then(Value::as_i64)
                        .or_else(|| key.parse::<i64>().ok());
                    let (slug, id) = match numbered {
                        Some(id) => match slug_of(id, &windows) {
                            Some(slug) => (slug, Some(id)),
                            None => continue,
                        },
                        None => (key.clone(), None),
                    };
                    if slug.is_empty() {
                        continue;
                    }
                    held.insert(format!("{slug}\u{0}{lower}"));
                    // The list carries the peer's canonical spelling, and a window opened
                    // by typing the nick is the same conversation: fold, or the list mints
                    // a twin for every nick with an uppercase letter.
                    if copy
                        .iter()
                        .any(|window| window.network == slug && window.name.to_ascii_lowercase() == lower)
                    {
                        continue;
                    }
                    let mut window = Window::blank(&slug, target);
                    window.network_id = id;
                    copy.push(window);
                    owed.push(Opened {
                        network: slug.clone(),
                        window: target.to_string(),
                    });
                }
            }
            // The other direction, which is what a second device makes visible: a
            // conversation the list no longer carries was closed, and this client is the
            // one that had not heard. It is **closed**, not dropped — the scrollback stays
            // readable and `/query` reopens it. Two are left alone: one already closed has
            // nothing to learn, and one with no row at all was minted a moment ago by a
            // `/query` typed here, and the push that follows that verb is what carries it.
            let mut changed = copy.len() != windows.len();
            let next: Vec<Window> = copy
                .into_iter()
                .map(|window| {
                    if window.kind != WindowKind::Dm {
                        return window;
                    }
                    let key = format!("{}\u{0}{}", window.network, window.name.to_ascii_lowercase());
                    if held.contains(&key) {
                        if window.state != Some(WindowState::Closed) {
                            return window;
                        }
                        changed = true;
                        // A conversation reopened on another device is a window this one
                        // had closed: its topic ended with the close, so it is owed again.
                        owed.push(Opened {
                            network: window.network.clone(),
                            window: window.name.clone(),
                        });
                        return Window {
                            state: None,
                            ..window
                        };
                    }
                    // `last_at` is the session's own answer to «has this window ever
                    // carried a row»; `last_activity` is the *rendered* clock, which only
                    // the webview writes — a gate on it was a gate that never opened, so a
                    // conversation closed on another device stayed open here.
                    if window.state == Some(WindowState::Closed) || window.last_at.is_none() {
                        return window;
                    }
                    changed = true;
                    Window {
                        state: Some(WindowState::Closed),
                        ..window
                    }
                })
                .collect();
            if !changed {
                return Applied::untouched(windows);
            }
            let mut applied = Applied::changed(next);
            applied.opened = owed;
            applied
        }
        // Two families that are not this fold's business at all: they ride the user
        // topic and the app folds them itself, because it holds the id → slug pairs the
        // REST calls need. Handed up raw rather than half-read.
        "notify_list" | "presence_snapshot" | "presence_changed" => Applied {
            watch: Some(payload.clone()),
            ..Applied::untouched(windows)
        },
        "dcc_offer" | "dcc_offer_resolved" => {
            // A consent prompt, held by the session until somebody answers or the hold
            // runs out (§4b). Not window state: the caller files it under the window the
            // payload names, and the banner comes down on the resolution whatever this
            // client clicked — the decision may have been taken on another device.
            Applied {
                dcc: Some(payload.clone()),
                ..Applied::untouched(windows)
            }
        }
        "e2e_pairing_offered" | "e2e_pairing_message" | "e2e_pairing_closed" => {
            // §4g. A reason this build does not know is carried as the server spelled
            // it: `closed`/`expired`/`replaced` are a closed set, and a client that
            // guessed would say a rendezvous was used when it went stale.
            let rendezvous_id = text(payload, "rendezvous_id").unwrap_or_default();
            if rendezvous_id.is_empty() {
                return Applied::untouched(windows);
            }
            match kind {
                "e2e_pairing_offered" => frame(windows, digest::Frame::PairingOffered {
                    rendezvous_id,
                    curve: text(payload, "curve").unwrap_or_default(),
                    expires_at: text(payload, "expires_at").unwrap_or_default(),
                }),
                "e2e_pairing_message" => frame(windows, digest::Frame::PairingMessage {
                    rendezvous_id,
                    seq: payload.get("seq").and_then(Value::as_i64).unwrap_or(0),
                    from: text(payload, "from").unwrap_or_default(),
                }),
                _ => frame(windows, digest::Frame::PairingClosed {
                    rendezvous_id,
                    reason: text(payload, "reason").unwrap_or_default(),
                }),
            }
        }
        // The digest kinds: a frame that names something instead of changing a window.
        // The reading rules live in `digest.rs`; here is only the decision of what a
        // frame is, and the frames that are there and wrong come back untouched.
        "whois_bundle" => frame(
            windows,
            digest::Frame::Whois {
                target: text(payload, "target").unwrap_or_default(),
                bundle: payload.clone(),
            },
        ),
        "whowas_bundle" => frame(
            windows,
            digest::Frame::Whowas {
                target: text(payload, "target").unwrap_or_default(),
                bundle: payload.clone(),
            },
        ),
        "names_reply" => frame(
            windows,
            digest::Frame::Names {
                network: network.unwrap_or_default().to_string(),
                channel: text(payload, "channel").unwrap_or_default(),
                members: objects(payload, "members"),
            },
        ),
        "who_reply" => frame(
            windows,
            digest::Frame::Who {
                target: text(payload, "target").unwrap_or_default(),
                users: objects(payload, "users"),
            },
        ),
        "lusers_bundle" => {
            // Twelve integers, and every key that is not a number is not a count. A
            // reported **zero** is a count and travels: `null` is the reply that did not
            // carry it, and a network with no operators answers `operators: 0` — which
            // the rows would otherwise draw as «—», a question the server answered.
            let counts: std::collections::BTreeMap<String, i64> = payload
                .as_object()
                .map(|block| {
                    block
                        .iter()
                        .filter_map(|(key, value)| Some((key.clone(), value.as_i64()?)))
                        .collect()
                })
                .unwrap_or_default();
            if counts.is_empty() {
                return Applied::untouched(windows);
            }
            frame(
                windows,
                digest::Frame::Lusers {
                    network: network.unwrap_or_default().to_string(),
                    counts,
                },
            )
        }
        "auto_away_debounce_changed"
        | "auto_away_reason_changed"
        | "quit_part_reason_changed"
        | "away_nick_suffix_changed" => match digest::settings_push(kind, payload) {
            Some(push) => frame(windows, digest::Frame::Setting { push }),
            None => Applied::untouched(windows),
        },
        "banlist_bundle" => {
            // `mode` is additive (#1251): a pre-#1251 server sends `b`'s rows and no
            // field, so an absent letter is the ban list and never a different one.
            frame(
                windows,
                digest::Frame::Banlist {
                    channel: text(payload, "channel").unwrap_or_default(),
                    mode: text(payload, "mode")
                        .filter(|mode| !mode.is_empty())
                        .unwrap_or_else(|| "b".to_string()),
                    entries: objects(payload, "entries"),
                },
            )
        }
        "session_identity_changed" => frame(
            windows,
            digest::Frame::Identity {
                network_id: payload
                    .get("network_id")
                    .and_then(Value::as_u64)
                    .unwrap_or(0),
                account: text(payload, "account"),
                // A boolean on the wire; a server that sent a word here would be one this
                // build does not know, and guessing `true` is the worse of the two mistakes.
                identified: payload
                    .get("identified")
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
            },
        ),
        "presence_error" => {
            let detail = text(payload, "detail").unwrap_or_default();
            // `reason` is a closed set with one member, and anything else is a server
            // this build does not know.
            let list_full = payload.get("reason").and_then(Value::as_str) == Some("list_full");
            if detail.is_empty() || !list_full {
                return Applied::untouched(windows);
            }
            frame(
                windows,
                digest::Frame::PresenceError {
                    network_id: payload
                        .get("network_id")
                        .and_then(Value::as_u64)
                        .unwrap_or(0),
                    detail,
                },
            )
        }
        "bundle_hash" => match digest::bundle_of(payload) {
            Some(bundle) => frame(
                windows,
                digest::Frame::Bundle {
                    hash: bundle.hash,
                    version: bundle.version,
                },
            ),
            None => Applied::untouched(windows),
        },
        "server_settings_changed" => frame(
            windows,
            digest::Frame::ServerFacts {
                facts: digest::facts_of(payload),
            },
        ),
        "no_such_nick" => frame(
            windows,
            digest::Frame::NoSuchNick {
                network: network.unwrap_or_default().to_string(),
                nick: text(payload, "nick").unwrap_or_default(),
            },
        ),
        "directory_progress" | "directory_complete" | "directory_failed" => {
            match digest::scan_of(kind, payload) {
                Some(scan) => frame(
                    windows,
                    digest::Frame::Directory {
                        network: network.unwrap_or_default().to_string(),
                        scan,
                    },
                ),
                None => Applied::untouched(windows),
            }
        }
        // The 341 is not on the wire at all: grappa answers an `INVITE` verb with this
        // frame on the **user** topic, named by slug.
        "invite_ack" => frame(
            windows,
            digest::Frame::InviteAck {
                network: network.unwrap_or_default().to_string(),
                channel: text(payload, "channel").unwrap_or_default(),
                peer: text(payload, "peer").unwrap_or_default(),
            },
        ),
        "e2e_request" | "e2e_request_gone" => {
            // Consent is a REST read on purpose, so the frame says which row changed.
            let id = payload
                .get("request")
                .and_then(|request| request.get("id"))
                .or_else(|| payload.get("id"))
                .and_then(Value::as_u64);
            match id {
                Some(id) => frame(
                    windows,
                    digest::Frame::E2eRequest {
                        network: network.unwrap_or_default().to_string(),
                        id,
                        gone: kind == "e2e_request_gone",
                    },
                ),
                None => Applied::untouched(windows),
            }
        }
        "e2e_message" => {
            let from_did = text(payload, "from_did").unwrap_or_default();
            let msgid = text(payload, "msgid").unwrap_or_default();
            if network.unwrap_or_default().is_empty() || from_did.is_empty() || msgid.is_empty() {
                return Applied::untouched(windows);
            }
            frame(
                windows,
                digest::Frame::E2eWhole {
                    network: network.unwrap_or_default().to_string(),
                    from_did,
                    msgid,
                },
            )
        }
        // The two halves of one announcement: a multi-line message is announced on its
        // first line and taken back if it never becomes whole.
        "e2e_incoming" | "e2e_incoming_lost" => {
            if let Some(arriving) = digest::arriving_of(payload) {
                return frame(windows, digest::Frame::E2eArriving { arriving });
            }
            match digest::lost_of(payload) {
                Some(lost) => frame(windows, digest::Frame::E2eLost { lost }),
                None => Applied::untouched(windows),
            }
        }
        "whois_avatar_ready" => {
            // A patch for a card already on screen, not a card of its own: the same
            // person arriving a second time with one field more.
            let slug = text(payload, "network").unwrap_or_default();
            let nick = text(payload, "nick").unwrap_or_default();
            let route = text(payload, "avatar_url").unwrap_or_default();
            if slug.is_empty() || nick.is_empty() || route.is_empty() {
                return Applied::untouched(windows);
            }
            frame(
                windows,
                digest::Frame::PeerAvatar {
                    network: slug,
                    nick,
                    route,
                },
            )
        }

        // A kind this build does not fold comes back untouched. Safe for a frame that
        // changes nothing, a lie for one that does — so the name is written down where
        // a session against a live server can turn it into a list (and `inventory`
        // below is the list the protocol document gives, checked against the arms).
        other => {
            note_unknown(other);
            Applied::untouched(windows)
        }
    }
}

/// A channel subscription's answer, when it carries the window's snapshot (#267).
///
/// The join reply for a channel topic is `{"status": "ok", "response":
/// {"window_counts": {…}}}`, and the counters are the ones the server has at
/// subscribe time — which is what gives a reconnected client a right badge without
/// asking `/me` per window. The window is the one the topic names; a reply that names
/// none, or names a window this client does not draw, changes nothing.
///
/// A refusal is not here: that is a sentence for the reader, and it travels as the
/// reply itself.
pub fn join_reply(topic: &str, payload: &Value, windows: Vec<Window>) -> Applied {
    if payload.get("status").and_then(Value::as_str) != Some("ok") {
        return Applied::untouched(windows);
    }
    let Some(counters) = payload
        .get("response")
        .and_then(|response| response.get("window_counts"))
        .filter(|counters| counters.is_object())
    else {
        return Applied::untouched(windows);
    };
    let Some(parsed) = crate::event::parse_topic(topic) else {
        return Applied::untouched(windows);
    };
    let (Some(slug), Some(name)) = (parsed.network, parsed.window) else {
        return Applied::untouched(windows);
    };
    let folded = name.to_ascii_lowercase();
    let Some(at) = windows
        .iter()
        .position(|window| window.network == slug && window.name.to_ascii_lowercase() == folded)
    else {
        return Applied::untouched(windows);
    };
    let mentions = number(counters, "mentions");
    let mut next = windows;
    next[at] = Window {
        unread: number(counters, "messages"),
        mentions: Some(mentions),
        mention: mentions > 0,
        severity: severity_of(counters.get("severity")),
        ..next[at].clone()
    };
    let mut applied = Applied::changed(next);
    // The same news a `window_counts` frame carries: the subject's total is a sum only
    // the server can make, so the caller re-reads `/me` once the burst is over.
    applied.counts = Some(true);
    applied
}

/// The name a frame names, when it names one: the payload's `channel` first, then the
/// channel topic's last segment. The topic is where `read_cursor_set` — which carries no
/// `channel` at all — says which window it is about.
fn name<'a>(payload: &'a Value, parsed: Option<&'a crate::event::ParsedTopic>) -> Option<&'a str> {
    payload
        .get("channel")
        .and_then(Value::as_str)
        .or_else(|| parsed.and_then(|parsed| parsed.window.as_deref()))
}

fn number(payload: &Value, key: &str) -> u32 {
    payload
        .get(key)
        .and_then(Value::as_u64)
        .unwrap_or(0)
        .min(u32::MAX as u64) as u32
}

fn severity_of(value: Option<&Value>) -> Option<Severity> {
    match value.and_then(Value::as_str) {
        Some("mention") => Some(Severity::Mention),
        Some("message") => Some(Severity::Message),
        Some("event") => Some(Severity::Event),
        Some("none") => Some(Severity::None),
        _ => None,
    }
}

/// The nick part of a mask: `tazzina!~u@host` is `tazzina`, and a bare nick is itself.
fn nick_of(value: &Value) -> Option<String> {
    let text = value.as_str()?;
    let nick = text.split('!').next().unwrap_or(text);
    (!nick.is_empty()).then(|| nick.to_string())
}

/// `{nick, modes: ["@"]}` → `{nick, mode: "@"}`, dropping a nick named twice, ranked by
/// the network's own order.
fn members_from(
    list: Option<&Value>,
    table: Option<&crate::isupport::Isupport>,
) -> Vec<crate::window::Member> {
    let ranks = ranks_of(table);
    let mut seen: std::collections::BTreeMap<String, crate::window::Member> =
        std::collections::BTreeMap::new();
    for row in list.and_then(Value::as_array).into_iter().flatten() {
        let Some(nick) = row.get("nick").and_then(Value::as_str) else {
            continue;
        };
        let modes: Vec<String> = row
            .get("modes")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .map(str::to_string)
            .collect();
        seen.insert(
            nick.to_string(),
            crate::window::Member {
                nick: nick.to_string(),
                mode: crate::isupport::prefix_in(&modes, &ranks),
            },
        );
    }
    seen.into_values().collect()
}

/// A person left, or was renamed: two facts a single window's roster cannot hold.
///
/// `quit` carries no `channel` at all and a `nick_change` names one, but the person is
/// in every window of that network where they were a member — and a roster is per
/// window. The arm that draws the row keeps the roster it names; this sweeps the rest,
/// or the ghost stays in the column and the member menu keeps offering `/op` and
/// `/kick` on a nick the ircd dropped, until the next subscribe reseeds it.
///
/// `to` is the new nick (a rename) or `None` (a departure). Answers whether any roster
/// moved, which is what makes the frame a change.
fn sweep_members(windows: &mut [Window], network: &str, sender: &str, to: Option<&str>) -> bool {
    let mut changed = false;
    for window in windows.iter_mut() {
        if window.network != network {
            continue;
        }
        let mut next: Vec<crate::window::Member> = Vec::with_capacity(window.members.len());
        let mut touched = false;
        for member in &window.members {
            if !same_nick_on(&member.nick, sender, window.isupport.as_ref()) {
                next.push(member.clone());
                continue;
            }
            touched = true;
            if let Some(to) = to {
                next.push(crate::window::Member {
                    nick: to.to_string(),
                    mode: member.mode.clone(),
                });
            }
        }
        if touched {
            window.members = next;
            changed = true;
        }
    }
    changed
}

/// **A row**: traffic in a window, or a fact about it that the row carries.
///
/// A row with no channel is the server talking about itself, and its window is the one the
/// network owns — the only place those lines are not thrown away.
fn apply_row(payload: &Value, windows: Vec<Window>, own: &OwnNicks) -> Applied {
    let Some(row) = payload.get("message").filter(|row| row.is_object()) else {
        return Applied::untouched(windows);
    };
    let kind = row.get("kind").and_then(Value::as_str).unwrap_or("");
    let sender = row.get("sender").and_then(Value::as_str).unwrap_or("");
    let body = row.get("body").and_then(Value::as_str).unwrap_or("");
    let network = row.get("network").and_then(Value::as_str);
    // Whose line this is depends on the **network** the row names: one account, two
    // connections, two nicks.
    let own_nick = own.on(network);

    if row.get("channel").and_then(Value::as_str).is_none() {
        let name = network.unwrap_or("");
        let readable = !body.trim().is_empty() || is_phrased(kind);
        if !readable {
            return Applied::untouched(windows);
        }
        let Some(server) = windows
            .iter()
            .find(|window| {
                window.kind == crate::window::WindowKind::Server && window.network == name
            })
            .map(|window| window.id.clone())
        else {
            return Applied::untouched(windows);
        };
        // A `quit` files itself here because it belongs to no channel: the sender left
        // every window of this network at once, so every roster of it lets the nick go.
        let mut next = windows;
        let changed = kind == "quit" && !sender.is_empty() && sweep_members(&mut next, name, sender, None);
        return Applied {
            row: Some(row_to_message(row, &server, own_nick)),
            changed,
            windows: next,
            ..Applied::default()
        };
    }

    // A DM row is addressed to *our own* nick with the peer in `dm_with`, while the window
    // is named after the peer: that match has to come first, or every private message
    // would look for a window called like us.
    let name = row
        .get("dm_with")
        .and_then(Value::as_str)
        .or_else(|| row.get("channel").and_then(Value::as_str))
        .unwrap_or("");
    let folded = name.to_ascii_lowercase();
    let Some(at) = windows.iter().position(|window| {
        window.name.to_ascii_lowercase() == folded && network.is_none_or(|slug| window.network == slug)
    }) else {
        return Applied::untouched(windows);
    };
    let mut next = windows;
    let target = next[at].clone();
    let mut changed = false;
    let mut appended: Option<Message> = None;
    let meta = row.get("meta");
    let args: Vec<String> = meta
        .and_then(|meta| meta.get("args"))
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(str::to_string)
        .collect();
    let mut window = target.clone();

    // Our own PART ends the window, whoever typed it: the session is out of the channel,
    // and grappa has archived it, so the row has no thread to be read in.
    if kind == "part" && own_nick.is_some_and(|ours| same_nick(ours, sender)) {
        next.remove(at);
        return Applied::changed(next);
    }

    match kind {
        // A `notice` is speech (`is_speech`) and often the only way services speak: a
        // channel notice that did not land as a row was a warning nobody saw until a
        // reload re-read the archive.
        "privmsg" | "action" | "notice" => {
            appended = Some(row_to_message(row, &target.id, own_nick));
            // The sortable stamp follows the printed clock: the list is ordered by what a
            // human just read, not by when the client happened to paint it.
            window.last_at = row.get("server_time").and_then(Value::as_i64);
            window.last_activity = String::new();
            changed = true;
        }
        "join" => {
            if !sender.is_empty()
                && !target
                    .members
                    .iter()
                    .any(|member| same_nick_on(&member.nick, sender, target.isupport.as_ref()))
            {
                let modes: Vec<String> = meta
                    .and_then(|meta| meta.get("modes"))
                    .and_then(Value::as_str)
                    .map(|letters| vec![letters.to_string()])
                    .unwrap_or_default();
                let mode = crate::isupport::prefix_in(&modes, &ranks_of(target.isupport.as_ref()));
                window.members = [
                    target.members.clone(),
                    vec![crate::window::Member {
                        nick: sender.to_string(),
                        mode,
                    }],
                ]
                .concat();
                changed = true;
            }
        }
        "part" | "quit" | "kick" => {
            let who = if kind == "kick" {
                args.first().map(String::as_str)
            } else {
                args.first().map(String::as_str).or(Some(sender))
            };
            if let Some(who) = who {
                let table = target.isupport.as_ref();
                if target
                    .members
                    .iter()
                    .any(|member| same_nick_on(&member.nick, who, table))
                {
                    window.members = target
                        .members
                        .iter()
                        .filter(|member| !same_nick_on(&member.nick, who, table))
                        .cloned()
                        .collect();
                    changed = true;
                }
            }
        }
        // A row's kind, not a push event: §9 lists `nick_change` as one of the values of
        // `message.kind`, and the old spelling `nick` never matched a row.
        "nick_change" => {
            if let (false, Some(to)) = (sender.is_empty(), args.first()) {
                window.members = target
                    .members
                    .iter()
                    .map(|member| crate::window::Member {
                        nick: if same_nick(&member.nick, sender) {
                            to.clone()
                        } else {
                            member.nick.clone()
                        },
                        mode: member.mode.clone(),
                    })
                    .collect();
                changed = true;
            }
        }
        "mode" => {
            // The server says what a member holds *now*; taking the requested letters
            // instead would put a `@` on a nick the ircd refused.
            let became = meta
                .and_then(|meta| meta.get("member_modes"))
                .and_then(Value::as_object)
                .cloned()
                .unwrap_or_default();
            if !became.is_empty() {
                let ranks = ranks_of(target.isupport.as_ref());
                let mut members: Vec<crate::window::Member> = target
                    .members
                    .iter()
                    .map(|member| {
                        // `member_modes` is keyed by the server's spelling of each nick:
                        // a byte lookup missed the member whose name this window spelled
                        // differently and then added a second copy of them.
                        let held = became.iter().find(|(nick, _)| same_nick(nick, &member.nick));
                        match held.map(|(_, modes)| modes).and_then(Value::as_array) {
                            Some(modes) => {
                                let modes: Vec<String> = modes
                                    .iter()
                                    .filter_map(Value::as_str)
                                    .map(str::to_string)
                                    .collect();
                                crate::window::Member {
                                    nick: member.nick.clone(),
                                    mode: crate::isupport::prefix_in(&modes, &ranks),
                                }
                            }
                            None => member.clone(),
                        }
                    })
                    .collect();
                // A mode row can name somebody the seeded list did not have.
                for (who, modes) in &became {
                    if target
                        .members
                        .iter()
                        .any(|member| same_nick(&member.nick, who))
                    {
                        continue;
                    }
                    let modes: Vec<String> = modes
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter_map(Value::as_str)
                        .map(str::to_string)
                        .collect();
                    members.push(crate::window::Member {
                        nick: who.clone(),
                        mode: crate::isupport::prefix_in(&modes, &ranks),
                    });
                }
                window.members = members;
                changed = true;
            }
        }
        "topic" => {
            window.topic = Some(body.to_string());
            changed = true;
        }
        _ => {}
    }

    // A row that is *about* the window rather than said in it — a join, a part, a kick,
    // a rename, a mode change, a new topic — is a row like any other: the kind, the
    // sender and the `meta` are the content and the catalogue writes the sentence
    // (`phrased.rs`, `systemLine`). Shaping it and then dropping it left the thread
    // missing exactly the lines the archive hands back on a reload.
    if appended.is_none() && is_phrased(kind) {
        appended = Some(row_to_message(row, &target.id, own_nick));
    }
    if !changed && appended.is_none() {
        return Applied::untouched(next);
    }
    next[at] = window;
    // A rename happened in one channel's row and in every channel the person is in: the
    // arm above moved this window's roster, and the rest of the network follows.
    if kind == "nick_change" && !sender.is_empty() {
        if let Some(to) = args.first() {
            let network = target.network.clone();
            changed |= sweep_members(&mut next, &network, sender, Some(to));
        }
    }
    Applied {
        windows: next,
        row: appended,
        changed,
        ..Applied::default()
    }
}

/// One wire row as the screen reads it.
///
/// The **words** and the **clock** are not made here: a phrased row ships its event and an
/// empty body, so the renderer can phrase it in the reader's language and re-phrase it when
/// they switch; `at` carries the instant and `time` is left empty for the same reason.
/// One wire row as the room holds it: id, window, `at`, and — for a kind the catalogue
/// phrases — the `event` and an empty body.
///
/// Shared with `/boot` (`tazzina_doors::boot_fold`), because a row from history and a row
/// from the socket are the same row: two shapers would drift the first time either moved.
pub fn row_to_message(row: &Value, window_id: &str, own_nick: Option<&str>) -> Message {
    let kind = row.get("kind").and_then(Value::as_str).unwrap_or("");
    let sender = row.get("sender").and_then(Value::as_str).unwrap_or("");
    let body = row.get("body").and_then(Value::as_str).unwrap_or("");
    let id = match row.get("id") {
        Some(Value::String(text)) => text.clone(),
        Some(other) => other.to_string(),
        None => String::new(),
    };
    let at = row
        .get("server_time")
        .and_then(Value::as_i64)
        .map(|seconds| {
            if seconds > 1_000_000_000_000 {
                seconds
            } else {
                seconds * 1000
            }
        });
    let base = Message {
        id,
        window_id: window_id.to_string(),
        author: String::new(),
        time: String::new(),
        at,
        body: String::new(),
        own: None,
        kind: Some("system".into()),
        e2e: None,
        mention: None,
        wire: None,
        event: None,
    };

    // An encrypted line is a CTCP `E2E` frame in the body: grappa keeps the cipher, and the
    // plaintext exists on the sending device only. The row ships as **sealed** — the msgid
    // is its identity, and it is what pairs it with a decrypted line the engine hands over
    // (`tazzina_doors::e2e_lines`) — and the body is not drawn: it is a frame, not a sentence.
    if let Some(frame) = crate::e2e::parse_frame(body) {
        return Message {
            event: Some(MessageEvent {
                kind: "e2e_sealed".into(),
                sender: sender.to_string(),
                meta: Some(serde_json::json!({
                    "msgid": frame.msgid,
                    "verb": frame.verb,
                    "index": frame.index,
                    "total": frame.total,
                })),
            }),
            wire: (!kind.is_empty()).then(|| kind.to_string()),
            ..base
        };
    }
    // `server_event` is where the server files its own words: there is no sentence to
    // compose, the text *is* the row.
    if kind == "server_event" && !body.trim().is_empty() {
        return Message {
            body: body.to_string(),
            wire: Some(kind.to_string()),
            ..base
        };
    }
    // A row that is not a person speaking is a *sentence about* the window: its kind and
    // its `meta` are the content, and the words are the catalogue's (`rows.join`,
    // `rows.kick`, …). The `body` such a row can carry is content too — a `part`'s or a
    // `quit`'s reason, a `topic`'s text — so it travels in `meta` under `body`, which is
    // where the renderer reads it.
    if !kind.is_empty() && !is_speech(kind) {
        let mut meta = row.get("meta").filter(|meta| meta.is_object()).cloned();
        if !body.trim().is_empty() {
            if let Value::Object(map) = meta.get_or_insert_with(|| json!({})) {
                map.insert("body".into(), Value::String(body.to_string()));
            }
        }
        return Message {
            event: Some(MessageEvent {
                kind: kind.to_string(),
                sender: sender.to_string(),
                meta,
            }),
            ..base
        };
    }
    Message {
        author: sender.to_string(),
        body: body.to_string(),
        // The network's own fold, not a byte comparison: the same file asks this question
        // with `same_nick` for a PART (§5.39), and one nick differing only in case made the
        // reader's own line somebody else's — bubble, rank and all.
        own: Some(own_nick.is_some_and(|ours| same_nick(ours, sender))),
        kind: Some("message".into()),
        wire: (!kind.is_empty() && kind != "privmsg").then(|| kind.to_string()),
        ..base
    }
}

fn state_of(kind: &str) -> Option<WindowState> {
    match kind {
        "joined" => Some(WindowState::Joined),
        "window_pending" => Some(WindowState::Pending),
        "window_invited" => Some(WindowState::Invited),
        "join_failed" => Some(WindowState::Failed),
        "kicked" => Some(WindowState::Kicked),
        _ => None,
    }
}

fn text(payload: &Value, key: &str) -> Option<String> {
    payload.get(key).and_then(Value::as_str).map(str::to_string)
}

/// Apply a change to the one window a frame names, on the network it names.
fn with_window(
    windows: Vec<Window>,
    network: Option<&str>,
    name: &str,
    change: impl Fn(&Window) -> Window,
) -> Applied {
    let folded = name.to_ascii_lowercase();
    let mut changed = false;
    let next: Vec<Window> = windows
        .into_iter()
        .map(|window| {
            let same_network = network.is_none_or(|slug| window.network == slug);
            if !same_network || window.name.to_ascii_lowercase() != folded {
                return window;
            }
            changed = true;
            change(&window)
        })
        .collect();
    if changed {
        Applied::changed(next)
    } else {
        Applied::untouched(next)
    }
}

/// A frame that names something: the windows are untouched, the digest is the answer.
///
/// A digest whose required fields are empty is not a digest — a whois about nobody
/// would open a card with no name on it — so it comes back untouched instead. The
/// check lives here rather than in `digest.rs` because «empty» is about this fold's
/// answer, not about the wire shape.
fn frame(windows: Vec<Window>, frame: digest::Frame) -> Applied {
    if frame.names_nothing() {
        return Applied::untouched(windows);
    }
    Applied {
        frame: Some(frame),
        ..Applied::untouched(windows)
    }
}

/// The object rows of an array field, dropping anything that is not an object.
fn objects(payload: &Value, key: &str) -> Vec<Value> {
    payload
        .get(key)
        .and_then(Value::as_array)
        .map(|rows| rows.iter().filter(|row| row.is_object()).cloned().collect())
        .unwrap_or_default()
}

/// The numeric id of a network: from the pairs `/boot` gave, or from a window of the same
/// network this session already holds.
fn network_id_of(slug: &str, windows: &[Window], networks: &[(i64, String)]) -> Option<i64> {
    networks
        .iter()
        .find(|(_, known)| known == slug)
        .map(|(id, _)| *id)
        .or_else(|| {
            windows
                .iter()
                .find(|window| window.network == slug)
                .and_then(|window| window.network_id)
        })
}

/// The `$server` window of a network: where a connection's own news lands.
fn server_of<'a>(windows: &'a [Window], network: Option<&str>) -> Option<&'a Window> {
    let slug = network?;
    windows
        .iter()
        .find(|window| window.network == slug && window.name == SERVER_WINDOW)
}

/// One id for one row this crate mints, and never the same twice.
///
/// These rows are not the archive's: nothing ever answers an id that begins `local-`. But
/// both ceilings that hold rows — `Thread::push` here and `settle` in the webview — drop a
/// row whose `(window, id)` they already hold, so an id derived from the row's *kind* was
/// shared by every row of that kind in that window: the second MOTD line, the second
/// mention of a bundle, every recovery step after the first, all silently dropped.
fn next_local_id() -> String {
    static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    format!(
        "local-{}",
        NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
    )
}

/// One row that carries an event and no words.
///
/// The id is not a wire id and must not pretend to be one: these rows are drawn once,
/// from a frame, and nothing ever answers them (`local-` is the prefix `live.ts` used).
/// It is unique per row — see [`next_local_id`].
fn event_row(window_id: &str, kind: &str, meta: Value) -> Message {
    Message {
        id: next_local_id(),
        window_id: window_id.to_string(),
        author: String::new(),
        // The clock is the renderer's: this is data, not the reader's time.
        time: String::new(),
        at: None,
        body: String::new(),
        own: None,
        kind: Some("system".into()),
        e2e: None,
        mention: None,
        wire: None,
        event: (!kind.is_empty()).then(|| MessageEvent {
            kind: kind.to_string(),
            sender: String::new(),
            meta: Some(meta),
        }),
    }
}

/// One event row in a network's `$server`, or untouched when the network has no
/// `$server` window open — a row with no home is not drawn anywhere.
fn server_event(windows: Vec<Window>, network: Option<&str>, kind: &str, meta: Value) -> Applied {
    match server_of(&windows, network) {
        Some(window) => {
            let row = event_row(&window.id, kind, meta);
            Applied {
                rows: Some(vec![row]),
                ..Applied::untouched(windows)
            }
        }
        None => Applied::untouched(windows),
    }
}

/// The row a window-state frame draws, if it draws one.
///
/// `join_failed`, `kicked` and `window_invited` are the three that speak: the other
/// two are the window appearing or leaving, which the list already shows.
fn state_row(kind: &str, payload: &Value, window_id: &str) -> Option<Vec<Message>> {
    let meta = match kind {
        "join_failed" => json!({
            "reason": text(payload, "reason"),
            "numeric": payload.get("numeric").map(|numeric| numeric.to_string()),
        }),
        "kicked" => json!({
            "by": text(payload, "by"),
            "reason": text(payload, "reason").filter(|reason| !reason.is_empty()),
        }),
        "window_invited" => json!({ "inviter": text(payload, "inviter") }),
        _ => return None,
    };
    Some(vec![event_row(window_id, kind, meta)])
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn windows() -> Vec<Window> {
        let mut channel = Window::blank("azzurra", "#tazzina");
        channel.network_id = Some(7);
        let mut server = Window::blank("azzurra", "*");
        server.kind = crate::window::WindowKind::Server;
        vec![channel, server]
    }

    #[test]
    fn a_quit_with_no_channel_lands_in_the_network_window_as_a_row() {
        // A quit is news about the network, not about one channel: grappa files it without a
        // `channel`, and the only place it can be drawn is the window the network owns.
        // Nothing to invent — the sentence is the catalogue's (`rows.quit`).
        let applied = apply(
            "grappa:network:7/azzurra",
            &json!({
                "kind": "message",
                "message": { "id": 91, "kind": "quit", "sender": "pippo", "network": "azzurra" }
            }),
            windows(),
        );
        let row = applied.row.expect("a row for the network window");
        assert_eq!(row.window_id, "azzurra/*");
        assert_eq!(row.body, "");
        assert_eq!(row.event.as_ref().map(|event| event.kind.as_str()), Some("quit"));
        assert_eq!(row.event.as_ref().map(|event| event.sender.as_str()), Some("pippo"));
        // The row is not the whole news: the person left **every** channel of that
        // network, so no roster keeps a ghost the menu would still offer `/op` to.
        let mut rooms = windows();
        for window in &mut rooms {
            if window.name == "#tazzina" {
                window.members = vec![
                    crate::window::Member { nick: "pippo".into(), mode: String::new() },
                    crate::window::Member { nick: "anna".into(), mode: String::new() },
                ];
            }
        }
        let applied = apply(
            "grappa:network:7/azzurra",
            &json!({
                "kind": "message",
                "message": { "id": 92, "kind": "quit", "sender": "pippo", "network": "azzurra" }
            }),
            rooms,
        );
        let channel = applied
            .windows
            .iter()
            .find(|window| window.name == "#tazzina")
            .expect("the channel");
        assert_eq!(
            channel.members.iter().map(|m| m.nick.as_str()).collect::<Vec<_>>(),
            ["anna"],
            "a quit that names no channel still left the channel"
        );
        assert!(applied.changed);
    }

    /// The topic is the only place two pushes say which window they are about:
    /// `read_cursor_set` carries no `channel` at all and `window_counts` a `channel` but
    /// no `network` (§3, §5.19). Both are read off the topic in the shape grappa really
    /// spells — `grappa:user:<user>/network:<slug>/channel:<name>`. A parser that split
    /// on the first `:` and `/` answered the whole tail as the window's name, so neither
    /// push matched a window and a badge never moved.
    #[test]
    fn the_two_pushes_that_name_their_window_only_on_the_topic_land_in_it() {
        let topic = "grappa:user:tazzina/network:azzurra/channel:#tazzina";

        let mut window = Window::blank("azzurra", "#tazzina");
        window.unread = 4;
        window.mention = true;
        let read = apply(
            topic,
            &json!({ "kind": "read_cursor_set", "last_read_message_id": 45, "badge_count": 0 }),
            vec![window.clone()],
        );
        assert!(read.changed, "a cursor moved on another device clears the badge");
        assert_eq!(read.windows[0].unread, 0);
        assert!(!read.windows[0].mention);

        let counts = apply(
            topic,
            &json!({ "kind": "window_counts", "messages": 3, "mentions": 1,
                     "severity": "mention" }),
            vec![window],
        );
        assert_eq!(counts.windows[0].unread, 3);
        assert_eq!(counts.windows[0].mentions, Some(1));
        // And the caller is told to re-read `/me` once the burst is over.
        assert_eq!(counts.counts, Some(true));
    }

    /// A `window_counts` on one network does not count the window of the same name on
    /// another: with no slug on the payload the topic's is the only one there is.
    #[test]
    fn a_counts_frame_names_one_network_and_not_every_window_of_that_name() {
        let windows = vec![
            Window::blank("azzurra", "#tazzina"),
            Window::blank("libera", "#tazzina"),
        ];
        let applied = apply(
            "grappa:user:tazzina/network:azzurra/channel:#tazzina",
            &json!({ "kind": "window_counts", "messages": 5, "mentions": 0, "severity": "message" }),
            windows,
        );
        let unread: Vec<u32> = applied.windows.iter().map(|window| window.unread).collect();
        assert_eq!(unread, [5, 0]);
    }

    #[test]
    fn a_topic_says_which_user_network_and_window_a_frame_belongs_to() {
        let topic = crate::event::parse_topic("grappa:user:tazzina/network:azzurra")
            .expect("a topic");
        assert_eq!(topic.user, "tazzina");
        assert_eq!(topic.network.as_deref(), Some("azzurra"));
        assert_eq!(topic.window, None);
        let topic = crate::event::parse_topic("grappa:user:tazzina/network:azzurra/channel:#tazzina")
            .expect("a topic");
        assert_eq!(topic.network.as_deref(), Some("azzurra"));
        assert_eq!(topic.window.as_deref(), Some("#tazzina"));
        assert!(crate::event::parse_topic("something:else").is_none());
    }

    #[test]
    fn a_severed_bearer_is_the_one_thing_that_moves_the_caller() {
        let applied = apply(
            "grappa:user:vjt/azzurra",
            &json!({"kind": "web_session_severed"}),
            windows(),
        );
        assert_eq!(applied.severed, Some(true));
        assert!(!applied.changed);
    }

    #[test]
    fn the_credentials_state_is_folded_rather_than_re_read() {
        let payload = json!({
            "kind": "connection_state_changed",
            "network_slug": "azzurra",
            "to": "parked",
            "reason": "idle",
            "network": { "slug": "azzurra", "nick": "tazzina" },
        });
        let applied = apply("grappa:user:vjt", &payload, windows());
        let state = applied.network_state.expect("a state");
        assert_eq!(state.slug, "azzurra");
        assert_eq!(state.state, "parked");
        assert_eq!(state.reason.as_deref(), Some("idle"));
        assert_eq!(state.nick.as_deref(), Some("tazzina"));
    }

    #[test]
    fn a_progress_frame_is_a_badge_and_never_a_state() {
        let payload =
            json!({"kind": "connection_progress", "network": "azzurra", "state": "connecting"});
        let applied = apply("grappa:user:vjt", &payload, windows());
        assert_eq!(applied.progress.expect("a progress").state, "connecting");
        assert!(
            applied.network_state.is_none(),
            "a link is not a credential"
        );
        // And a value that is not one of the two is not worth a dot.
        let payload =
            json!({"kind": "connection_progress", "network": "azzurra", "state": "parked"});
        assert!(apply("grappa:user:vjt", &payload, windows())
            .progress
            .is_none());
    }

    #[test]
    fn the_three_frames_that_only_say_re_read_are_one_instruction() {
        for kind in ["network_attached", "network_detached", "channels_changed"] {
            let applied = apply("grappa:user:vjt", &json!({ "kind": kind }), windows());
            assert_eq!(applied.networks_changed, Some(true), "{kind}");
        }
    }

    #[test]
    fn an_archive_purge_carries_the_target_it_dropped() {
        let payload =
            json!({"kind": "archive_purged", "network_slug": "azzurra", "target": "#vecchio"});
        let applied = apply("grappa:user:vjt", &payload, windows());
        let changed = applied.archive_changed.expect("an archive change");
        assert_eq!(changed.slug, "azzurra");
        assert_eq!(changed.target.as_deref(), Some("#vecchio"));
    }

    #[test]
    fn the_network_table_lands_on_every_window_of_that_network_at_once() {
        let mut other = Window::blank("azzurra", "#altro");
        other.network_id = Some(7);
        let mut across = windows();
        across.push(other);
        let payload = json!({
            "kind": "isupport_changed",
            "network_id": 7,
            "chanmodes_a": ["b"], "chanmodes_b": [], "chanmodes_c": [], "chanmodes_d": ["i"],
            "list_modes_queryable": ["b"],
            "prefix": { "o": "@" }, "prefix_order": ["o"],
            "chantypes": ["#"], "maxlist": {},
        });
        let applied = apply("grappa:user:vjt", &payload, across);
        assert!(applied.changed);
        for window in &applied.windows {
            if window.network_id == Some(7) {
                assert!(window.isupport.is_some(), "{} took the table", window.name);
            }
        }
    }

    #[test]
    fn a_rename_goes_up_because_it_changes_who_owns_every_row_at_once() {
        let applied = apply(
            "grappa:user:vjt",
            &json!({"kind": "own_nick_changed", "network_id": 7, "nick": "vjt2"}),
            windows(),
        );
        assert_eq!(applied.own_nick.expect("a rename").nick, "vjt2");
        assert!(!applied.changed);
    }

    #[test]
    fn a_channel_mode_set_replaces_the_snapshot_and_an_empty_set_is_an_answer() {
        let payload = json!({
            "kind": "channel_modes_changed",
            "network": "azzurra",
            "channel": "#tazzina",
            "modes": { "modes": [], "params": {} },
        });
        let applied = apply("grappa:channel:azzurra/#tazzina", &payload, windows());
        assert!(applied.changed);
        let window = applied
            .windows
            .iter()
            .find(|window| window.name == "#tazzina")
            .expect("the channel");
        let modes = window.channel_modes.clone().expect("a set");
        assert!(modes.letters.is_empty(), "a modeless channel is an answer");
    }

    #[test]
    fn the_five_frames_that_say_a_channel_exists_may_create_one() {
        let payload = json!({"kind": "joined", "network": "azzurra", "channel": "#nuovo"});
        let applied = apply("grappa:channel:azzurra/#nuovo", &payload, windows());
        assert!(applied.changed);
        let created = applied
            .windows
            .iter()
            .find(|window| window.name == "#nuovo")
            .expect("a window");
        assert_eq!(created.state, Some(WindowState::Joined));

        // A fact about a window nobody holds is dropped, not turned into an empty one.
        let payload = json!({"kind": "channel_modes_changed", "network": "azzurra", "channel": "#ignoto", "modes": {"modes": [], "params": {}}});
        let applied = apply("grappa:channel:azzurra/#ignoto", &payload, windows());
        assert!(!applied.changed);
        assert_eq!(applied.windows.len(), 2);
    }

    /// A window the fold brings into being carries its network's number, because the 005
    /// table arrives naming the network by **id**: without it a channel opened by a live
    /// `joined` never learned the network's modes or its rank ladder.
    #[test]
    fn a_window_born_from_a_frame_knows_which_network_it_is_on() {
        let payload = json!({"kind": "joined", "network": "azzurra", "channel": "#nuovo"});
        let applied = apply_with(
            "grappa:user:vjt/network:azzurra",
            &payload,
            windows(),
            None,
            &[(7, "azzurra".to_string())],
        );
        let created = applied
            .windows
            .iter()
            .find(|window| window.name == "#nuovo")
            .expect("a window");
        assert_eq!(created.network_id, Some(7));

        // And the table lands on it, which is what the id was for.
        let table = json!({
            "kind": "isupport_changed", "network_id": 7, "casemapping": "rfc1459",
            "prefix": { "o": "@", "v": "+" }, "prefix_order": ["o", "v"],
            "chanmodes_a": ["b"], "chanmodes_b": ["k"], "chanmodes_c": ["l"], "chanmodes_d": [],
            "chantypes": ["#"], "list_modes_queryable": ["b"],
        });
        let applied = apply_with(
            "grappa:user:vjt/network:azzurra",
            &table,
            applied.windows,
            None,
            &[(7, "azzurra".to_string())],
        );
        let created = applied
            .windows
            .iter()
            .find(|window| window.name == "#nuovo")
            .expect("a window");
        assert_eq!(
            created.isupport.as_ref().map(|table| table.casemapping.as_str()),
            Some("rfc1459")
        );
    }

    #[test]
    fn a_part_is_not_a_frame_and_this_fold_does_not_imagine_one() {
        // `CLIENT_PROTOCOL.md` §9a: an own-PART archives the window by **removing** it
        // from the window-state map, absence is the signal, and there is no
        // `kind: "parted"`. The client leaves a channel through its own door
        // (`thread.ts::dropWindow`), not by a frame — so a frame claiming otherwise is a
        // kind this build does not know, and the ledger says so instead of guessing.
        let applied = apply(
            "grappa:channel:azzurra/#tazzina",
            &json!({"kind": "parted", "network": "azzurra", "channel": "#tazzina"}),
            windows(),
        );
        assert!(!applied.changed);
        assert_eq!(applied.windows.len(), 2);
        assert!(unknown_kinds().iter().any(|kind| kind == "parted"));
    }

    #[test]
    fn a_spoken_row_lands_in_its_window_and_says_whose_it_is() {
        let payload = json!({
            "kind": "message",
            "message": {
                "id": 12, "kind": "privmsg", "network": "azzurra", "channel": "#tazzina",
                "sender": "vjt", "body": "ciao", "server_time": 1_700_000_000,
            },
        });
        let applied = apply_as(
            "grappa:channel:azzurra/#tazzina",
            &payload,
            windows(),
            Some("me"),
        );
        let row = applied.row.expect("a row");
        assert_eq!(row.body, "ciao");
        assert_eq!(row.author, "vjt");
        assert_eq!(row.own, Some(false));
        assert_eq!(row.window_id, "azzurra/#tazzina");
        // The instant is data; the clock is the renderer's, in the reader's language.
        assert_eq!(row.at, Some(1_700_000_000_000));
        assert_eq!(row.time, "");
        // And the list sorts on what a human just read.
        let window = applied
            .windows
            .iter()
            .find(|w| w.name == "#tazzina")
            .unwrap();
        assert_eq!(window.last_at, Some(1_700_000_000));
    }

    /// A channel `notice` is speech: services and the ircd itself use it, and a row
    /// that never left the fold was a warning read only after a reload.
    #[test]
    fn a_notice_in_a_channel_is_a_row_and_not_a_silence() {
        let payload = json!({
            "kind": "message",
            "message": { "id": 21, "kind": "notice", "network": "azzurra", "channel": "#tazzina",
                         "sender": "ChanServ", "body": "il topic è stato bloccato",
                         "server_time": 1_700_000_100 },
        });
        let applied = apply_as("grappa:channel:azzurra/#tazzina", &payload, windows(), Some("me"));
        let row = applied.row.expect("a row");
        assert_eq!(row.body, "il topic è stato bloccato");
        assert_eq!(row.author, "ChanServ");
        assert_eq!(row.kind.as_deref(), Some("message"));
        assert_eq!(row.wire.as_deref(), Some("notice"));
        assert!(applied.changed);
    }

    /// One account, two connections, two nicks: `own` is a question per network — and so
    /// is the rank the member list asks about.
    #[test]
    fn a_second_network_has_its_own_nick_and_its_own_own_rows() {
        let own = OwnNicks::one("tazzina").with("libera", "tazzina_afk");
        let line = |network: &str, sender: &str| {
            json!({ "kind": "message", "message": {
                "id": 1, "kind": "privmsg", "network": network, "channel": "#tazzina",
                "sender": sender, "body": "mio", "server_time": 1_700_000_000 } })
        };
        let both = || {
            let mut windows = windows();
            windows.push(Window::blank("libera", "#tazzina"));
            windows
        };
        let row = |network: &str, sender: &str| {
            let applied = apply_owned(
                "grappa:user:vjt/network:libera/channel:#tazzina",
                &line(network, sender),
                both(),
                &own,
                &[],
            );
            applied.row.expect("a row").own
        };
        assert_eq!(row("libera", "tazzina_afk"), Some(true));
        assert_eq!(row("libera", "tazzina"), Some(false));
        assert_eq!(row("azzurra", "tazzina"), Some(true));
        // And the fallback is the session's nick, for a network that never said one.
        assert_eq!(row("azzurra", "tazzina_afk"), Some(false));
        assert_eq!(own.on(Some("sconosciuta")), Some("tazzina"));
    }

    #[test]
    fn a_rename_reaches_every_channel_the_person_is_in() {
        // The row names one channel; the person is in several. A roster is per window,
        // so the arm that drew the row moves this one and the sweep moves the rest —
        // otherwise the column keeps the old nick in every channel but the row's.
        let mut rooms = windows();
        for window in &mut rooms {
            if window.name == "#tazzina" {
                window.members = vec![crate::window::Member {
                    nick: "pippo".into(),
                    mode: "@".into(),
                }];
            }
        }
        let mut other = Window::blank("azzurra", "#altro");
        other.members = vec![
            crate::window::Member {
                nick: "pippo".into(),
                mode: String::new(),
            },
            crate::window::Member {
                nick: "anna".into(),
                mode: String::new(),
            },
        ];
        rooms.push(other);
        let applied = apply(
            "grappa:channel:azzurra/#tazzina",
            &json!({
                "kind": "message",
                "message": { "id": 7, "kind": "nick_change", "network": "azzurra",
                             "channel": "#tazzina", "sender": "pippo", "meta": { "args": ["Peppe"] } }
            }),
            rooms,
        );
        for name in ["#tazzina", "#altro"] {
            let window = applied
                .windows
                .iter()
                .find(|window| window.name == name)
                .expect("a channel");
            let nicks: Vec<&str> = window.members.iter().map(|m| m.nick.as_str()).collect();
            assert!(nicks.contains(&"Peppe"), "{name} kept the old nick: {nicks:?}");
            assert!(!nicks.contains(&"pippo"), "{name} kept a ghost: {nicks:?}");
        }
        // The rank travels with the nick: the rename is not a demotion.
        let channel = applied
            .windows
            .iter()
            .find(|window| window.name == "#tazzina")
            .expect("the channel");
        assert_eq!(channel.members[0].mode, "@");
    }

    #[test]
    fn our_own_line_is_ours_only_because_the_caller_said_which_nick_is() {
        let payload = json!({
            "kind": "message",
            "message": { "id": 1, "kind": "privmsg", "network": "azzurra", "channel": "#tazzina",
                         "sender": "me", "body": "mio", "server_time": 1_700_000_000 },
        });
        let mine = apply_as(
            "grappa:channel:azzurra/#tazzina",
            &payload,
            windows(),
            Some("me"),
        );
        assert_eq!(mine.row.expect("a row").own, Some(true));
        // Without the nick the fold cannot answer, and it says so rather than guessing.
        let nobody = apply("grappa:channel:azzurra/#tazzina", &payload, windows());
        assert_eq!(nobody.row.expect("a row").own, Some(false));
    }

    #[test]
    fn a_private_row_is_looked_up_by_the_peer_and_not_by_our_own_nick() {
        let mut windows = windows();
        windows.push(Window::blank("azzurra", "pluto"));
        let payload = json!({
            "kind": "message",
            "message": { "id": 3, "kind": "privmsg", "network": "azzurra", "channel": "me",
                         "dm_with": "Pluto", "sender": "Pluto", "body": "ehi", "server_time": 1_700_000_000 },
        });
        // The window was opened as `pluto` and the peer spells itself `Pluto`: IRC names
        // are case-insensitive, and folding one side only would drop every line.
        let applied = apply("grappa:channel:azzurra/me", &payload, windows);
        let row = applied.row.expect("a row");
        assert_eq!(row.window_id, "azzurra/pluto");
        assert_eq!(row.body, "ehi");
    }

    #[test]
    fn the_servers_own_words_are_the_row_and_not_a_sentence_about_it() {
        // The MOTD arrives as `server_event` rows whose text *is* the line; composing a
        // sentence would put the host's name on screen and throw the words away.
        let payload = json!({
            "kind": "message",
            "message": { "id": 9, "kind": "server_event", "network": "azzurra",
                         "sender": "ergo.test", "body": "Benvenuto su Ergo", "server_time": 1_700_000_000 },
        });
        let applied = apply("grappa:channel:azzurra/$server", &payload, windows());
        let row = applied.row.expect("a row");
        assert_eq!(row.body, "Benvenuto su Ergo");
        assert_eq!(row.kind.as_deref(), Some("system"));
        assert_eq!(row.wire.as_deref(), Some("server_event"));
    }

    #[test]
    fn a_phrased_row_ships_its_event_and_leaves_the_words_to_the_renderer() {
        let payload = json!({
            "kind": "message",
            "message": { "id": 10, "kind": "join", "network": "azzurra", "channel": "#tazzina",
                         "sender": "vjt", "body": "", "meta": { "modes": "@" } },
        });
        let applied = apply("grappa:channel:azzurra/#tazzina", &payload, windows());
        let window = applied
            .windows
            .iter()
            .find(|w| w.name == "#tazzina")
            .unwrap();
        // The member list is the fold's business, and the prefix is the server's own.
        assert_eq!(
            window
                .members
                .iter()
                .find(|member| member.nick == "vjt")
                .map(|m| m.mode.as_str()),
            Some("@")
        );
        // And the row is drawn: the archive draws a join (`room::one`, `boot_fold`), so a
        // live one that vanished made the thread depend on whether the reader was looking
        // when it happened. The words are the renderer's: `event.kind` and `sender`, an
        // empty body, `rows.join` in the catalogue.
        let row = applied.row.expect("a row");
        assert_eq!(row.body, "");
        assert_eq!(row.kind.as_deref(), Some("system"));
        let event = row.event.expect("event");
        assert_eq!(event.kind, "join");
        assert_eq!(event.sender, "vjt");
    }

    /// The rest of the family the thread phrases: a part's reason, a quit's, a kick, a
    /// rename, a mode change and a new topic. Each one is a row with its `event`, and the
    /// body the wire sent travels in `meta.body` rather than posing as speech.
    #[test]
    fn a_row_about_the_window_is_a_row_with_its_event_and_its_reason() {
        let mut start = windows();
        start[0].members = vec![crate::window::Member {
            nick: "anna".into(),
            mode: "".into(),
        }];
        let cases = [
            (31, "part", "anna", "vado", Some("vado")),
            (32, "quit", "anna", "Ping timeout", Some("Ping timeout")),
            (33, "kick", "vjt", "", None),
            (34, "nick_change", "anna", "", None),
            (35, "mode", "vjt", "", None),
            (36, "topic", "vjt", "nuovo topic", Some("nuovo topic")),
        ];
        for (id, kind, sender, body, reason) in cases {
            let payload = json!({ "kind": "message", "message": {
                "id": id, "kind": kind, "network": "azzurra", "channel": "#tazzina",
                "sender": sender, "body": body, "server_time": 1_700_000_200,
                "meta": { "args": ["anna", "basta"] },
            } });
            let applied = apply("grappa:channel:azzurra/#tazzina", &payload, start.clone());
            let drawn = applied.row.unwrap_or_else(|| panic!("no row for {kind}"));
            let event = drawn.event.unwrap_or_else(|| panic!("no event for {kind}"));
            assert_eq!(event.kind, kind);
            assert_eq!(event.sender, sender);
            assert_eq!(
                event
                    .meta
                    .as_ref()
                    .and_then(|meta| meta.get("body"))
                    .and_then(|body| body.as_str()),
                reason,
                "the reason of a {kind} travels in meta.body"
            );
        }
    }

    #[test]
    fn a_mode_row_takes_the_modes_the_server_answered_and_not_the_ones_requested() {
        let mut start = windows();
        start[0].members = vec![
            crate::window::Member {
                nick: "vjt".into(),
                mode: "".into(),
            },
            crate::window::Member {
                nick: "anna".into(),
                mode: "@".into(),
            },
        ];
        let payload = json!({
            "kind": "message",
            "message": { "id": 11, "kind": "mode", "network": "azzurra", "channel": "#tazzina",
                         "sender": "chan", "body": "", "meta": { "member_modes": { "vjt": ["@"] } } },
        });
        let applied = apply("grappa:channel:azzurra/#tazzina", &payload, start);
        let window = applied
            .windows
            .iter()
            .find(|w| w.name == "#tazzina")
            .unwrap();
        assert_eq!(
            window
                .members
                .iter()
                .find(|m| m.nick == "vjt")
                .unwrap()
                .mode,
            "@"
        );
        // A nick the list did not have is added: a mode row can name anybody.
        assert_eq!(
            window
                .members
                .iter()
                .find(|m| m.nick == "anna")
                .unwrap()
                .mode,
            "@"
        );
    }

    #[test]
    fn our_own_part_takes_the_window_away_and_somebody_elses_does_not() {
        let mut start = windows();
        start[0].members = vec![crate::window::Member {
            nick: "me".into(),
            mode: "".into(),
        }];
        let theirs = json!({
            "kind": "message",
            "message": { "id": 12, "kind": "part", "network": "azzurra", "channel": "#tazzina",
                         "sender": "vjt", "body": "" },
        });
        let applied = apply_as(
            "grappa:channel:azzurra/#tazzina",
            &theirs,
            start.clone(),
            Some("me"),
        );
        assert_eq!(applied.windows.len(), 2, "the channel stays");
        assert!(
            !applied.windows[0]
                .members
                .iter()
                .any(|member| member.nick == "vjt"),
            "the leaver leaves the roster"
        );

        let mine = json!({
            "kind": "message",
            "message": { "id": 13, "kind": "part", "network": "azzurra", "channel": "#tazzina",
                         "sender": "me", "body": "" },
        });
        let applied = apply_as("grappa:channel:azzurra/#tazzina", &mine, start, Some("me"));
        assert_eq!(applied.windows.len(), 1, "our own part ends the thread");
        assert!(applied
            .windows
            .iter()
            .all(|window| window.name != "#tazzina"));
    }

    #[test]
    fn a_topic_row_moves_the_topic_and_a_topic_changed_says_who_set_it() {
        let payload = json!({
            "kind": "message",
            "message": { "id": 14, "kind": "topic", "network": "azzurra", "channel": "#tazzina",
                         "sender": "vjt", "body": "nuovo argomento" },
        });
        let applied = apply("grappa:channel:azzurra/#tazzina", &payload, windows());
        let window = applied
            .windows
            .iter()
            .find(|w| w.name == "#tazzina")
            .unwrap();
        assert_eq!(window.topic.as_deref(), Some("nuovo argomento"));

        let payload = json!({
            "kind": "topic_changed", "network": "azzurra", "channel": "#tazzina",
            "topic": { "text": "altro", "set_by": "tazzina!~u@host", "set_at": "2024-01-01T00:00:00Z" },
        });
        let applied = apply("grappa:channel:azzurra/#tazzina", &payload, windows());
        let window = applied
            .windows
            .iter()
            .find(|w| w.name == "#tazzina")
            .unwrap();
        assert_eq!(window.topic.as_deref(), Some("altro"));
        // A re-join spells the setter as a mask; the nick is the part a reader knows.
        assert_eq!(window.topic_by.as_deref(), Some("tazzina"));
        assert_eq!(window.topic_at.as_deref(), Some("2024-01-01T00:00:00Z"));
    }

    #[test]
    fn a_counts_frame_is_the_servers_own_ranking_and_asks_for_the_badge_to_be_re_read() {
        let payload = json!({
            "kind": "window_counts", "network": "azzurra", "channel": "#tazzina",
            "messages": 7, "mentions": 2, "severity": "mention",
        });
        let applied = apply("grappa:channel:azzurra/#tazzina", &payload, windows());
        assert_eq!(applied.counts, Some(true));
        let window = applied
            .windows
            .iter()
            .find(|w| w.name == "#tazzina")
            .unwrap();
        assert_eq!(window.unread, 7);
        assert_eq!(window.mentions, Some(2));
        assert!(window.mention);
        assert_eq!(window.severity, Some(Severity::Mention));
    }

    #[test]
    fn reading_a_window_empties_it_and_seeding_members_ranks_them() {
        let payload = json!({
            "kind": "members_seeded", "network": "azzurra", "channel": "#tazzina",
            "members": [{ "nick": "vjt", "modes": ["@"] }, { "nick": "anna", "modes": [] }],
        });
        let applied = apply("grappa:channel:azzurra/#tazzina", &payload, windows());
        let window = applied
            .windows
            .iter()
            .find(|w| w.name == "#tazzina")
            .unwrap();
        assert_eq!(window.members.len(), 2);
        assert_eq!(
            window
                .members
                .iter()
                .find(|m| m.nick == "vjt")
                .unwrap()
                .mode,
            "@"
        );
        assert_eq!(
            window
                .members
                .iter()
                .find(|m| m.nick == "anna")
                .unwrap()
                .mode,
            ""
        );

        let payload =
            json!({ "kind": "read_cursor_set", "network": "azzurra", "channel": "#tazzina" });
        let mut start = windows();
        start[0].unread = 5;
        start[0].mention = true;
        let applied = apply("grappa:channel:azzurra/#tazzina", &payload, start);
        let window = applied
            .windows
            .iter()
            .find(|w| w.name == "#tazzina")
            .unwrap();
        assert_eq!(window.unread, 0);
        assert!(!window.mention);
        assert_eq!(window.severity, Some(Severity::None));
        // And the badge is re-read: `/me`'s total is the server's sum, and this is the
        // frame that lowers it.
        assert_eq!(applied.counts, Some(true));
        // A frame that names no window of this session arms nothing.
        let nowhere = apply(
            "grappa:channel:azzurra/#assente",
            &json!({ "kind": "read_cursor_set", "network": "azzurra", "channel": "#assente" }),
            applied.windows.clone(),
        );
        assert_eq!(nowhere.counts, None);
    }

    #[test]
    fn a_join_reply_seeds_the_windows_counters_from_the_topic_it_answered() {
        // Measured shape (#267): `{"status": "ok", "response": {"window_counts": {…}}}`
        // on the channel topic, and the window is the one the topic names.
        let mut start = talking();
        start[0].unread = 0;
        let applied = join_reply(
            "grappa:user:vjt/network:azzurra/channel:#tazzina",
            &json!({
                "status": "ok",
                "response": { "window_counts": { "messages": 12, "mentions": 2, "severity": "mention" } }
            }),
            start,
        );
        assert!(applied.changed);
        // A join snapshot is the same news a `window_counts` frame carries: the
        // subject's total is the server's to count.
        assert_eq!(applied.counts, Some(true));
        let window = &applied.windows[0];
        assert_eq!(window.unread, 12);
        assert_eq!(window.mentions, Some(2));
        assert!(window.mention);
        assert_eq!(window.severity, Some(Severity::Mention));
    }

    #[test]
    fn a_join_reply_that_is_a_refusal_or_names_nothing_changes_nothing() {
        let refusal = join_reply(
            "grappa:user:vjt/network:azzurra/channel:#tazzina",
            &json!({ "status": "error", "response": { "error": "forbidden" } }),
            talking(),
        );
        assert!(!refusal.changed);

        // An `ok` with no counters — a user topic's answer — is not a snapshot.
        let no_counters = join_reply(
            "grappa:user:vjt/network:azzurra",
            &json!({ "status": "ok", "response": {} }),
            talking(),
        );
        assert!(!no_counters.changed);

        // A window this client does not draw: nothing to seed, and nothing invented.
        let elsewhere = join_reply(
            "grappa:user:vjt/network:azzurra/channel:#altrove",
            &json!({ "status": "ok", "response": { "window_counts": { "messages": 3 } } }),
            talking(),
        );
        assert!(!elsewhere.changed);
    }

    #[test]
    fn a_kind_this_build_does_not_fold_is_remembered_by_name() {
        // The list the migration cannot read (the protocol document is upstream) is
        // measured instead: one line on stderr, and the name kept here.
        let applied = apply(
            "grappa:user:vjt",
            &json!({ "kind": "a_kind_from_the_future" }),
            talking(),
        );
        assert!(!applied.changed);
        assert!(unknown_kinds().iter().any(|kind| kind == "a_kind_from_the_future"));
    }

    /// The kinds `CLIENT_PROTOCOL.md` §9 says the server can push.
    ///
    /// Transcribed from `docs/CLIENT_PROTOCOL.md` of `vjt/grappa-irc` (the event kind
    /// inventory, issue 2260 — a table a CI gate keeps honest: a kind emitted with no
    /// row there fails their build). It is here so that the one thing this tree cannot
    /// derive — the server's vocabulary — is checked instead of hoped, and so that a
    /// kind added upstream fails a test in this repo the next time the list is updated.
    ///
    /// `parted` is deliberately absent, and the document says so twice: an own-PART
    /// archives a window by **removing** it from the window-state map, absence is the
    /// signal, and «there is no `kind: "parted"` and there never was».
    const INVENTORY: [&str; 68] = [
        "archive_changed", "archive_purged", "auto_away_debounce_changed", "auto_away_reason_changed",
        "away_confirmed", "away_nick_suffix_changed", "banlist_bundle", "bundle_hash",
        "channel_created", "channel_modes_changed", "channels_changed", "connection_progress",
        "connection_state_changed", "dcc_offer", "dcc_offer_resolved", "directory_complete",
        "directory_failed", "directory_progress", "e2e_incoming", "e2e_incoming_lost", "e2e_message",
        "e2e_pairing_closed", "e2e_pairing_message", "e2e_pairing_offered", "e2e_request",
        "e2e_request_gone", "e2e_send_dropped", "invite_ack", "isupport_changed", "join_failed",
        "joined", "keep_nick_changed", "kicked", "links_bundle", "lusers_bundle", "members_seeded",
        "mentions_bundle", "message", "names_reply", "network_attached", "network_detached",
        "no_such_nick", "notify_list", "own_nick_changed", "peer_away", "presence_changed",
        "presence_error", "presence_snapshot", "query_windows_list", "quit_part_reason_changed",
        "read_cursor_set", "recover_progress", "recover_result", "server_reply",
        "server_settings_changed", "session_identity_changed", "supported_umodes_changed",
        "topic_changed", "umode_changed", "web_session_severed", "who_reply", "whois_avatar_ready",
        "whois_bundle", "whowas_bundle", "window_counts", "window_invite_declined", "window_invited",
        "window_pending"
    ];

    #[test]
    fn every_kind_the_protocol_document_lists_is_named_by_the_fold() {
        for kind in INVENTORY {
            let _ = apply("grappa:user:vjt", &json!({ "kind": kind }), talking());
        }
        let unknown = unknown_kinds();
        let missing: Vec<&str> = INVENTORY
            .iter()
            .copied()
            .filter(|kind| unknown.iter().any(|seen| seen == kind))
            .collect();
        assert!(
            missing.is_empty(),
            "these kinds reach the fallthrough instead of an arm: {missing:?}"
        );
    }

    /// The windows a network's own news lands in: a channel, a DM, and `$server`.
    fn talking() -> Vec<Window> {
        let mut channel = Window::blank("azzurra", "#tazzina");
        channel.network_id = Some(7);
        let dm = Window::blank("azzurra", "pluto");
        let server = Window::blank("azzurra", SERVER_WINDOW);
        vec![channel, dm, server]
    }

    #[test]
    fn the_archive_listing_moved_and_the_settings_box_learns_it_too() {
        let archive = apply(
            "grappa:user:azzurra",
            &json!({ "kind": "archive_changed", "network_slug": "azzurra" }),
            talking(),
        );
        let changed = archive.archive_changed.expect("a listing");
        assert_eq!(changed.slug, "azzurra");
        // No target: `archive_changed` says the listing moved, `purged` says which row.
        assert!(changed.target.is_none());
        // A frame that names no network names nothing to re-read.
        assert!(apply("grappa:user:azzurra", &json!({ "kind": "archive_changed" }), talking())
            .archive_changed
            .is_none());

        let keep = apply(
            "grappa:user:azzurra",
            &json!({ "kind": "keep_nick_changed", "network_slug": "azzurra", "keep_nick": true }),
            talking(),
        );
        let keep = keep.keep_nick.expect("a switch");
        assert!(keep.keep_nick);
        // A value that is not a boolean is not a switch: guessing one would leave the
        // box showing a setting the server never agreed to.
        assert!(apply(
            "grappa:user:azzurra",
            &json!({ "kind": "keep_nick_changed", "network_slug": "azzurra", "keep_nick": "sì" }),
            talking()
        )
        .keep_nick
        .is_none());
    }

    #[test]
    fn the_three_pairing_pushes_are_event_a_and_nothing_more() {
        // §4g: an offer names the code its QR carries, a message is a **doorbell**
        // (the payload is a REST read the two sides alone make), and a close says why.
        let offered = apply(
            "grappa:user:azzurra",
            &json!({ "kind": "e2e_pairing_offered", "rendezvous_id": "r1",
                     "curve": "c29tZS1rZXk", "expires_at": "2026-12-01T12:00:00Z" }),
            talking(),
        );
        match offered.frame.expect("an offer") {
            crate::digest::Frame::PairingOffered { rendezvous_id, curve, expires_at } => {
                assert_eq!(rendezvous_id, "r1");
                assert_eq!(curve, "c29tZS1rZXk");
                assert_eq!(expires_at, "2026-12-01T12:00:00Z");
            }
            other => panic!("expected an offer, got {other:?}"),
        }
        // The doorbell carries no payload at all, and a client that expected one here
        // would wait for a message the server never sends on the socket.
        let doorbell = apply(
            "grappa:user:azzurra",
            &json!({ "kind": "e2e_pairing_message", "rendezvous_id": "r1", "seq": 2,
                     "from": "joiner" }),
            talking(),
        );
        match doorbell.frame.expect("a doorbell") {
            crate::digest::Frame::PairingMessage { seq, from, .. } => {
                assert_eq!(seq, 2);
                assert_eq!(from, "joiner");
            }
            other => panic!("expected a doorbell, got {other:?}"),
        }
        let closed = apply(
            "grappa:user:azzurra",
            &json!({ "kind": "e2e_pairing_closed", "rendezvous_id": "r1", "reason": "expired" }),
            talking(),
        );
        match closed.frame.expect("a close") {
            crate::digest::Frame::PairingClosed { reason, .. } => {
                // Kept as sent: `closed`/`expired`/`replaced` are a closed set, and
                // «expired» and «replaced» are different things to a reader.
                assert_eq!(reason, "expired");
            }
            other => panic!("expected a close, got {other:?}"),
        }
        // A rendezvous nobody names is not one this client can show.
        assert!(apply(
            "grappa:user:azzurra",
            &json!({ "kind": "e2e_pairing_offered", "curve": "x" }),
            talking()
        )
        .frame
        .is_none());
    }

    #[test]
    fn an_avatar_that_finished_caching_is_a_patch_for_a_card_already_open() {
        let payload = json!({ "kind": "whois_avatar_ready", "network": "azzurra",
                              "nick": "vjt", "avatar_url": "/networks/7/peer_avatar/vjt" });
        let applied = apply("grappa:user:azzurra", &payload, talking());
        match applied.frame.expect("a frame") {
            crate::digest::Frame::PeerAvatar { network, nick, route } => {
                assert_eq!(network, "azzurra");
                assert_eq!(nick, "vjt");
                // The route names the network by **id**, so it is carried as it came and
                // never rebuilt from a slug.
                assert_eq!(route, "/networks/7/peer_avatar/vjt");
            }
            other => panic!("expected an avatar patch, got {other:?}"),
        }
        // A patch with no route would be a card with a hole in it.
        assert!(apply(
            "grappa:user:azzurra",
            &json!({ "kind": "whois_avatar_ready", "network": "azzurra", "nick": "vjt" }),
            talking()
        )
        .frame
        .is_none());
    }

    #[test]
    fn the_watch_list_and_a_dcc_prompt_are_handed_up_as_they_arrived() {
        // Neither is window state: the app holds the id → slug pairs a presence call
        // needs, and the banner files the offer under the window the payload names.
        let watch = json!({ "kind": "presence_changed", "network_id": 7,
                            "nick": "pluto", "online": true });
        let applied = apply("grappa:user:azzurra", &watch, talking());
        assert_eq!(applied.watch.expect("the frame")["nick"], "pluto");
        let dcc = json!({ "kind": "dcc_offer", "network": "azzurra", "peer": "pluto",
                          "id": "x1" });
        let applied = apply("grappa:user:azzurra", &dcc, talking());
        assert_eq!(applied.dcc.expect("the frame")["id"], "x1");
    }

    #[test]
    fn a_query_listed_by_the_server_opens_a_window_and_says_so() {
        // Measured shape: the map is keyed by the network id as a string, and the nick
        // is `target_nick` — with the peer's own capitalisation.
        let payload = json!({ "kind": "query_windows_list",
                              "windows": { "7": [{ "network_id": 7, "target_nick": "Minni" }] } });
        let applied = apply_with(
            "grappa:user:azzurra",
            &payload,
            talking(),
            None,
            &[(7, "azzurra".to_string())],
        );
        let dm = applied
            .windows
            .iter()
            .find(|window| window.name == "Minni")
            .expect("the conversation the server says it holds");
        assert_eq!(dm.network, "azzurra");
        assert_eq!(dm.network_id, Some(7));
        assert!(applied.changed);
        // The window owes a topic: the relay joined what it knew at connect time, so a
        // conversation minted by a frame that says nothing else would stay mute.
        assert_eq!(applied.opened.len(), 1, "the new conversation owes a join");
        assert_eq!(applied.opened[0].network, "azzurra");
        assert_eq!(applied.opened[0].window, "Minni");
        // The list is the whole set: two new conversations in one push are two joins.
        let two = json!({ "kind": "query_windows_list",
                          "windows": { "7": [{ "network_id": 7, "target_nick": "Minni" },
                                             { "network_id": 7, "target_nick": "Paperino" }] } });
        let applied = apply_with(
            "grappa:user:azzurra",
            &two,
            talking(),
            None,
            &[(7, "azzurra".to_string())],
        );
        let mut owed: Vec<&str> = applied
            .opened
            .iter()
            .map(|opened| opened.window.as_str())
            .collect();
        owed.sort_unstable();
        assert_eq!(owed, ["Minni", "Paperino"]);

        // `talking()` already holds `pluto` and the list spells the peer `Pluto`: the two
        // are one conversation, and a client that folded one side only would mint a twin
        // for every nick with an uppercase letter.
        let same = json!({ "kind": "query_windows_list",
                           "windows": { "7": [{ "network_id": 7, "target_nick": "Pluto" }] } });
        let applied = apply_with(
            "grappa:user:azzurra",
            &same,
            talking(),
            None,
            &[(7, "azzurra".to_string())],
        );
        assert!(applied.windows.iter().all(|window| window.name != "Pluto"));
        assert!(!applied.changed);
    }

    #[test]
    fn a_conversation_the_server_dropped_is_closed_and_not_deleted() {
        // A second device closed it: the scrollback stays readable and `/query` reopens.
        let mut closed_by_other = Window::blank("azzurra", "pluto");
        // A window that has carried a row: `last_at` is the session's own clock, and it is
        // the field the fold sets (`last_activity` is the webview's rendering of it).
        closed_by_other.last_at = Some(1_795_864_159_495);
        let windows = vec![closed_by_other];
        let payload = json!({ "kind": "query_windows_list", "windows": {} });
        let applied = apply_with(
            "grappa:user:azzurra",
            &payload,
            windows,
            None,
            &[(7, "azzurra".to_string())],
        );
        assert_eq!(applied.windows.len(), 1);
        assert_eq!(applied.windows[0].state, Some(WindowState::Closed));
    }

    #[test]
    fn a_conversation_with_no_row_at_all_is_not_closed_by_a_push() {
        // It was minted a moment ago by a `/query` typed here, and the push that follows
        // that verb is what carries it: closing it would undo the reader's own click.
        let fresh = Window::blank("azzurra", "pluto");
        assert_eq!(fresh.last_at, None, "minted by /query, no row yet");
        let payload = json!({ "kind": "query_windows_list", "windows": {} });
        let applied = apply_with(
            "grappa:user:azzurra",
            &payload,
            vec![fresh],
            None,
            &[(7, "azzurra".to_string())],
        );
        assert_eq!(applied.windows[0].state, None);
        assert!(!applied.changed);
    }

    #[test]
    fn a_conversation_the_list_carries_again_is_reopened() {
        let mut closed = Window::blank("azzurra", "pluto");
        closed.state = Some(WindowState::Closed);
        closed.last_at = Some(1_795_864_159_495);
        let payload = json!({ "kind": "query_windows_list",
                              "windows": { "7": [{ "network_id": 7, "target_nick": "pluto" }] } });
        let applied = apply_with(
            "grappa:user:azzurra",
            &payload,
            vec![closed],
            None,
            &[(7, "azzurra".to_string())],
        );
        assert_eq!(applied.windows[0].state, None);
        // Reopened is subscribed again: the topic ended with the close.
        assert_eq!(applied.opened.len(), 1);
        assert_eq!(applied.opened[0].window, "pluto");
    }

    #[test]
    fn a_window_the_fold_brings_into_being_tells_the_relay_to_subscribe() {
        let payload =
            json!({ "kind": "window_pending", "network": "azzurra", "channel": "#nuovo" });
        let applied = apply("grappa:user:azzurra", &payload, talking());
        let opened = applied.opened.first().expect("a subscription");
        assert_eq!(opened.network, "azzurra");
        assert_eq!(opened.window, "#nuovo");
        assert_eq!(
            applied.windows.last().map(|w| w.name.as_str()),
            Some("#nuovo")
        );
    }

    #[test]
    fn a_refused_invite_takes_its_window_away_and_a_joined_one_stays() {
        let mut invited = Window::blank("azzurra", "#invito");
        invited.state = Some(WindowState::Invited);
        let payload = json!({ "kind": "window_invite_declined", "network": "azzurra",
                              "channel": "#invito" });
        let applied = apply(
            "grappa:channel:azzurra/#invito",
            &payload,
            vec![invited.clone()],
        );
        assert!(applied.windows.is_empty());
        // A window that already joined is not an invite, and stays.
        let mut joined = invited;
        joined.state = Some(WindowState::Joined);
        let applied = apply("grappa:channel:azzurra/#invito", &payload, vec![joined]);
        assert_eq!(applied.windows.len(), 1);
    }

    #[test]
    fn a_refusal_and_a_kick_say_what_happened_in_the_window_they_happened_in() {
        let failed = json!({ "kind": "join_failed", "network": "azzurra", "channel": "#chiuso",
                             "reason": "invite only", "numeric": 473 });
        let applied = apply("grappa:user:azzurra", &failed, talking());
        let rows = applied.rows.expect("a row");
        assert_eq!(rows[0].event.clone().expect("event").kind, "join_failed");
        assert_eq!(
            rows[0].event.clone().expect("event").meta.expect("meta")["numeric"],
            "473"
        );
        let kicked = json!({ "kind": "kicked", "network": "azzurra", "channel": "#tazzina",
                             "by": "chan", "reason": "basta" });
        let applied = apply("grappa:user:azzurra", &kicked, talking());
        let rows = applied.rows.expect("a row");
        assert_eq!(rows[0].event.clone().expect("event").kind, "kicked");
        assert_eq!(
            rows[0].event.clone().expect("event").meta.expect("meta")["by"],
            "chan"
        );
    }

    #[test]
    fn a_peer_away_lands_in_the_conversation_it_concerns() {
        let payload = json!({ "kind": "peer_away", "network": "azzurra",
                              "peer": "Pluto", "message": "torno dopo" });
        let applied = apply("grappa:user:azzurra", &payload, talking());
        let rows = applied.rows.expect("a row");
        assert_eq!(rows.len(), 1);
        // The DM is spelled `pluto` and the 301 spells the peer `Pluto`: folding one
        // side only would put the answer in the network's window instead of the thread.
        assert_eq!(rows[0].window_id, "azzurra/pluto");
        let event = rows[0].event.clone().expect("an event");
        assert_eq!(event.kind, "peer_away");
        assert_eq!(event.meta.expect("meta")["message"], "torno dopo");
    }

    #[test]
    fn a_peer_away_with_nowhere_to_go_and_no_words_is_not_a_row() {
        let no_dm = json!({ "kind": "peer_away", "network": "altra", "peer": "pluto",
                            "message": "torno" });
        assert!(apply("grappa:user:altra", &no_dm, talking()).rows.is_none());
        let no_words = json!({ "kind": "peer_away", "network": "azzurra", "peer": "pluto" });
        assert!(apply("grappa:user:azzurra", &no_words, talking())
            .rows
            .is_none());
    }

    #[test]
    fn an_answered_away_says_which_side_of_the_line_we_are_on_and_nothing_else() {
        let payload = json!({ "kind": "away_confirmed", "network": "azzurra", "state": "away" });
        let applied = apply("grappa:user:azzurra", &payload, talking());
        let rows = applied.rows.expect("a row");
        assert_eq!(rows[0].window_id, "azzurra/$server");
        assert_eq!(rows[0].event.clone().expect("an event").kind, "away");
        // A word this build does not know is a server it does not know.
        let strange = json!({ "kind": "away_confirmed", "network": "azzurra", "state": "busy" });
        assert!(apply("grappa:user:azzurra", &strange, talking())
            .rows
            .is_none());
    }

    #[test]
    fn a_dropped_send_is_the_one_row_a_reader_gets_about_that_message() {
        let payload = json!({ "kind": "e2e_send_dropped", "network": "azzurra",
                              "target": "pluto", "msgid": "m-2", "reason": "late" });
        let applied = apply("grappa:user:azzurra", &payload, talking());
        let rows = applied.rows.expect("a row");
        let event = rows[0].event.clone().expect("an event");
        assert_eq!(event.kind, "e2e_dropped");
        // The token travels as the server spelled it: the sentence is the renderer's.
        assert_eq!(event.meta.expect("meta")["reason"], "late");
    }

    #[test]
    fn a_recovery_step_this_build_cannot_read_is_not_drawn() {
        let ok = json!({ "kind": "recover_progress", "network": "azzurra",
                         "step": "identify", "status": "ok", "reason": null });
        let applied = apply("grappa:user:azzurra", &ok, talking());
        assert_eq!(
            applied.rows.expect("a row")[0]
                .event
                .clone()
                .expect("event")
                .kind,
            "recover_progress"
        );
        // The steps are the server's: inventing a sixth would be drawing a sequence
        // this client cannot know.
        let unknown = json!({ "kind": "recover_progress", "network": "azzurra",
                              "step": "teleport", "status": "ok" });
        assert!(apply("grappa:user:azzurra", &unknown, talking())
            .rows
            .is_none());
        let done = json!({ "kind": "recover_result", "network": "azzurra",
                           "outcome": "failed", "reason": "nick_unavailable" });
        let applied = apply("grappa:user:azzurra", &done, talking());
        assert_eq!(
            applied.rows.expect("a row")[0]
                .event
                .clone()
                .expect("event")
                .kind,
            "recover_result"
        );
    }

    #[test]
    fn what_arrived_while_we_were_away_is_a_heading_a_list_and_a_truthful_cap() {
        let payload = json!({
            "kind": "mentions_bundle", "network": "azzurra",
            "away_started_at": "2024-01-01T10:00:00Z", "away_ended_at": "2024-01-01T11:00:00Z",
            "truncated": true,
            "messages": [
                { "id": 1, "channel": "#tazzina", "sender": "vjt", "body": "ehi", "server_time": 1 },
                { "id": 2, "dm_with": "pluto", "sender": "pluto", "body": "", "server_time": 2 },
                { "id": 3, "channel": "#tazzina", "body": "senza mittente" },
            ],
        });
        let applied = apply("grappa:user:azzurra", &payload, talking());
        let rows = applied.rows.expect("rows");
        // head + two readable rows + the cap; the entry with no sender is not one a
        // reader can act on.
        assert_eq!(rows.len(), 4);
        assert_eq!(rows[0].event.clone().expect("event").kind, "mentions_head");
        assert_eq!(
            rows[1].event.clone().expect("event").meta.expect("meta")["where"],
            "#tazzina"
        );
        assert_eq!(
            rows[2].event.clone().expect("event").meta.expect("meta")["where"],
            "pluto"
        );
        assert_eq!(
            rows[3].event.clone().expect("event").kind,
            "mentions_truncated"
        );
    }

    #[test]
    fn an_empty_topology_says_so_instead_of_leaving_the_window_silent() {
        let empty = json!({ "kind": "links_bundle", "network": "azzurra", "entries": [] });
        let applied = apply("grappa:user:azzurra", &empty, talking());
        let rows = applied.rows.expect("rows");
        // A restricted network answers an empty bundle: hiding the topology is a
        // legitimate answer, and silence would look like a client that dropped it.
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[1].event.clone().expect("event").kind, "links_empty");

        let one = json!({ "kind": "links_bundle", "network": "azzurra", "mask": "*.test",
                          "entries": [{ "server": "a.test", "linked_to": "b.test",
                                        "hopcount": 1, "description": "salotto" }] });
        let applied = apply("grappa:user:azzurra", &one, talking());
        let rows = applied.rows.expect("rows");
        assert_eq!(rows.len(), 2);
        let meta = rows[1].event.clone().expect("event").meta.expect("meta");
        assert_eq!(meta["server"], "a.test");
        assert_eq!(meta["hopcount"], 1);
        assert_eq!(
            rows[0].event.clone().expect("event").meta.expect("meta")["mask"],
            "*.test"
        );
    }

    #[test]
    fn a_servers_own_answer_keeps_its_lines_as_the_rows_they_are() {
        let payload = json!({ "kind": "server_reply", "network": "azzurra", "source": "motd",
                              "lines": ["Benvenuto", "", 7, "- fine"] });
        let applied = apply("grappa:user:azzurra", &payload, talking());
        let rows = applied.rows.expect("rows");
        // head + one row per line that is text; the number is not a line.
        assert_eq!(rows.len(), 4);
        assert_eq!(
            rows[0].event.clone().expect("event").meta.expect("meta")["source"],
            "MOTD"
        );
        assert_eq!(rows[1].body, "Benvenuto");
        // A line has no event: the words *are* the row.
        assert!(rows[1].event.is_none());
    }

    /// Every row a frame mints carries its own id, because both ceilings that hold rows
    /// (`Thread::push`, and `settle` in the webview) drop a `(window, id)` they already
    /// have — an id shared by the rows of one kind left one MOTD line, one mention, one
    /// recovery step on screen.
    #[test]
    fn every_row_a_frame_draws_has_an_id_of_its_own() {
        let motd = json!({ "kind": "server_reply", "network": "azzurra", "source": "motd",
                          "lines": ["uno", "due", "tre"] });
        let mentions = json!({ "kind": "mentions_bundle", "network": "azzurra",
            "messages": [{ "channel": "#a", "sender": "vjt", "body": "uno" },
                         { "channel": "#b", "sender": "vjt", "body": "due" }] });
        let step = json!({ "kind": "recover_progress", "network": "azzurra",
                           "step": "identify", "status": "ok" });
        let mut ids: Vec<String> = Vec::new();
        for payload in [motd.clone(), motd.clone(), mentions, step.clone(), step] {
            for row in apply("grappa:user:azzurra", &payload, talking()).rows.unwrap_or_default() {
                ids.push(row.id);
            }
        }
        // The MOTD is drawn twice, and its second copy is not the first one.
        assert_eq!(ids.len(), 4 + 4 + 3 + 1 + 1);
        let unique: std::collections::BTreeSet<&String> = ids.iter().collect();
        assert_eq!(unique.len(), ids.len(), "two rows share an id: {ids:?}");
        assert!(ids.iter().all(|id| id.starts_with("local-")));
    }

    #[test]
    fn our_own_modes_move_on_the_window_and_the_change_is_what_redraws_it() {
        // The event names the network by **id** and never by slug (§3): the window
        // that carries that id is the one the switches land on, and the payload the
        // one a live server sends (`tests/live_umode.rs`).
        let stamped = || {
            let mut windows = talking();
            for window in &mut windows {
                if window.name == SERVER_WINDOW {
                    window.network_id = Some(7);
                }
            }
            windows
        };
        let payload = json!({ "kind": "umode_changed", "network_id": 7,
                              "modes": ["i", "w"] });
        let applied = apply("grappa:user:vjt", &payload, stamped());
        let server = applied
            .windows
            .iter()
            .find(|window| window.name == SERVER_WINDOW)
            .expect("the server window");
        assert_eq!(server.umodes, Some(vec!["i".to_string(), "w".to_string()]));
        assert!(applied.row.is_some(), "the row lands in $server");
        assert!(applied.changed, "a change of ours is what redraws the dialog");
        // The supported list is not a change of ours: it is the menu the dialog draws,
        // and `changed` is what makes it redraw.
        let supported = json!({ "kind": "supported_umodes_changed", "network_id": 7,
                                "modes": ["i", "w", "x"] });
        let applied = apply("grappa:user:vjt", &supported, stamped());
        let server = applied
            .windows
            .iter()
            .find(|window| window.name == SERVER_WINDOW)
            .expect("the server window");
        assert_eq!(server.supported_umodes.as_ref().map(Vec::len), Some(3));
        assert!(!applied.changed, "the menu is not a change of ours");
        // A session whose windows were never stamped still has `/boot`'s pairs, and
        // that is the one table that can turn the id into a name.
        let applied = apply_with(
            "grappa:user:vjt",
            &payload,
            talking(),
            None,
            &[(7, "azzurra".to_string())],
        );
        let server = applied
            .windows
            .iter()
            .find(|window| window.name == SERVER_WINDOW)
            .expect("the server window");
        assert_eq!(server.umodes, Some(vec!["i".to_string(), "w".to_string()]));
    }

    #[test]
    fn a_whois_is_a_frame_and_a_whois_without_a_target_is_not() {
        let payload = json!({ "kind": "whois_bundle", "network": "azzurra", "target": "vjt",
                              "nick": { "nick": "vjt" } });
        let applied = apply("grappa:user:azzurra", &payload, windows());
        match applied.frame.expect("a frame") {
            crate::digest::Frame::Whois { target, bundle } => {
                assert_eq!(target, "vjt");
                // The bundle is handed up as it came: re-shaping it here would be a
                // second copy of the wire's field names.
                assert_eq!(bundle["nick"]["nick"], "vjt");
            }
            other => panic!("expected a whois, got {other:?}"),
        }
        // A card with no name on it is worse than no card.
        let applied = apply(
            "grappa:user:azzurra",
            &json!({ "kind": "whois_bundle" }),
            windows(),
        );
        assert!(applied.frame.is_none());
    }

    #[test]
    fn a_names_burst_is_the_servers_answer_and_needs_a_channel_to_be_about() {
        let payload = json!({ "kind": "names_reply", "network": "azzurra", "channel": "#tazzina",
                              "members": [{ "nick": "vjt" }, 7] });
        let applied = apply("grappa:channel:azzurra/#tazzina", &payload, windows());
        match applied.frame.expect("a frame") {
            crate::digest::Frame::Names {
                channel, members, ..
            } => {
                assert_eq!(channel, "#tazzina");
                // A row that is not an object is not a member.
                assert_eq!(members.len(), 1);
            }
            other => panic!("expected names, got {other:?}"),
        }
    }

    #[test]
    fn a_lusers_tally_keeps_the_numbers_and_drops_everything_else() {
        let payload = json!({ "kind": "lusers_bundle", "network": "azzurra",
                              "users": 12, "invisible": 0, "operators": 0, "servers": 1,
                              "unknown": null, "note": "x" });
        let applied = apply("grappa:user:azzurra", &payload, windows());
        match applied.frame.expect("a frame") {
            crate::digest::Frame::Lusers { network, counts } => {
                assert_eq!(network, "azzurra");
                assert_eq!(counts.get("users"), Some(&12));
                // A zero is an answer: an ircd with no operators, or nothing invisible.
                assert_eq!(counts.get("invisible"), Some(&0));
                assert_eq!(counts.get("operators"), Some(&0));
                // `null` is the reply that did not carry the count, and a key that is not
                // a number is not a count at all.
                assert!(!counts.contains_key("unknown"));
                assert!(!counts.contains_key("note"));
            }
            other => panic!("expected lusers, got {other:?}"),
        }
    }

    #[test]
    fn a_setting_push_reaches_the_caller_with_its_null_intact() {
        let applied = apply(
            "grappa:user:azzurra",
            &json!({ "kind": "away_nick_suffix_changed", "away_nick_suffix": null }),
            windows(),
        );
        match applied.frame.expect("a frame") {
            crate::digest::Frame::Setting { push } => {
                assert_eq!(
                    push,
                    crate::digest::SettingsPush::AwayNickSuffix { suffix: None }
                )
            }
            other => panic!("expected a setting, got {other:?}"),
        }
    }

    #[test]
    fn a_presence_error_is_dropped_unless_it_says_list_full() {
        // `reason` is a closed set with one member: anything else is a server this
        // build does not know, and guessing would invent an error the user cannot act on.
        let unknown = json!({ "kind": "presence_error", "network_id": 1,
                              "reason": "something_else", "detail": "troppa gente" });
        assert!(apply("grappa:user:azzurra", &unknown, windows())
            .frame
            .is_none());
        let full = json!({ "kind": "presence_error", "network_id": 1,
                           "reason": "list_full", "detail": "troppa gente" });
        assert!(apply("grappa:user:azzurra", &full, windows())
            .frame
            .is_some());
    }

    #[test]
    fn a_scan_is_a_frame_and_so_is_the_bundle_the_server_serves_itself() {
        let applied = apply(
            "grappa:user:azzurra",
            &json!({ "kind": "directory_progress", "network": "azzurra", "count": 42 }),
            windows(),
        );
        match applied.frame.expect("a frame") {
            crate::digest::Frame::Directory { scan, .. } => {
                assert_eq!(scan, crate::digest::Scan::Running { count: 42 })
            }
            other => panic!("expected a scan, got {other:?}"),
        }
        // An empty bundle is not this shell's version, and not a bundle at all.
        assert!(apply(
            "grappa:user:azzurra",
            &json!({ "kind": "bundle_hash" }),
            windows()
        )
        .frame
        .is_none());
        assert!(apply(
            "grappa:user:azzurra",
            &json!({ "kind": "bundle_hash", "hash": "abc" }),
            windows()
        )
        .frame
        .is_some());
    }

    #[test]
    fn a_kind_this_slice_does_not_fold_changes_nothing() {
        let applied = apply(
            "grappa:user:vjt",
            &json!({"kind": "message", "network": "azzurra"}),
            windows(),
        );
        assert!(!applied.changed);
        assert!(
            applied.row.is_none(),
            "the row kinds are the next slice, not a guess"
        );
    }
}
