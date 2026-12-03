//! The numbered answers, read once where they land: the 352/354 of a `/who`, the
//! 311/312/318 of a `/whois`, the 367 of a `/banlist` — and the operator's block,
//! which is the same kind of reading.
//!
//! Four readers of the webview turned those answers into rows on every render:
//! `ui/src/who.ts` re-read the `/who` reply and sorted it per paint, `whois.ts`
//! asked the same bundle seven questions, `banlist.ts` re-read a card's entry,
//! `serverFacts.ts` narrowed the operator block a second time (the session reads
//! it too, `digest::facts_of`). Every one of them derived the same facts from the
//! same JSON, in a different language from the session that produced it.
//!
//! The fifth — `ui/src/network.ts`, which projects a row into the boxes of a form
//! and folds an answer back onto rows only the pane holds — stays in the webview,
//! and says why in its own header.
//!
//! The seam is [`with_numerics`], chained beside [`crate::with_mirc`] and
//! [`crate::roster::with_roster`]: it walks a value the shells hand to the webview
//! and writes what a screen would otherwise derive.
//!
//! - a `who` frame: every element of `users` the server named a nick for carries
//!   the seven fields of a row and `at` — its place in each of the ten orders the
//!   table can be read in (see below);
//! - a `whois` frame: the bundle carries `facts`, one object with the host a ban
//!   should name, the identity, the answer's presence and what the card draws;
//! - a `banlist` frame: every entry carries `ban`, the mask/setter/timestamp a row
//!   is, or `null` when there is nothing to remove;
//! - a window's `isupport` table carries `listLetters`: the type-A letters the
//!   network will answer a list query for, which is what a `/banlist` switcher may
//!   offer and nothing else;
//! - a `GET /api/server-settings` answer (through [`with_server_facts`], which a
//!   door applies) carries `facts`, the same shape the `server_facts` push already
//!   arrives in — [`tazzina_core::digest::facts_of`] is the one reader of both.
//!
//! ## Why an order travels as a place and not as a comparator
//!
//! A `/who` table is sorted by the reader's click, and a click happens long after
//! the frame landed: Rust cannot be asked again without a door, and a door would
//! put the rules in two places again. So the seam answers every order at once — the
//! five columns, ascending and descending — as each row's **position** in that
//! order, and the table picks a side and sorts ten numbers. The rules stay here,
//! pinned by tests: case-insensitively, an empty cell last whichever way the column
//! is read, and ties broken on the nick so two rows never swap between renders.
//!
//! Byte order, not the browser's collation: `localeCompare` answers differently on
//! two operating systems, and a column that reads one way on a laptop and another
//! on a phone is not an order. Nicks are ASCII in practice; a nick with an accent
//! sorts by its code points on every device.

use std::cmp::Ordering;

use serde_json::{json, Map, Value};

use tazzina_core::digest;

/// The five columns a 352 fills, in the order the table draws them.
pub const WHO_COLUMNS: [&str; 5] = ["nick", "identity", "server", "realname", "channel"];

// ---------------------------------------------------------------- the 352/354

/// One row of a `/who` answer, already narrowed: every field a string, the ones
/// that can be absent empty.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WhoRow {
    pub nick: String,
    /// `user@host`, joined once; one half is enough, and neither leaves it empty.
    pub identity: String,
    pub server: String,
    pub realname: String,
    pub channel: String,
    pub modes: String,
    /// The 352's hop count, when it was a number.
    pub hops: Option<i64>,
}

impl WhoRow {
    /// The cell a column sorts by, or `""` for a column no table has.
    pub fn cell(&self, column: usize) -> &str {
        match column {
            0 => &self.nick,
            1 => &self.identity,
            2 => &self.server,
            3 => &self.realname,
            4 => &self.channel,
            _ => "",
        }
    }
}

/// A string field, trimmed; `None` when the server sent something else or nothing.
fn text(value: Option<&Value>) -> Option<String> {
    let value = value?.as_str()?.trim();
    if value.is_empty() {
        None
    } else {
        Some(value.to_string())
    }
}

/// A string field read as a cell: a missing one is empty, never a made-up word.
fn cell(value: Option<&Value>) -> String {
    text(value).unwrap_or_default()
}

/// The rows of a `who_user` list — `{nick, user, host, server, modes, hops,
/// realname, channel}` (`session_wire.ex`, `who_user/1`).
///
/// A user the server named no nick for is not a row: it has nothing to be a row
/// about. Everything else is copied, trimmed, and the identity joined.
pub fn who_rows(users: &[Value]) -> Vec<WhoRow> {
    classify(users).0
}

