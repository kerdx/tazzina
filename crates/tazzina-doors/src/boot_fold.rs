//! `/boot` assembled once, where it enters.
//!
//! A cold start is two requests (`/boot`, `/me`) and no fan-out per channel: the
//! whole conversation list and the newest page of every thread arrive in one
//! answer, which the webview used to walk itself (`ui/src/boot.ts::conversationsFromBoot`).
//! That walk decides things the session owns, not the screen:
//!
//! - which windows exist — every declared channel, every direct message that has
//!   history (a DM has no channel entry), and the one window a network talks to
//!   itself in (`$server`, the name the shell subscribes to upstream);
//! - what kind each one is, and which network id it belongs to (the socket verbs
//!   are keyed by that number, the REST paths by the slug, and nothing else in the
//!   payload holds both);
//! - the order of the list — by the row's own `server_time`, never the printed
//!   clock, with the case-blind name as the tie-break (the same rule
//!   `ui/src/settings.ts::orderWindows` uses).
//!
//! It runs **inside the boot door**, not in a door of its own: the payload is
//! assembled where it is parsed, so the trip across IPC is the one the cold start
//! already pays. What stays in the webview is what only the reader's machine can
//! say — the clock in their locale and the sentence in their language, both of
//! which [`with_boot`] deliberately leaves empty (`lastAt` and the wire row
//! are here; `lastActivity` and `body` are the renderer's).

use serde_json::{json, Map, Value};

/// The window a network talks to itself in.
///
/// Not a name this client invented: the shell joins the channel topic called
/// `$server` for every network (`src-tauri/src/lib.rs`), grappa keeps `$server`
/// history under that key in `/boot`, and the socket routes a network's own news
/// there. A window named after the network would receive none of it.
pub const SERVER_WINDOW: &str = "$server";

/// Rows a human wrote. Everything else is a membership or state change, and its
/// sentence is composed by the renderer.
fn is_window_name(name: &str) -> bool {
    name.starts_with('#') || name.starts_with('&')
}

/// `networks` is an array in the generated type, and a single object when a
/// deployment answers with one network. Both are the same list.
fn networks_of(boot: &Value) -> Vec<Value> {
    match boot.get("networks") {
        Some(Value::Array(rows)) => rows.clone(),
        Some(Value::Object(_)) => vec![boot.get("networks").cloned().unwrap_or(Value::Null)],
        _ => Vec::new(),
    }
}

/// The `server_time` of the last row of a thread, in the units it arrived in.
fn last_at(rows: &[Value]) -> Option<i64> {
    rows.last()
        .and_then(|row| row.get("server_time"))
        .and_then(Value::as_i64)
}

/// Whether a row is worth carrying to a screen.
///
/// `server_event` is how the server records what happened to the connection, and
/// that row carries the server's own host with no text at all: drawn, it puts the
/// host's name in the network's window once per connect, and a year of reconnects
/// is a wall of the same line with the MOTD buried behind it. The MOTD itself
/// arrives the same way, **with** text, and is kept: there the row is the words.
///
/// The other half of the rule — an empty row whose kind the renderer can phrase —
/// stays in the renderer, because it asks the i18n catalogue a question.
fn readable(kind: &str, body: &str) -> bool {
    !(kind == "server_event" && body.trim().is_empty())
}

fn kept(rows: Vec<Value>) -> Vec<Value> {
    rows.into_iter()
        .filter(|row| {
            let kind = row.get("kind").and_then(Value::as_str).unwrap_or("");
            let body = row.get("body").and_then(Value::as_str).unwrap_or("");
            readable(kind, body)
        })
        .collect()
}

fn window(
    slug: &str,
    name: &str,
    network_id: Option<i64>,
    kind: &str,
    rows: &[Value],
) -> Value {
    let mut map = Map::new();
    map.insert("id".into(), json!(format!("{slug}/{name}")));
    map.insert("name".into(), json!(name));
    map.insert("network".into(), json!(slug));
    if let Some(id) = network_id {
        map.insert("networkId".into(), json!(id));
    }
    map.insert("kind".into(), json!(kind));
    if let Some(at) = last_at(rows) {
        map.insert("lastAt".into(), json!(at));
    }
    Value::Object(map)
}

