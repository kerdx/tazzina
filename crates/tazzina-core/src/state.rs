//! The fold: one frame from the socket, and what the screen should do with it.
//!
//! This is `live.ts`'s `applyLive`, moved to Rust a kind at a time. The rule that makes the
//! move possible without a rewrite of the components is that the answer keeps the **same
//! shape**: `Applied`, camelCase, an absent field rather than `null`, and the whole window
//! list in every answer (a fold over one window is still a list, and a sparse answer would
//! make every caller merge).
//!
//! What is here is a **slice**: the frames whose fold is state and nothing else — the
//! credential's state, the badge, the network's own facts, the channel's mode set and
//! creation time, a rename, and the three «re-read the surfaces» instructions. The row and
//! digest kinds are the next slice, and until they land the caller must keep reading them
//! from the TypeScript fold: a frame this function does not know comes back untouched,
//! which is safe for a kind that changes nothing and a lie for one that does.

use serde_json::Value;

use crate::isupport;
use crate::mode::ModeState;
use crate::window::{
    Applied, ArchiveChanged, KeepNick, NetworkState, Progress, Window, WindowState,
};

/// One frame's topic, split the way grappa spells it: `grappa:user:<user>/<network>`,
/// `grappa:network:<id>/<network>`, and the channel topic with the window's name last.
pub struct Topic<'a> {
    pub user: &'a str,
    pub network: Option<&'a str>,
    pub window: Option<&'a str>,
}

pub fn parse_topic(topic: &str) -> Option<Topic<'_>> {
    let rest = topic.strip_prefix("grappa:")?;
    let (scope, tail) = rest.split_once(':')?;
    // `user:<user>`, `network:<id>` — the window, when there is one, is after the slash.
    let (head, window) = match tail.split_once('/') {
        Some((head, window)) => (head, Some(window)),
        None => (tail, None),
    };
    Some(Topic {
        user: head,
        network: match scope {
            "user" => None,
            _ => window,
        },
        window: if scope == "user" { window } else { None },
    })
}

/// Fold one event into the screen's state.
///
/// `topic` is the Phoenix topic the frame arrived on, `payload` the event body. A payload
/// without a `kind` is not an event and changes nothing.
pub fn apply(topic: &str, payload: &Value, windows: Vec<Window>) -> Applied {
    let kind = payload.get("kind").and_then(Value::as_str).unwrap_or("");
    let parsed = parse_topic(topic);
    let network = payload
        .get("network")
        .and_then(Value::as_str)
        .or_else(|| parsed.as_ref().and_then(|parsed| parsed.network));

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
                    own_nick: Some(nick.to_string()),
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
        "joined" | "window_pending" | "window_invited" | "join_failed" | "kicked" | "parted"
        | "closed" => {
            let Some(state) = state_of(kind) else {
                return Applied::untouched(windows);
            };
            let Some(name) = payload
                .get("channel")
                .and_then(Value::as_str)
                .or_else(|| parsed.as_ref().and_then(|parsed| parsed.window))
            else {
                return Applied::untouched(windows);
            };
            let Some(slug) = network else {
                return Applied::untouched(windows);
            };
            let folded = name.to_lowercase();
            let at = windows.iter().position(|window| {
                window.network == slug && window.name.to_lowercase() == folded
            });
            // Only the five frames that say a channel **exists** may create a window;
            // everything else is a fact about one, and a fact with nothing to be about is
            // dropped rather than turned into an empty row.
            let Some(at) = at else {
                if state != WindowState::Joined {
                    return Applied::untouched(windows);
                }
                let mut next = windows;
                let mut window = Window::blank(slug, name);
                window.state = Some(state);
                next.push(window);
                return Applied::changed(next);
            };
            let mut next = windows;
            let mut window = next[at].clone();
            window.state = Some(state);
            // A PART or a KICK ends the traffic but keeps the thread: the rows are still
            // worth reading, so the window stays and only `state` moves.
            next[at] = window;
            Applied::changed(next)
        }
        // A kind this slice does not fold yet comes back untouched, which is the same
        // answer the TypeScript fold gives an unknown kind.
        _ => Applied::untouched(windows),
    }
}

fn state_of(kind: &str) -> Option<WindowState> {
    match kind {
        "joined" => Some(WindowState::Joined),
        "window_pending" => Some(WindowState::Pending),
        "window_invited" => Some(WindowState::Invited),
        "join_failed" => Some(WindowState::Failed),
        "kicked" => Some(WindowState::Kicked),
        "parted" | "closed" => Some(WindowState::Closed),
        _ => None,
    }
}

fn text(payload: &Value, key: &str) -> Option<String> {
    payload
        .get(key)
        .and_then(Value::as_str)
        .map(str::to_string)
}

/// Apply a change to the one window a frame names, on the network it names.
fn with_window(
    windows: Vec<Window>,
    network: Option<&str>,
    name: &str,
    change: impl Fn(&Window) -> Window,
) -> Applied {
    let folded = name.to_lowercase();
    let mut changed = false;
    let next: Vec<Window> = windows
        .into_iter()
        .map(|window| {
            let same_network = network.is_none_or(|slug| window.network == slug);
            if !same_network || window.name.to_lowercase() != folded {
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
    fn a_topic_says_which_user_network_and_window_a_frame_belongs_to() {
        let topic = parse_topic("grappa:user:tazzina/azzurra").expect("a topic");
        assert_eq!(topic.user, "tazzina");
        assert_eq!(topic.window, Some("azzurra"));
        let topic = parse_topic("grappa:channel:azzurra/#tazzina").expect("a topic");
        assert_eq!(topic.network, Some("#tazzina"));
        assert!(parse_topic("something:else").is_none());
    }

    #[test]
    fn a_severed_bearer_is_the_one_thing_that_moves_the_caller() {
        let applied = apply("grappa:user:vjt/azzurra", &json!({"kind": "web_session_severed"}), windows());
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
        let payload = json!({"kind": "connection_progress", "network": "azzurra", "state": "connecting"});
        let applied = apply("grappa:user:vjt", &payload, windows());
        assert_eq!(applied.progress.expect("a progress").state, "connecting");
        assert!(applied.network_state.is_none(), "a link is not a credential");
        // And a value that is not one of the two is not worth a dot.
        let payload = json!({"kind": "connection_progress", "network": "azzurra", "state": "parked"});
        assert!(apply("grappa:user:vjt", &payload, windows()).progress.is_none());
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
        let payload = json!({"kind": "archive_purged", "network_slug": "azzurra", "target": "#vecchio"});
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
        assert_eq!(applied.own_nick.as_deref(), Some("vjt2"));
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

    #[test]
    fn leaving_ends_the_traffic_but_keeps_the_thread() {
        let payload = json!({"kind": "parted", "network": "azzurra", "channel": "#tazzina"});
        let applied = apply("grappa:channel:azzurra/#tazzina", &payload, windows());
        assert!(applied.changed);
        let window = applied
            .windows
            .iter()
            .find(|window| window.name == "#tazzina")
            .expect("the channel is still there");
        assert_eq!(window.state, Some(WindowState::Closed));
    }

    #[test]
    fn a_kind_this_slice_does_not_fold_changes_nothing() {
        let applied = apply("grappa:user:vjt", &json!({"kind": "message", "network": "azzurra"}), windows());
        assert!(!applied.changed);
        assert!(applied.row.is_none(), "the row kinds are the next slice, not a guess");
    }
}