/// The rows, and — for each element of the input — which row it became.
///
/// The seam needs the second half to write a row back onto the object it came
/// from: the webview keeps the raw entry too (`user`, `host`), because the prose
/// line of a `/who` reads those two.
fn classify(users: &[Value]) -> (Vec<WhoRow>, Vec<Option<usize>>) {
    let mut rows = Vec::new();
    let mut placement = Vec::with_capacity(users.len());
    for user in users {
        let fields = user.as_object();
        let nick = fields.and_then(|fields| text(fields.get("nick")));
        let Some(nick) = nick else {
            placement.push(None);
            continue;
        };
        let field = |key: &str| fields.and_then(|fields| fields.get(key));
        let user_name = cell(field("user"));
        let host = cell(field("host"));
        let identity = match (user_name.is_empty(), host.is_empty()) {
            (false, false) => format!("{user_name}@{host}"),
            (false, true) => user_name,
            (true, false) => host,
            (true, true) => String::new(),
        };
        placement.push(Some(rows.len()));
        rows.push(WhoRow {
            nick,
            identity,
            server: cell(field("server")),
            realname: cell(field("realname")),
            channel: cell(field("channel")),
            modes: cell(field("modes")),
            hops: field("hops").and_then(Value::as_i64),
        });
    }
    (rows, placement)
}

/// The order one column is read in, as positions into `rows`.
///
/// Case-insensitively, because `Alice` and `alice` are one neighbourhood. An empty
/// cell sorts last in **both** directions: a row with no realname is not evidence
/// about the alphabet, it is a cell nobody filled. Ties break on the nick, so two
/// rows never swap between renders.
pub fn who_order(rows: &[WhoRow], column: usize, descending: bool) -> Vec<usize> {
    let mut order: Vec<usize> = (0..rows.len()).collect();
    order.sort_by(|left, right| compare(rows, *left, *right, column, descending));
    order
}

fn compare(rows: &[WhoRow], left: usize, right: usize, column: usize, descending: bool) -> Ordering {
    let by_nick = || {
        rows[left]
            .nick
            .to_ascii_lowercase()
            .cmp(&rows[right].nick.to_ascii_lowercase())
    };
    let a = rows[left].cell(column).to_ascii_lowercase();
    let b = rows[right].cell(column).to_ascii_lowercase();
    if a.is_empty() || b.is_empty() {
        if a == b {
            return by_nick();
        }
        return if a.is_empty() {
            Ordering::Greater
        } else {
            Ordering::Less
        };
    }
    if a != b {
        let order = a.cmp(&b);
        return if descending { order.reverse() } else { order };
    }
    by_nick()
}

/// Every row's place in each of the ten orders: `[column][0]` ascending,
/// `[column][1]` descending.
fn places(rows: &[WhoRow]) -> Vec<[[usize; 2]; 5]> {
    let mut places = vec![[[0usize; 2]; 5]; rows.len()];
    for (column, _) in WHO_COLUMNS.iter().enumerate() {
        for (side, descending) in [(0usize, false), (1, true)] {
            for (position, row) in who_order(rows, column, descending).into_iter().enumerate() {
                places[row][column][side] = position;
            }
        }
    }
    places
}

/// A `who` frame, dressed: each element that is a row carries the row and its
/// places, and each element that is not is left exactly as it came — the thread
/// still draws it, and dropping it would be this walk's decision to lose a user.
fn dress_who(map: &mut Map<String, Value>) {
    let Some(Value::Array(users)) = map.get("users") else {
        return;
    };
    let (rows, placement) = classify(users);
    let places = places(&rows);
    let mut dressed = users.clone();
    for (index, row) in placement.into_iter().enumerate() {
        // `placement` already carries the row this element became: an element with no
        // nick takes no place, so the input position and the row's index drift apart the
        // first time one is skipped — and the dressed row would wear the next one's
        // places, or none at all.
        let Some(row) = row else {
            continue;
        };
        let Some(places) = places.get(row).copied() else {
            continue;
        };
        let Some(Value::Object(fields)) = dressed.get_mut(index) else {
            continue;
        };
        let row = &rows[row];
        fields.insert("nick".into(), json!(row.nick));
        fields.insert("identity".into(), json!(row.identity));
        fields.insert("server".into(), json!(row.server));
        fields.insert("realname".into(), json!(row.realname));
        fields.insert("channel".into(), json!(row.channel));
        fields.insert("modes".into(), json!(row.modes));
        fields.insert("hops".into(), json!(row.hops));
        let mut at = Map::new();
        for (column, name) in WHO_COLUMNS.iter().enumerate() {
            let place = places.get(column).copied().unwrap_or([0, 0]);
            at.insert((*name).to_string(), json!([place[0], place[1]]));
        }
        fields.insert("at".into(), Value::Object(at));
    }
    map.insert("users".into(), Value::Array(dressed));
}