/// The whole `/boot` walk: windows, the network refs, and the rows per window.
pub fn with_boot(value: Value) -> Value {
    let boot = value;
    let networks = networks_of(&boot);
    let nick = networks
        .iter()
        .find_map(|network| network.get("nick").and_then(Value::as_str))
        .filter(|nick| !nick.is_empty())
        .map(|nick| Value::String(nick.to_string()))
        .unwrap_or(Value::Null);

    let channels = boot.get("channels").cloned().unwrap_or(json!({}));
    let heads = boot.get("heads").cloned().unwrap_or(json!({}));

    // Every slug the payload mentions, in the order the networks named it, then
    // whatever only `channels` or only `heads` knows about.
    let mut slugs: Vec<String> = Vec::new();
    let push = |slug: &str, slugs: &mut Vec<String>| {
        if !slugs.iter().any(|known| known == slug) {
            slugs.push(slug.to_string());
        }
    };
    for network in &networks {
        if let Some(slug) = network.get("slug").and_then(Value::as_str) {
            push(slug, &mut slugs);
        }
    }
    for source in [&channels, &heads] {
        if let Some(map) = source.as_object() {
            for slug in map.keys() {
                push(slug, &mut slugs);
            }
        }
    }

    let mut refs: Vec<Value> = Vec::new();
    let mut windows: Vec<Value> = Vec::new();
    let mut rows: Map<String, Value> = Map::new();

    for slug in slugs {
        let network = networks
            .iter()
            .find(|network| network.get("slug").and_then(Value::as_str) == Some(slug.as_str()));
        let network_id = network.and_then(|network| network.get("id")).and_then(Value::as_i64);
        let declared = channels
            .get(&slug)
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        let history = heads.get(&slug).cloned().unwrap_or(json!({}));

        if let Some(id) = network_id {
            refs.push(json!({ "id": id, "slug": slug }));
        }

        let mut names: Vec<String> = Vec::new();
        let add = |name: &str, names: &mut Vec<String>| {
            if !names.iter().any(|known| known == name) {
                names.push(name.to_string());
            }
        };
        for channel in &declared {
            if let Some(name) = channel.get("name").and_then(Value::as_str) {
                add(name, &mut names);
            }
        }
        if let Some(map) = history.as_object() {
            for name in map.keys() {
                // A DM has no channel entry: it exists because it has history.
                if !is_window_name(name) {
                    add(name, &mut names);
                }
            }
        }
        // `$server` is not a conversation: it gets its own kind below.
        names.retain(|name| name != SERVER_WINDOW);

        for name in names {
            let thread = kept(
                history
                    .get(&name)
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default(),
            );
            let kind = if is_window_name(&name) { "channel" } else { "dm" };
            let built = window(&slug, &name, network_id, kind, &thread);
            if !thread.is_empty() {
                rows.insert(format!("{slug}/{name}"), Value::Array(thread));
            }
            windows.push(built);
        }

        let server_rows = kept(
            history
                .get(SERVER_WINDOW)
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default(),
        );
        windows.push(window(&slug, SERVER_WINDOW, network_id, "server", &server_rows));
        if !server_rows.is_empty() {
            rows.insert(format!("{slug}/{SERVER_WINDOW}"), Value::Array(server_rows));
        }
    }

    // §4.6: the order is `lastAt` (the row's `server_time`), never the printed
    // clock — 23:59 yesterday must not outrank 00:01 today, which a sort on the
    // printed `HH:MM` cannot even see. The tie-break is the name without regard
    // to case, which is what `localeCompare('it', {sensitivity: 'base'})` did.
    windows.sort_by(|left, right| {
        let at = |window: &Value| window.get("lastAt").and_then(Value::as_i64).unwrap_or(0);
        let name = |window: &Value| {
            window
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_lowercase()
        };
        at(right).cmp(&at(left)).then_with(|| name(left).cmp(&name(right)))
    });

    json!({
        "nick": nick,
        "networks": refs,
        "windows": windows,
        "rows": Value::Object(rows),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn boot() -> Value {
        json!({
            "networks": [{ "id": 3, "slug": "azzurra", "nick": "vjt" }],
            "channels": { "azzurra": [{ "name": "#rust" }, { "name": "#it-opers" }] },
            "heads": {
                "azzurra": {
                    "#it-opers": [
                        { "id": 1, "server_time": 100, "kind": "privmsg", "sender": "Sonic", "body": "ciao" },
                        { "id": 2, "server_time": 200, "kind": "join", "sender": "Lucy" }
                    ],
                    "Guest87449": [
                        { "id": 3, "server_time": 300, "kind": "privmsg", "sender": "Guest87449", "body": "ehi" }
                    ],
                    "$server": [
                        { "id": 4, "server_time": 400, "kind": "server_event", "body": "MOTD" }
                    ]
                }
            }
        })
    }

    fn ids(assembled: &Value) -> Vec<String> {
        assembled["windows"]
            .as_array()
            .unwrap()
            .iter()
            .map(|window| window["id"].as_str().unwrap().to_string())
            .collect()
    }

    #[test]
    fn builds_a_window_per_declared_channel_and_one_per_dm_that_has_history() {
        let assembled = with_boot(boot());
        assert_eq!(assembled["nick"], json!("vjt"));
        let mut found = ids(&assembled);
        found.sort();
        assert_eq!(
            found,
            vec!["azzurra/#it-opers", "azzurra/#rust", "azzurra/$server", "azzurra/Guest87449"]
        );
        let kind = |id: &str| {
            assembled["windows"]
                .as_array()
                .unwrap()
                .iter()
                .find(|window| window["id"] == json!(id))
                .unwrap()["kind"]
                .clone()
        };
        assert_eq!(kind("azzurra/Guest87449"), json!("dm"));
        assert_eq!(kind("azzurra/#rust"), json!("channel"));
        assert_eq!(kind("azzurra/$server"), json!("server"));
    }

    #[test]
    fn carries_the_rows_of_every_window_under_its_id() {
        let assembled = with_boot(boot());
        let rows = &assembled["rows"];
        assert_eq!(rows["azzurra/#it-opers"].as_array().unwrap().len(), 2);
        assert_eq!(rows["azzurra/Guest87449"].as_array().unwrap().len(), 1);
        assert_eq!(rows["azzurra/$server"].as_array().unwrap().len(), 1);
        // A channel with no history has no entry at all: absence is not an empty page.
        assert!(rows.get("azzurra/#rust").is_none());
    }

    #[test]
    fn sorts_by_the_rows_own_instant_and_names_the_tie_break() {
        let assembled = with_boot(json!({
            "networks": [{ "id": 1, "slug": "net", "nick": "me" }],
            "channels": { "net": [{ "name": "#b" }, { "name": "#a" }] },
            "heads": {
                "net": {
                    "#b": [{ "id": 1, "server_time": 50 }],
                    "#a": [{ "id": 2, "server_time": 50 }],
                    "$server": []
                }
            }
        }));
        // Same instant: `#a` before `#b`, and the empty `$server` last.
        assert_eq!(ids(&assembled), vec!["net/#a", "net/#b", "net/$server"]);
    }

    #[test]
    fn carries_the_id_of_every_network_which_is_how_the_wire_names_them() {
        let assembled = with_boot(json!({
            "networks": [
                { "id": 1, "slug": "azzurra", "nick": "tazzina" },
                { "id": 7, "slug": "rizon", "nick": "tazzina" }
            ],
            "channels": { "azzurra": [{ "name": "#prova" }] }
        }));
        assert_eq!(
            assembled["networks"],
            json!([{ "id": 1, "slug": "azzurra" }, { "id": 7, "slug": "rizon" }])
        );
    }

    #[test]
    fn survives_a_payload_with_nothing_in_it() {
        let assembled = with_boot(json!({}));
        assert_eq!(assembled["windows"], json!([]));
        assert_eq!(assembled["rows"], json!({}));
        assert_eq!(assembled["nick"], Value::Null);
        assert_eq!(assembled["networks"], json!([]));
        let nulls = with_boot(json!({ "networks": null, "channels": null, "heads": null }));
        assert_eq!(nulls["windows"], json!([]));
    }

    #[test]
    fn accepts_a_single_network_object_as_the_generated_type_allows() {
        let assembled = with_boot(json!({
            "networks": { "slug": "libera", "nick": "kerd" },
            "channels": { "libera": [{ "name": "#rust" }] }
        }));
        assert_eq!(assembled["nick"], json!("kerd"));
        assert_eq!(ids(&assembled), vec!["libera/#rust", "libera/$server"]);
        // No `id` on the network: the window carries no `networkId` rather than a guess.
        assert!(assembled["windows"][0].get("networkId").is_none());
    }

    #[test]
    fn drops_the_server_event_that_only_carries_a_host_name() {
        let assembled = with_boot(json!({
            "networks": [{ "id": 1, "slug": "net", "nick": "me" }],
            "channels": { "net": [{ "name": "#c" }] },
            "heads": {
                "net": {
                    "#c": [{ "id": 1, "server_time": 10 }],
                    "$server": [
                        // One per reconnect, with no text: nothing to draw.
                        { "id": 2, "server_time": 20, "kind": "server_event", "sender": "ergo.test" },
                        // The MOTD arrives the same way and *is* the words.
                        { "id": 3, "server_time": 30, "kind": "server_event", "sender": "ergo.test", "body": "benvenuto" }
                    ]
                }
            }
        }));
        let rows = assembled["rows"]["net/$server"].as_array().unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["id"], json!(3));
        // The window still exists, and still sorts on the row that survived.
        assert_eq!(assembled["windows"][0]["id"], json!("net/$server"));
    }

    #[test]
    fn a_network_with_no_channel_still_gets_its_own_window() {
        let assembled = with_boot(json!({
            "networks": [{ "id": 2, "slug": "net", "nick": "me" }],
            "channels": {},
            "heads": {}
        }));
        assert_eq!(ids(&assembled), vec!["net/$server"]);
    }
}