// ---------------------------------------------------------------- the 311/318

/// What a `whois_bundle` says, resolved once.
///
/// The field names are grappa's and stay grappa's on the wire; this is the reading
/// of them, so a card and a ban mask agree about who the nick is.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WhoisFacts {
    /// The host a ban mask should name: `actually_host` when the network exposes
    /// it, the visible one otherwise. `None` means «ask again later» — a ban built
    /// on a guess bans the wrong person.
    pub host: Option<String>,
    /// `nick!user@host` when both halves are there, `nick` alone when they are not.
    pub identity: String,
    pub realname: Option<String>,
    pub server: Option<String>,
    pub idle: Option<i64>,
    pub away: Option<String>,
    pub channels: Vec<String>,
    pub is_operator: bool,
    pub is_registered: bool,
    pub using_ssl: bool,
    /// Does this bundle carry any answer at all?
    ///
    /// bahamut answers 401 and then 318 unconditionally, so a `WHOIS` for a nick
    /// nobody holds still produces a bundle with every field null. An empty card
    /// would look like a client bug rather than an absent person.
    pub has_fields: bool,
}

impl WhoisFacts {
    fn to_json(&self) -> Value {
        json!({
            "host": self.host,
            "identity": self.identity,
            "realname": self.realname,
            "server": self.server,
            "idle": self.idle,
            "away": self.away,
            "channels": self.channels,
            "isOperator": self.is_operator,
            "isRegistered": self.is_registered,
            "usingSsl": self.using_ssl,
            "hasFields": self.has_fields,
        })
    }
}

/// One `/WHOIS` answer, read: `target` is the nick asked about, `bundle` the
/// `whois_bundle` payload as the server wrote it.
pub fn whois_facts(target: &str, bundle: &Value) -> WhoisFacts {
    let field = |key: &str| bundle.get(key);
    let flagged = |key: &str| field(key) == Some(&Value::Bool(true));
    let channels: Vec<String> = match field("channels") {
        Some(Value::Array(items)) => items
            .iter()
            .filter_map(Value::as_str)
            .map(str::trim)
            .filter(|name| !name.is_empty())
            .map(str::to_string)
            .collect(),
        _ => Vec::new(),
    };
    let host = text(field("actually_host")).or_else(|| text(field("host")));
    let user = text(field("user"));
    let identity = match (&user, &host) {
        (Some(user), Some(host)) => format!("{target}!{user}@{host}"),
        _ => target.to_string(),
    };
    let is_operator = flagged("is_operator");
    let is_registered = flagged("is_registered");
    let using_ssl = flagged("using_ssl");
    let has_fields = user.is_some()
        || text(field("host")).is_some()
        || text(field("realname")).is_some()
        || text(field("server")).is_some()
        || text(field("account")).is_some()
        || text(field("away_message")).is_some()
        || is_operator
        || is_registered
        || using_ssl
        // An empty list is still an answer: «this nick is in no channel» is a fact
        // the 319 gave, and it is not the same as a 319 that never came.
        || matches!(field("channels"), Some(Value::Array(_)));
    WhoisFacts {
        host,
        identity,
        realname: text(field("realname")),
        server: text(field("server")),
        idle: field("idle_seconds").and_then(Value::as_i64),
        away: text(field("away_message")),
        channels,
        is_operator,
        is_registered,
        using_ssl,
        has_fields,
    }
}

/// A `whois` frame, dressed: the bundle carries its facts beside the wire's own
/// fields, which are never re-spelled — `host` stays the vhost the server sent.
fn dress_whois(map: &mut Map<String, Value>) {
    let Some(Value::String(target)) = map.get("target").cloned() else {
        return;
    };
    let Some(Value::Object(bundle)) = map.get("bundle").cloned() else {
        return;
    };
    let facts = whois_facts(&target, &Value::Object(bundle.clone()));
    let mut dressed = bundle;
    dressed.insert("facts".into(), facts.to_json());
    map.insert("bundle".into(), Value::Object(dressed));
}

// -------------------------------------------------------------------- the 367

/// The row a `banlist` card carries: the mask, and who set it when.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BanRow {
    /// The mask, as the server wrote it. An empty mask is not a row.
    pub mask: String,
    /// Who set it, when the server said.
    pub setter: Option<String>,
    /// The `set_ts`, as a string: the wire's own spelling, not a parsed instant.
    pub at: Option<String>,
}

impl BanRow {
    fn to_json(&self) -> Value {
        json!({ "mask": self.mask, "setter": self.setter, "at": self.at })
    }
}

/// The row of one `banlist` entry, or `None`.
///
/// An entry without a mask has nothing to remove: it is not a row. The setter and
/// the timestamp stay `None` when the server did not send them, which is not the
/// same as an empty string.
pub fn ban_row(entry: &Value) -> Option<BanRow> {
    Some(BanRow {
        mask: text(entry.get("mask"))?,
        setter: text(entry.get("setter")),
        at: text(entry.get("set_ts")),
    })
}

/// A `banlist` frame, dressed: each entry carries its row.
fn dress_banlist(map: &mut Map<String, Value>) {
    let Some(Value::Array(entries)) = map.get("entries").cloned() else {
        return;
    };
    let dressed: Vec<Value> = entries
        .into_iter()
        .map(|entry| {
            let row = ban_row(&entry).map(|row| row.to_json()).unwrap_or(Value::Null);
            match entry {
                Value::Object(mut fields) => {
                    fields.insert("ban".into(), row);
                    Value::Object(fields)
                }
                // An entry that is not an object cannot hold its row; the frame
                // keeps it anyway, because it is not this walk's to drop.
                other => other,
            }
        })
        .collect();
    map.insert("entries".into(), Value::Array(dressed));
}

/// The letters a list can be **asked** for on this network.
///
/// Two facts, and both are needed: the network publishes its type-A letters in
/// `CHANMODES` (`chanmodes.a` — `b`, and on a server that has them `e`, `I`, `q`),
/// and `list_modes_queryable` is the subset the server will answer a list query
/// for. A letter in the first set and not in the second is one where `/banlist x`
/// earns `unsupported_list_mode`, so it is not offered.
///
/// No table (`/isupport` never landed) means no switcher: `[]` is «I know nothing
/// about this network», and a guessed set of buttons would be a guess with a verb
/// behind it.
///
/// Which line a chosen letter sends is a click's payload and stays in
/// `ui/src/banlist.ts` (`removalOf`): `b` is the one list mode grappa has a verb
/// for — `unban`, per `grappa_channel.ex`'s `"unban"` clause — and every other
/// letter is the `MODE -<letter>` a human would type.
pub fn letters_of(table: &Value) -> Vec<String> {
    let queryable: Vec<&str> = table
        .get("listModesQueryable")
        .and_then(Value::as_array)
        .map(|letters| letters.iter().filter_map(Value::as_str).collect())
        .unwrap_or_default();
    let type_a = table
        .get("chanmodes")
        .and_then(|chanmodes| chanmodes.get("a"))
        .and_then(Value::as_array);
    let Some(type_a) = type_a else {
        return Vec::new();
    };
    type_a
        .iter()
        .filter_map(Value::as_str)
        .filter(|letter| is_letter(letter) && queryable.contains(letter))
        .map(str::to_string)
        .collect()
}

/// One letter of a list mode: a single ASCII letter, the only thing `-<letter>`
/// can spell.
fn is_letter(letter: &str) -> bool {
    let mut chars = letter.chars();
    match (chars.next(), chars.next()) {
        (Some(letter), None) => letter.is_ascii_alphabetic(),
        _ => false,
    }
}

/// Whether an object is a 005 table: the two keys a list query is read from.
fn is_table(map: &Map<String, Value>) -> bool {
    map.get("chanmodes").is_some_and(Value::is_object)
        && map.get("listModesQueryable").is_some_and(Value::is_array)
}

// ------------------------------------------------------- the operator's block

/// The operator's block, in the shape the `server_facts` push already uses.
///
/// One reader for both carriers ([`tazzina_core::digest::facts_of`]): a REST read
/// and a `server_settings_changed` push say the same thing about the same server,
/// and a shell that narrowed them twice would eventually disagree with itself.
pub fn with_server_facts(value: Value) -> Value {
    let facts = serde_json::to_value(digest::facts_of(&value)).unwrap_or(Value::Null);
    match value {
        Value::Object(mut map) => {
            map.insert("facts".into(), facts);
            Value::Object(map)
        }
        // Not a block at all: there is nowhere to write the reading, and a value
        // this walk did not understand is not its to replace.
        other => other,
    }
}

// ----------------------------------------------------------------------- seam

/// Every numbered answer a shell hands to a screen, dressed once.
///
/// Chain it in [`crate::dress`]: `numerics::with_numerics(roster::with_roster(
/// with_mirc(value)))` — `mirc` first, because the roster ranks with what that
/// walk resolved. The walk is by tag, never by position: a `who` frame is an
/// object whose `kind` is `who` and whose `users` is a list, and nothing else in
/// the wire is that pair.
pub fn with_numerics(value: Value) -> Value {
    match value {
        Value::Object(mut map) => {
            match map.get("kind").and_then(Value::as_str) {
                Some("who") => dress_who(&mut map),
                Some("whois") => dress_whois(&mut map),
                Some("banlist") => dress_banlist(&mut map),
                _ => {}
            }
            if is_table(&map) {
                let letters = letters_of(&Value::Object(map.clone()));
                map.insert("listLetters".into(), json!(letters));
            }
            let walked: Map<String, Value> = map
                .into_iter()
                .map(|(key, value)| (key, with_numerics(value)))
                .collect();
            Value::Object(walked)
        }
        Value::Array(items) => Value::Array(items.into_iter().map(with_numerics).collect()),
        other => other,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The 352 of a plain channel, verbatim: one user, every field a string.
    fn user(over: Value) -> Value {
        let mut base = json!({
            "nick": "ann",
            "user": "~ann",
            "host": "host.example",
            "server": "ergo.test",
            "modes": "H",
            "hops": 0,
            "realname": "Ann",
            "channel": "#tazzina",
        });
        if let (Value::Object(base), Value::Object(over)) = (&mut base, over) {
            for (key, value) in over {
                base.insert(key, value);
            }
        }
        base
    }

    fn read_rows(users: Vec<Value>) -> Vec<WhoRow> {
        who_rows(&users)
    }

    // ------------------------------------------------------------- the 352/354

    /// A row keeps the five columns the 352 carries, and the identity is joined
    /// once — not per render, and not per column.
    #[test]
    fn the_five_columns_and_the_identity_joined_once() {
        let rows = read_rows(vec![user(json!({}))]);
        assert_eq!(rows.len(), 1);
        let row = &rows[0];
        assert_eq!(row.nick, "ann");
        assert_eq!(row.identity, "~ann@host.example");
        assert_eq!(row.server, "ergo.test");
        assert_eq!(row.realname, "Ann");
        assert_eq!(row.channel, "#tazzina");
        assert_eq!(row.modes, "H");
        assert_eq!(row.hops, Some(0));
    }

    /// A field the server did not send is empty here, never invented: the identity
    /// keeps the half it has, and a hop count that was not a number is not one.
    #[test]
    fn a_field_the_server_did_not_send_stays_empty() {
        let rows = read_rows(vec![user(json!({ "realname": null, "hops": "x", "host": null }))]);
        let row = &rows[0];
        assert_eq!(row.realname, "");
        assert_eq!(row.hops, None);
        assert_eq!(row.identity, "~ann");
        // And a row with neither half has no identity at all.
        let bare = read_rows(vec![user(json!({ "user": "", "host": "" }))]);
        assert_eq!(bare[0].identity, "");
    }

    /// A user the server named no nick for has nothing to be a row about.
    #[test]
    fn a_user_with_no_nick_is_not_a_row() {
        assert_eq!(read_rows(vec![user(json!({ "nick": "  " })), user(json!({}))]).len(), 1);
    }

    /// A column sorts in the direction asked for, without regard to case: `ann`,
    /// `Bob`, `Zoe` is one alphabet, not two.
    #[test]
    fn a_column_sorts_either_way_without_regard_to_case() {
        let rows = read_rows(vec![
            user(json!({ "nick": "Zoe", "server": "b.example", "realname": "zoe" })),
            user(json!({ "nick": "ann", "server": "a.example", "realname": "" })),
            user(json!({ "nick": "Bob", "server": "c.example", "realname": "bob" })),
        ]);
        let nicks = |column: usize, descending: bool| {
            who_order(&rows, column, descending)
                .into_iter()
                .map(|row| rows[row].nick.clone())
                .collect::<Vec<_>>()
        };
        assert_eq!(nicks(0, false), ["ann", "Bob", "Zoe"]);
        let servers = who_order(&rows, 2, true)
            .into_iter()
            .map(|row| rows[row].server.clone())
            .collect::<Vec<_>>();
        assert_eq!(servers, ["c.example", "b.example", "a.example"]);
    }

    /// An empty cell is not «before a»: it is a cell nobody filled, and it goes
    /// last however the column is read — a table that scattered those between the
    /// names would be unreadable in both directions.
    #[test]
    fn an_empty_cell_goes_last_whichever_way_the_column_is_read() {
        let rows = read_rows(vec![
            user(json!({ "nick": "Zoe", "realname": "zoe" })),
            user(json!({ "nick": "ann", "realname": "" })),
            user(json!({ "nick": "Bob", "realname": "bob" })),
        ]);
        for descending in [false, true] {
            let order = who_order(&rows, 3, descending);
            assert_eq!(rows[order[order.len() - 1]].nick, "ann");
        }
    }

    /// Ties break on the nick, so two rows never swap between renders.
    #[test]
    fn a_tie_breaks_on_the_nick() {
        let rows = read_rows(vec![
            user(json!({ "nick": "zoe", "server": "ergo.test" })),
            user(json!({ "nick": "Bob", "server": "ergo.test" })),
        ]);
        let order: Vec<String> = who_order(&rows, 2, false)
            .into_iter()
            .map(|row| rows[row].nick.clone())
            .collect();
        assert_eq!(order, ["Bob", "zoe"]);
    }

    /// An order is positions, so it cannot touch the rows it was given: two
    /// renders of the same frame draw the same table.
    #[test]
    fn an_order_never_touches_the_rows_it_was_given() {
        let rows = read_rows(vec![user(json!({ "nick": "Zoe" })), user(json!({ "nick": "ann" }))]);
        let before = rows.clone();
        let _ = who_order(&rows, 0, true);
        assert_eq!(rows, before);
    }

    /// The seam's other half: the frame arrives with each row placed in all ten
    /// orders, and the raw entry is kept — the prose line of a `/who` reads
    /// `user` and `host`, which are the wire's spelling and stay it.
    #[test]
    fn a_who_frame_arrives_with_its_rows_placed() {
        let payload = json!({
            "kind": "who",
            "target": "#tazzina",
            "users": [
                user(json!({ "nick": "Zoe", "server": "b.example", "realname": "zoe" })),
                user(json!({ "nick": "ann", "server": "a.example", "realname": "" })),
            ]
        });
        let dressed = with_numerics(payload.clone());
        let users = dressed["users"].as_array().expect("users is a list");
        let zoe = &users[0];
        assert_eq!(zoe["identity"], json!("~ann@host.example"));
        assert_eq!(zoe["user"], json!("~ann"), "the wire's spelling is untouched");
        // Nick ascending: `ann` first. Nick descending: `Zoe` first. The empty
        // realname is last both ways.
        assert_eq!(zoe["at"]["nick"], json!([1, 0]));
        assert_eq!(zoe["at"]["realname"], json!([0, 0]));
        let ann = &users[1];
        assert_eq!(ann["at"]["nick"], json!([0, 1]));
        assert_eq!(ann["at"]["realname"], json!([1, 1]));

        // An element the server named no nick for is left as it came: the thread
        // still draws it, and it is not this walk's to lose.
        let mut with_ghost = payload.clone();
        with_ghost["users"]
            .as_array_mut()
            .unwrap()
            .push(json!({ "server": "ergo.test" }));
        let dressed = with_numerics(with_ghost);
        assert!(dressed["users"][2].get("at").is_none());

        // A ghost **before** the people is where the position and the row stopped
        // agreeing: `ann` took `Zoe`'s places and `Zoe` was left with none, so she
        // vanished from the table and `ann` sorted as somebody else.
        let mut leading = payload.clone();
        let users = leading["users"].as_array_mut().unwrap();
        users.insert(0, json!({ "server": "ergo.test" }));
        let dressed = with_numerics(leading);
        let users = dressed["users"].as_array().expect("users is a list");
        assert!(users[0].get("at").is_none(), "the ghost takes no place");
        assert_eq!(users[1]["at"]["nick"], json!([1, 0]), "Zoe keeps her own places");
        assert_eq!(users[2]["at"]["nick"], json!([0, 1]), "and ann hers");
    }

    // ------------------------------------------------------------- the 311/318

    /// The bundle the tests below read: one person, a vhost, two channels.
    fn bundle() -> Value {
        json!({
            "user": "~alice",
            "host": "vhost.example",
            "actually_host": "real.example",
            "realname": "Alice",
            "server": "irc.example.org",
            "channels": ["#a", "#b"],
            "is_operator": false
        })
    }

    /// A ban names the machine, so the real host wins when the network exposes it.
    #[test]
    fn the_real_host_wins_over_the_vhost() {
        assert_eq!(whois_facts("alice", &bundle()).host, Some("real.example".into()));
        assert_eq!(
            whois_facts("alice", &json!({ "host": "vhost.example" })).host,
            Some("vhost.example".into())
        );
        assert_eq!(whois_facts("alice", &json!({})).host, None);
    }

    /// `nick!user@host` needs both halves; a nick alone is an identity too.
    #[test]
    fn the_identity_is_built_only_when_both_halves_are_there() {
        assert_eq!(whois_facts("alice", &bundle()).identity, "alice!~alice@real.example");
        assert_eq!(whois_facts("alice", &json!({ "user": "~alice" })).identity, "alice");
    }

    /// bahamut answers 401 and then 318 for a nick nobody holds: every field null.
    /// That is an absent person, not an empty card.
    #[test]
    fn an_empty_bundle_is_told_from_a_real_answer() {
        assert!(!whois_facts("ghost", &json!({ "user": null, "host": null, "is_operator": false })).has_fields);
        assert!(whois_facts("alice", &json!({ "host": "h" })).has_fields);
        assert!(whois_facts("alice", &json!({ "is_operator": true })).has_fields);
        // An empty channel list is still a 319 that came.
        assert!(whois_facts("alice", &json!({ "channels": [] })).has_fields);
    }

    /// The facts the one-line summary is made of — the sentence itself is copy and
    /// stays in `ui/src/locales`, assembled from these.
    #[test]
    fn the_facts_behind_the_one_line_summary() {
        let facts = whois_facts("alice", &bundle());
        assert_eq!(facts.identity, "alice!~alice@real.example");
        assert_eq!(facts.realname, Some("Alice".into()));
        assert_eq!(facts.server, Some("irc.example.org".into()));
        assert_eq!(facts.channels, ["#a", "#b"]);
        assert!(facts.has_fields);
        // And a nick nobody holds names itself and nothing else.
        let ghost = whois_facts("ghost", &json!({}));
        assert!(!ghost.has_fields);
        assert_eq!(ghost.identity, "ghost");
        assert!(ghost.channels.is_empty());
    }

    /// The seam's other half: the answer arrives with its facts beside the wire's
    /// fields, and none of those fields is re-spelled.
    #[test]
    fn a_whois_frame_arrives_with_its_facts() {
        let payload = json!({ "kind": "whois", "target": "alice", "bundle": bundle() });
        let bundle = with_numerics(payload)["bundle"].clone();
        assert_eq!(bundle["host"], json!("vhost.example"), "the vhost keeps its name");
        assert_eq!(bundle["facts"]["host"], json!("real.example"));
        assert_eq!(bundle["facts"]["identity"], json!("alice!~alice@real.example"));
        assert_eq!(bundle["facts"]["channels"], json!(["#a", "#b"]));
        assert_eq!(bundle["facts"]["hasFields"], json!(true));
        assert_eq!(bundle["facts"]["isOperator"], json!(false));
    }

    // ----------------------------------------------------------------- the 367

    /// A card's entry carries the mask, who set it and when — in the wire's own
    /// spelling, not as a parsed instant.
    #[test]
    fn a_ban_row_reads_the_mask_the_setter_and_the_timestamp() {
        let row = ban_row(&json!({
            "mask": "*!*@evil.example",
            "setter": "tazzina",
            "set_ts": "1795864159",
        }));
        assert_eq!(
            row,
            Some(BanRow {
                mask: "*!*@evil.example".into(),
                setter: Some("tazzina".into()),
                at: Some("1795864159".into()),
            })
        );
    }

    /// A card with no mask has nothing to remove: «elenco vuoto» is a sentence, not
    /// a mask, and the empty card carries no entry at all.
    #[test]
    fn an_entry_with_no_mask_is_not_a_row() {
        assert_eq!(ban_row(&json!({})), None);
        assert_eq!(ban_row(&json!({ "mask": "   " })), None);
        // The empty-list card carries no entry at all, so there is nothing to read
        // and nothing to draw a button on.
        assert_eq!(ban_row(&Value::Null), None);
    }

    /// A setter the server did not send is absent, not an empty string: «nobody
    /// said» and «the setter's name is nothing» are two facts.
    #[test]
    fn a_setter_the_server_did_not_send_stays_none() {
        let row = ban_row(&json!({ "mask": "*!*@x" })).expect("a mask is a row");
        assert_eq!(row.setter, None);
        assert_eq!(row.at, None);
    }

    /// A mask with a stray space is a different mask, so it is trimmed once here.
    #[test]
    fn a_mask_is_trimmed() {
        assert_eq!(ban_row(&json!({ "mask": "  *!*@x  " })).unwrap().mask, "*!*@x");
    }

    /// The switcher offers the type-A letters the server says it will answer a list
    /// query for — the intersection, not the published set.
    #[test]
    fn the_letters_are_the_type_a_ones_the_server_will_answer() {
        let table = json!({
            "chanmodes": { "a": ["b", "e", "I"], "b": ["k"], "c": ["l"], "d": ["i", "m"] },
            "listModesQueryable": ["b", "e", "I"],
        });
        assert_eq!(letters_of(&table), ["b", "e", "I"]);
    }

    /// `q` is a list the network has and does not answer `/banlist q` for: a button
    /// there would earn `unsupported_list_mode`, so it is not drawn.
    #[test]
    fn a_published_letter_that_cannot_be_queried_is_not_offered() {
        let table = json!({
            "chanmodes": { "a": ["b", "q", "be"], "b": [], "c": [], "d": [] },
            "listModesQueryable": ["b", "e", "I"],
        });
        assert_eq!(letters_of(&table), ["b"]);
    }

    /// No table, no switcher: `[]` is «I know nothing about this network», and a
    /// guessed set of buttons is a guess with a verb behind it.
    #[test]
    fn no_table_is_no_switcher() {
        assert_eq!(letters_of(&json!({})), Vec::<String>::new());
        assert_eq!(letters_of(&Value::Null), Vec::<String>::new());
    }

    /// The seam writes both halves of the banlist reading: the rows on the frame,
    /// and the letters on the window's 005 — the frame names no network, so the
    /// letters can only come from the table beside it.
    #[test]
    fn a_banlist_frame_and_its_window_arrive_read() {
        let payload = json!({
            "kind": "banlist",
            "channel": "#prova",
            "mode": "b",
            "entries": [
                { "mask": "*!*@evil.example", "setter": "tazzina", "set_ts": "1795864159" },
                { "setter": "tazzina" },
            ],
        });
        let dressed = with_numerics(payload);
        assert_eq!(dressed["entries"][0]["ban"]["mask"], json!("*!*@evil.example"));
        assert_eq!(dressed["entries"][0]["ban"]["at"], json!("1795864159"));
        assert_eq!(dressed["entries"][1]["ban"], Value::Null);

        let window = json!({
            "id": "azzurra/#prova",
            "isupport": {
                "chanmodes": { "a": ["b", "e"], "b": ["k"], "c": ["l"], "d": ["i"] },
                "listModesQueryable": ["b"],
            }
        });
        let window = with_numerics(window);
        assert_eq!(window["isupport"]["listLetters"], json!(["b"]));
    }

    // --------------------------------------------------- the operator's block

    /// The block the local grappa answers, verbatim from `GET
    /// /api/server-settings`: every cap is a number or absent, never a zero.
    #[test]
    fn the_operator_block_the_local_grappa_answers() {
        let block = json!({
            "http_host_aliases": ["localhost:4000"],
            "upload": {
                "global_cap_bytes": 10737418240u64,
                "active_host": "embedded",
                "image_per_file_cap_bytes": 10485760u64,
                "video_per_file_cap_bytes": 52428800u64,
                "document_per_file_cap_bytes": 10485760u64,
                "audio_per_file_cap_bytes": 26214400u64,
                "per_user_cap_bytes": 1073741824u64,
                "video_max_duration_seconds": 120,
            },
            "auto_away": { "default_debounce_seconds": 600 },
        });
        let dressed = with_server_facts(block);
        let facts = &dressed["facts"];
        assert_eq!(facts["autoAwayDefault"], json!(600));
        assert_eq!(facts["hosts"], json!(["localhost:4000"]));
        assert_eq!(facts["upload"]["image"], json!(10485760));
        assert_eq!(facts["upload"]["videoSeconds"], json!(120));
        assert_eq!(facts["upload"]["global"], json!(10737418240u64));
        // The wire's own spelling of the block is untouched: a reader that still
        // wants `http_host_aliases` finds it where it was.
        assert_eq!(dressed["http_host_aliases"], json!(["localhost:4000"]));
    }

    /// An absent cap is absent, and an empty block is an empty answer — never a
    /// zero, and never «the operator declared nothing».
    #[test]
    fn an_absent_cap_stays_absent() {
        let facts = with_server_facts(json!({
            "upload": { "image_per_file_cap_bytes": 0 },
            "auto_away": {},
        }))["facts"]
            .clone();
        assert_eq!(facts["upload"]["image"], json!(0));
        assert_eq!(facts["upload"]["video"], Value::Null);
        assert_eq!(facts["autoAwayDefault"], Value::Null);
    }

    /// Anything that is not a block answers an empty one: the pane draws «the
    /// server did not say», which is a legitimate state.
    #[test]
    fn anything_that_is_not_a_block_answers_empty() {
        let empty = json!({ "autoAwayDefault": null, "upload": null, "hosts": [] });
        assert_eq!(with_server_facts(json!({}))["facts"], empty);
        // And a value that is not a block at all is handed back untouched: there is
        // nowhere to write the reading, and this walk does not replace what it did
        // not understand.
        assert_eq!(with_server_facts(Value::Null), Value::Null);
        assert_eq!(with_server_facts(json!(12)), json!(12));
    }

    // ------------------------------------------------------------------- seam

    /// A frame that is not one of these answers is walked and handed back whole:
    /// the seam adds, it never rewrites.
    #[test]
    fn a_frame_that_says_nothing_new_is_left_alone() {
        let payload = json!({ "windows": [{ "id": "azzurra/#tazzina", "name": "#tazzina" }] });
        assert_eq!(with_numerics(payload.clone()), payload);
        assert_eq!(with_numerics(Value::Null), Value::Null);
        assert_eq!(with_numerics(json!(["x"])), json!(["x"]));
    }
}
