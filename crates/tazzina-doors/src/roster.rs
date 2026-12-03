//! The roster: who is in a window, in the order a reader wants them, and what a
//! rank may do to a nick.
//!
//! Three things a member list derived in the webview on every render, all of them
//! the session's to know:
//!
//! - the **order** — the rank ladder (`~ & @ % +`, everybody else below), then the
//!   nick without regard to case, so every device draws the same column;
//! - the **headings** — the three a channel actually has (staff, voice, everyone
//!   else) as spans of that one order, plus the `NAMES` reading, which is one
//!   heading per rung of the **network's** ladder;
//! - the **menu** — the twelve rows a nick can be clicked for, and which of them a
//!   rank may use.
//!
//! The seam is [`with_roster`], chained beside [`crate::with_mirc`]: it walks the
//! windows of a boot payload or of an `applied` value and adds what the screen
//! would otherwise recompute. `ui/src/members.ts` keeps the copy and the click
//! payloads, `ui/src/names.ts` keeps the filter the reader types, `ui/src/umodes.ts`
//! keeps the diff of the switches they moved.
//!
//! ## Why the menu travels as a gate and not as a decision
//!
//! A row's `enabled` is `f(the viewer's rank, the target's rank)` — and the
//! viewer's rank is not in the JSON the shells hand to this crate: `Applied` names
//! its own nick only on a rename (`own_nick`), never on an ordinary frame. A
//! function that resolved the menu would therefore be blind on nine frames out of
//! ten, and asking it again per keystroke would be a new door.
//!
//! So the **policy** travels and the arithmetic stays where the viewer's mode
//! already is (a lookup in `window.members`, which the webview holds anyway): every
//! row carries the most junior rung that may use it, and a row is usable when
//!
//! ```text
//! viewer.rank <= min(target.rank, row.atMost)     // atMost absent: usable by all
//! ```
//!
//! which is exactly [`allowed`] — the same expression [`menu`] is tested against,
//! so the two cannot drift. `channel` and `host` never reach this crate: they are
//! the click's own facts (`ui/src/members.ts`).

use serde_json::{json, Map, Value};

use tazzina_core::isupport;

/// The rank of a nick with no prefix: below every rung.
pub const PLAIN: u32 = 5;

/// A prefix this client has never seen.
///
/// It ranks with voice (`+`) — above a plain member, below nobody else — and lands
/// in the *member* heading: pretending it is authority would be a lie, and hiding
/// it would lose a member. Only `~ & @` are staff and only `% +` are voice, so an
/// unknown sigil is nobody's rung spelled differently.
pub const UNKNOWN: u32 = 4;

/// The rung of an oper, and of a half-op: the two ceilings the menu knows.
const STAFF: u32 = 2;
const HALFOP: u32 = 3;

/// Which of the three headings a nick belongs to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Bucket {
    Staff,
    Voice,
    Member,
}

impl Bucket {
    /// The bucket a prefix belongs to, by the sigil itself and not by its position:
    /// a network that advertises a narrower ladder still has operators.
    pub fn of(mode: &str) -> Bucket {
        match mode {
            "~" | "&" | "@" => Bucket::Staff,
            "%" | "+" => Bucket::Voice,
            _ => Bucket::Member,
        }
    }

    /// The heading's own name, as the locale catalogue keys it (`rail.group.<key>`).
    pub fn key(self) -> &'static str {
        match self {
            Bucket::Staff => "staff",
            Bucket::Voice => "voice",
            Bucket::Member => "member",
        }
    }

    /// The order the three headings are drawn in, and the first half of the sort.
    pub fn index(self) -> u32 {
        match self {
            Bucket::Staff => 0,
            Bucket::Voice => 1,
            Bucket::Member => 2,
        }
    }
}

/// The rung a prefix sits on, lowest first: `~` 0, `&` 1, `@` 2, `%` 3, `+` 4,
/// an unknown sigil 4 (see [`UNKNOWN`]), no prefix [`PLAIN`].
///
/// The ladder is the wide one this client always knew ([`isupport::DEFAULT_RANKS`])
/// and not the window's `ranks`: the three headings are a shape of the screen, and
/// a network that has not spoken yet must not reorder a column mid-render. `ranks`
/// is what [`names_groups`] reads, because `NAMES` is the network's own answer.
pub fn rank_of(mode: &str) -> u32 {
    if mode.is_empty() {
        return PLAIN;
    }
    match isupport::DEFAULT_RANKS.iter().position(|sigil| *sigil == mode) {
        Some(rung) => rung as u32,
        None => UNKNOWN,
    }
}

/// The heading a prefix belongs to.
pub fn bucket_of(mode: &str) -> Bucket {
    Bucket::of(mode)
}

/// One row of the roster, as the wire has it and the ladder places it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Ranked {
    pub nick: String,
    pub mode: String,
    pub rank: u32,
}

impl Ranked {
    pub fn new(nick: &str, mode: &str) -> Ranked {
        Ranked { nick: nick.to_string(), mode: mode.to_string(), rank: rank_of(mode) }
    }
}

/// The order of the column: heading, then rung, then the nick without regard to
/// case.
///
/// Sorting by the heading first is what makes the three groups **spans** of this
/// one order — a member whose prefix nobody knows ranks with voice but belongs to
/// the member heading, and a bare rank sort would fold them into the middle of a
/// heading they are not in.
///
/// `sort_by` is stable and the input is taken by reference: two members with the
/// same nick keep the order the wire gave them, and the caller's list is never
/// touched.
pub fn sort_members(members: &[Ranked]) -> Vec<Ranked> {
    let mut sorted: Vec<Ranked> = members.to_vec();
    sorted.sort_by(|left, right| {
        bucket_of(&left.mode)
            .index()
            .cmp(&bucket_of(&right.mode).index())
            .then(left.rank.cmp(&right.rank))
            .then_with(|| left.nick.to_ascii_lowercase().cmp(&right.nick.to_ascii_lowercase()))
    });
    sorted
}

/// One heading of the rail, as a half-open span of the sorted roster.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Group {
    pub bucket: &'static str,
    pub from: usize,
    pub to: usize,
}

/// The headings of an already-sorted roster: only the ones with somebody in them.
pub fn groups(sorted: &[Ranked]) -> Vec<Group> {
    let mut out: Vec<Group> = Vec::new();
    for (index, member) in sorted.iter().enumerate() {
        let bucket = bucket_of(&member.mode).key();
        match out.last_mut() {
            Some(last) if last.bucket == bucket => last.to = index + 1,
            _ => out.push(Group { bucket, from: index, to: index + 1 }),
        }
    }
    out
}

/// One heading of the `NAMES` reading: a rung of the network's ladder, or `""` for
/// everybody else.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NamesGroup {
    pub rank: String,
    pub nicks: Vec<String>,
}

/// The roster read as `NAMES` reads it: the network's rungs in the network's order,
/// everybody else last, each group case-insensitively alphabetical and never
/// repeating a nick.
///
/// A prefix that is not on the ladder is *everybody else* here, not a rung of its
/// own: `NAMES` answers the ladder the server advertised, and a heading it never
/// named would be this client's invention.
pub fn names_groups(members: &[Ranked], ladder: &[String]) -> Vec<NamesGroup> {
    let mut order: Vec<String> = Vec::new();
    for rung in ladder {
        if rung.is_empty() || order.contains(rung) {
            continue;
        }
        order.push(rung.clone());
    }
    // The tail is always there: it is where the plain members go, and an empty
    // ladder is a network that has said nothing yet, not a roster with no names.
    order.push(String::new());

    let mut out: Vec<NamesGroup> = Vec::new();
    for rank in order {
        let mut nicks: Vec<String> = Vec::new();
        for member in members {
            if member.nick.is_empty() {
                continue;
            }
            let on_ladder = ladder.contains(&member.mode);
            let key = if on_ladder { member.mode.clone() } else { String::new() };
            if key != rank || nicks.contains(&member.nick) {
                continue;
            }
            nicks.push(member.nick.clone());
        }
        if nicks.is_empty() {
            continue;
        }
        nicks.sort_by_key(|nick| nick.to_ascii_lowercase());
        out.push(NamesGroup { rank, nicks });
    }
    out
}

/// A letter without the `+`/`-` a wire string may carry.
pub fn strip_sign(letter: &str) -> String {
    let trimmed = letter.trim();
    trimmed
        .strip_prefix('+')
        .or_else(|| trimmed.strip_prefix('-'))
        .unwrap_or(trimmed)
        .trim()
        .to_string()
}

/// One switch of the user-modes dialog.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UmodeRow {
    pub letter: String,
    pub on: bool,
}

/// The switches to draw: the letters the network says it would accept, in its own
/// order, each with the state it is in now.
///
/// A letter that is **set** but not in the supported list is kept and drawn on: the
/// list is what the network says it would accept, and a mode we are in is a fact
/// even when the 005 table does not name it. Dropping it would offer to turn off
/// something the dialog never showed.
pub fn umode_rows(supported: Option<&[String]>, current: Option<&[String]>) -> Vec<UmodeRow> {
    let mut on: Vec<String> = Vec::new();
    for letter in current.unwrap_or(&[]) {
        let clean = strip_sign(letter);
        if clean.is_empty() || on.contains(&clean) {
            continue;
        }
        on.push(clean);
    }

    let mut letters: Vec<String> = Vec::new();
    for letter in supported.unwrap_or(&[]) {
        let clean = strip_sign(letter);
        if clean.is_empty() || letters.contains(&clean) {
            continue;
        }
        letters.push(clean);
    }
    for letter in &on {
        if !letters.contains(letter) {
            letters.push(letter.clone());
        }
    }

    letters
        .into_iter()
        .map(|letter| UmodeRow { on: on.contains(&letter), letter })
        .collect()
}

/// One row of the menu on a nick.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Row {
    /// The relay's event name (`crates/tazzina-serve/src/main.rs`, `verb_from`).
    pub event: &'static str,
    /// The most junior rung that may use this row, and never above the target's own
    /// rung. `None` is «everybody»: a query and a whois are about a person, not
    /// about the channel.
    pub at_most: Option<u32>,
    /// Drawn in the destructive ink.
    pub danger: bool,
}

const fn gate(event: &'static str, at_most: Option<u32>, danger: bool) -> Row {
    Row { event, at_most, danger }
}

/// The menu, in the order it is drawn.
///
/// The list is fixed and both directions are always on it: the rows a rank may not
/// use are greyed out, never hidden, so the menu teaches what a rung can do instead
/// of changing shape under the pointer. Which rows can be used is the client's
/// reading of a policy the server can always refuse — every action ends as a verb
/// whose result arrives as a `:mode` row, and that row is the truth.
///
/// The two host rows carry no host argument here on purpose: a host is asked for at
/// click time (`resolve_userhost`), so no rank greys them over a fact the client can
/// fetch.
pub fn menu() -> &'static [Row] {
    const MENU: [Row; 12] = [
        gate("op", Some(STAFF), false),
        gate("deop", Some(STAFF), false),
        gate("halfop", Some(STAFF), false),
        gate("dehalfop", Some(STAFF), false),
        gate("voice", Some(HALFOP), false),
        gate("devoice", Some(HALFOP), false),
        gate("kick", Some(HALFOP), true),
        gate("ban", Some(HALFOP), true),
        gate("banhost", Some(HALFOP), true),
        gate("kickban", Some(HALFOP), true),
        gate("query", None, false),
        gate("whois", None, false),
    ];
    &MENU
}

/// May a nick on `my_rank` use `row` against a nick on `target_rank`?
///
/// Nobody reaches above their own rung, and a row that needs staff or half-op is
/// closed below its ceiling — the two rules in one comparison. The expression is
/// the one the webview holds (`ui/src/members.ts`), which is why it is stated here
/// and pinned by tests rather than spelled twice.
pub fn allowed(my_rank: u32, target_rank: u32, row: &Row) -> bool {
    match row.at_most {
        Some(ceiling) => my_rank <= target_rank.min(ceiling),
        None => true,
    }
}

/// The menu a rank may actually use against a target, in drawing order.
///
/// The rows without their words: a label is copy, and copy lives in
/// `ui/src/locales`. This is the answer the CLI and the native shell print, and the
/// contract `menu` + [`allowed`] are both tested against.
pub fn actions_for(my_rank: u32, target_rank: u32) -> Vec<(&'static str, bool, bool)> {
    menu()
        .iter()
        .map(|row| (row.event, allowed(my_rank, target_rank, row), row.danger))
        .collect()
}

/// Add to every window what a member list would otherwise derive: the roster in its
/// one order, the headings as spans of it, the `NAMES` reading, the menu's gate, and
/// the user-mode switches.
///
/// The seam is here because both shells hand their windows through this crate: the
/// boot door, and the `applied` value each socket loop forwards. A window is an
/// object with an `id` and a `members` array — nothing else in the wire is that pair
/// — and a `/names` answer is the other carrier of a list: an object with a
/// `channel` and a `members` array, which the webview folds over one window whole,
/// so it needs the same order, the same rungs and the same headings as the window
/// it replaces.
///
/// What is added, per window:
///
/// - `members`: the same entries, sorted, each with its `rank`;
/// - `roster.groups`: `[{bucket, from, to}]`, spans of that order;
/// - `roster.names`: `[{rank, nicks}]`, the `NAMES` reading;
/// - `roster.menu`: `[{event, atMost?, danger?}]`, the policy above;
/// - `umodeRows`: `[{letter, on}]` when the window carries `umodes`.
///
/// A window with nobody in it is left as it came: there is no order to place and no
/// heading to draw, and a menu on an empty channel is a menu over no rows.
pub fn with_roster(value: Value) -> Value {
    match value {
        Value::Object(mut map) => {
            // Two shapes carry a member list and both are a window's roster: a
            // window (an `id` and a `members` array — nothing else in the wire is
            // called that) and a `/names` answer (`channel` + `members`), which
            // replaces one window's list whole. The second has no `id` to be walked
            // by, and it travels inside `frame`, where this walk finds it anyway.
            let carries_members = map.contains_key("id") || map.contains_key("channel");
            if carries_members {
                if let Some(Value::Array(members)) = map.get("members").cloned() {
                    let ladder = ladder_of(&map);
                    decorate(&mut map, members, &ladder);
                }
            }
            if map.contains_key("umodes") || map.contains_key("supportedUmodes") {
                let current = match map.get("umodes") {
                    Some(Value::Array(letters)) => strings(letters),
                    _ => Vec::new(),
                };
                let supported = match map.get("supportedUmodes") {
                    Some(Value::Array(letters)) => strings(letters),
                    _ => Vec::new(),
                };
                // An empty table is «the network has not said», which is the same
                // answer as no table at all: the switches are the modes we are in.
                let table = if supported.is_empty() { None } else { Some(supported.as_slice()) };
                let rows: Vec<Value> = umode_rows(table, Some(&current))
                    .into_iter()
                    .map(|row| json!({"letter": row.letter, "on": row.on}))
                    .collect();
                map.insert("umodeRows".into(), Value::Array(rows));
            }
            let walked: Map<String, Value> =
                map.into_iter().map(|(key, value)| (key, with_roster(value))).collect();
            Value::Object(walked)
        }
        Value::Array(items) => Value::Array(items.into_iter().map(with_roster).collect()),
        other => other,
    }
}

/// The ranks the window ranks with: the ones `with_mirc` already resolved, or the
/// window's own 005 when it ran before this walk, or the wide default.
fn ladder_of(map: &Map<String, Value>) -> Vec<String> {
    if let Some(Value::Array(items)) = map.get("ranks") {
        let ranks = strings(items);
        if !ranks.is_empty() {
            return ranks;
        }
    }
    if let Some(isupport) = map.get("isupport") {
        if let Ok(table) = serde_json::from_value::<isupport::Isupport>(isupport.clone()) {
            return isupport::ranks_of(Some(&table));
        }
    }
    isupport::DEFAULT_RANKS.iter().map(|rung| (*rung).to_string()).collect()
}

/// The strings of a JSON array, in order. Anything else is not a letter.
fn strings(items: &[Value]) -> Vec<String> {
    items.iter().filter_map(|item| item.as_str().map(str::to_string)).collect()
}

/// The prefix a member row carries, whichever spelling the wire used for it.
///
/// A window frame has already been folded (`state::members_from`) and says `mode`;
/// a `/names` answer and a `members` read say `modes`, the seals the `353` put on
/// the nick — a set, because voice plus half-op is two letters and one rung. The two
/// spellings are one fact, and this is the only place that has to know it:
/// `prefix_in` picks the highest of the set in the network's own order, so both
/// sort into the same column.
fn mode_of(fields: &Map<String, Value>, ladder: &[String]) -> String {
    if let Some(mode) = fields.get("mode").and_then(Value::as_str) {
        return mode.to_string();
    }
    let modes: Vec<String> = match fields.get("modes") {
        Some(Value::Array(items)) => strings(items),
        _ => Vec::new(),
    };
    isupport::prefix_in(&modes, ladder)
}

fn decorate(map: &mut Map<String, Value>, members: Vec<Value>, ladder: &[String]) {
    // A member is a nick. An entry that is not one is parked after the roster
    // instead of being dropped: it is not ours to lose.
    let mut ranked: Vec<(u32, Ranked, Value)> = Vec::new();
    let mut parked: Vec<Value> = Vec::new();
    for entry in members {
        let Value::Object(fields) = &entry else {
            parked.push(entry);
            continue;
        };
        match fields.get("nick").and_then(Value::as_str) {
            Some(nick) if !nick.trim().is_empty() => {
                let mode = mode_of(fields, ladder);
                let rank = rank_of(&mode);
                let bucket = bucket_of(&mode).index();
                ranked.push((bucket, Ranked { nick: nick.to_string(), mode, rank }, entry));
            }
            _ => parked.push(entry),
        }
    }
    ranked.sort_by(|left, right| {
        left.0
            .cmp(&right.0)
            .then(left.1.rank.cmp(&right.1.rank))
            .then_with(|| left.1.nick.to_ascii_lowercase().cmp(&right.1.nick.to_ascii_lowercase()))
    });

    if ranked.is_empty() {
        return;
    }

    let mut sorted: Vec<Ranked> = Vec::with_capacity(ranked.len());
    let mut written: Vec<Value> = Vec::with_capacity(ranked.len());
    for (_, row, entry) in ranked {
        let mut entry = entry;
        if let Value::Object(fields) = &mut entry {
            fields.insert("rank".into(), json!(row.rank));
        }
        sorted.push(row);
        written.push(entry);
    }
    written.extend(parked);

    let headings: Vec<Value> = groups(&sorted)
        .into_iter()
        .map(|group| json!({"bucket": group.bucket, "from": group.from, "to": group.to}))
        .collect();
    let names: Vec<Value> = names_groups(&sorted, ladder)
        .into_iter()
        .map(|group| json!({"rank": group.rank, "nicks": group.nicks}))
        .collect();
    let rows: Vec<Value> = menu()
        .iter()
        .map(|row| match row.at_most {
            Some(ceiling) => {
                json!({"event": row.event, "atMost": ceiling, "danger": row.danger})
            }
            None => json!({"event": row.event, "danger": row.danger}),
        })
        .collect();

    map.insert("members".into(), Value::Array(written));
    map.insert(
        "roster".into(),
        json!({"groups": headings, "names": names, "menu": rows}),
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    fn member(nick: &str, mode: &str) -> Ranked {
        Ranked::new(nick, mode)
    }

    fn nicks(members: &[Ranked]) -> Vec<&str> {
        members.iter().map(|member| member.nick.as_str()).collect()
    }

    fn events(my_rank: u32, target_rank: u32) -> Vec<&'static str> {
        actions_for(my_rank, target_rank)
            .into_iter()
            .filter(|(_, enabled, _)| *enabled)
            .map(|(event, _, _)| event)
            .collect()
    }

    // ---- the rank -------------------------------------------------------------

    /// The ladder a member list is drawn on, and the one the menu's ceilings are
    /// numbered in: owner, admin, oper, half-op, voice, everybody else.
    #[test]
    fn the_rank_of_a_prefix_is_its_rung_on_the_ladder() {
        let modes = ["~", "&", "@", "%", "+", ""];
        let ranks: Vec<u32> = modes.iter().map(|mode| rank_of(mode)).collect();
        assert_eq!(ranks, [0, 1, 2, 3, 4, 5]);
        assert_eq!(rank_of(""), PLAIN);
    }

    /// bahamut and friends have prefixes this client has never seen: the member must
    /// still be listed, above a plain member and below a real half-op's authority,
    /// and in the heading for people with no privilege.
    #[test]
    fn an_unknown_prefix_sits_just_above_the_plain_members() {
        assert_eq!(rank_of("!"), UNKNOWN);
        assert!(rank_of("!") < rank_of(""));
        // It ranks with voice, but it is not voice: a `!` is nobody's rung.
        assert_eq!(rank_of("!"), rank_of("+"));
        assert_eq!(bucket_of("!"), Bucket::Member);
    }

    // ---- the order ------------------------------------------------------------

    /// The column's order: the rung first, then the nick without regard to case, so
    /// that a list is the same on every device whatever order the joins arrived in.
    #[test]
    fn the_roster_sorts_by_rung_and_then_by_nick_without_regard_to_case() {
        let roster = [
            member("zeta", ""),
            member("Bob", "@"),
            member("alice", "@"),
            member("nina", "+"),
            member("Owner", "~"),
        ];
        let sorted = sort_members(&roster);
        assert_eq!(nicks(&sorted), ["Owner", "alice", "Bob", "nina", "zeta"]);
    }

    /// Sorting takes the list it was given and leaves it as it was, and two members
    /// with the same nick and the same rung both survive: a duplicate is the wire's
    /// to explain, not the sort's to swallow.
    #[test]
    fn sorting_leaves_the_callers_list_alone_and_keeps_a_duplicate() {
        let roster = [member("b", ""), member("a", "@")];
        let sorted = sort_members(&roster);
        assert_eq!(nicks(&roster), ["b", "a"]);
        assert_eq!(nicks(&sorted), ["a", "b"]);

        let twins = sort_members(&[member("dup", "+"), member("dup", "+")]);
        assert_eq!(twins.len(), 2);
    }

    /// The heading is the first half of the sort, so the three groups come out as
    /// spans of one order — the rail slices them and sorts nothing.
    #[test]
    fn the_three_headings_come_out_in_order_and_an_empty_one_is_not_shipped() {
        let sorted = sort_members(&[
            member("plain", ""),
            member("voiced", "+"),
            member("oper", "@"),
            member("halfop", "%"),
        ]);
        let headings = groups(&sorted);
        assert_eq!(
            headings,
            [
                Group { bucket: "staff", from: 0, to: 1 },
                Group { bucket: "voice", from: 1, to: 3 },
                Group { bucket: "member", from: 3, to: 4 },
            ]
        );
        assert_eq!(nicks(&sorted[1..3]), ["halfop", "voiced"]);

        // Only the plain heading: no empty section is printed.
        let plain = groups(&sort_members(&[member("a", ""), member("b", "")]));
        assert_eq!(plain, [Group { bucket: "member", from: 0, to: 2 }]);
    }

    /// A voice and a member whose prefix nobody knows share a rung, so a bare rank
    /// sort would interleave two headings. The heading first keeps every group
    /// contiguous — and keeps the unknown prefix above the plain members, where it
    /// belongs.
    #[test]
    fn a_heading_stays_one_span_even_when_a_rung_is_shared() {
        let sorted = sort_members(&[member("beta", ""), member("alfa", "!"), member("gamma", "+")]);
        assert_eq!(nicks(&sorted), ["gamma", "alfa", "beta"]);
        let headings = groups(&sorted);
        assert_eq!(
            headings,
            [
                Group { bucket: "voice", from: 0, to: 1 },
                Group { bucket: "member", from: 1, to: 3 },
            ]
        );
    }

    // ---- the NAMES reading ----------------------------------------------------

    /// `NAMES` answers the ladder the network advertised, then everybody else: the
    /// five rungs in order, and the unranked tail last.
    #[test]
    fn names_puts_the_network_ranks_in_order_and_everybody_else_last() {
        let roster = [
            member("zeta", ""),
            member("voce", "+"),
            member("alfa", "@"),
            member("beta", "~"),
            member("gamma", "%"),
            member("delta", "&"),
        ];
        let ladder: Vec<String> =
            isupport::DEFAULT_RANKS.iter().map(|rung| (*rung).to_string()).collect();
        let headings = names_groups(&roster, &ladder);
        let ranks: Vec<&str> = headings.iter().map(|group| group.rank.as_str()).collect();
        assert_eq!(ranks, ["~", "&", "@", "%", "+", ""]);
        assert_eq!(headings[5].nicks, ["zeta"]);
    }

    /// Inside a heading the order is the nick's, without regard to case, and a nick
    /// twice named is one name: `NAMES` is a list of people, not of events.
    #[test]
    fn names_sorts_case_insensitively_and_never_repeats_a_nick() {
        let roster = [
            member("Pippo", "@"),
            member("anna", "@"),
            member("Pippo", "@"),
            member("Bruno", "@"),
        ];
        let ladder: Vec<String> = vec!["@".to_string()];
        let headings = names_groups(&roster, &ladder);
        assert_eq!(headings.len(), 1);
        assert_eq!(headings[0].nicks, ["anna", "Bruno", "Pippo"]);
    }

    /// A member with no nick is not a name, and a prefix the ladder never named is
    /// not a rung: it reads as one of the plain members rather than inventing a
    /// heading the server would not print.
    #[test]
    fn names_drops_an_empty_nick_and_reads_an_unknown_prefix_as_plain() {
        let headings = names_groups(&[member("", ""), member("tizio", "!")], &[]);
        assert_eq!(headings.len(), 1);
        assert_eq!(headings[0].rank, "");
        assert_eq!(headings[0].nicks, ["tizio"]);
    }

    /// The ladder is the window's, not this client's: a plain network has three
    /// rungs, and its `NAMES` has three headings and a tail, in the server's order.
    #[test]
    fn names_follows_the_ladder_the_window_carries() {
        let roster = [
            member("voce", "+"),
            member("oper", "@"),
            member("fondatore", "~"),
            member("plain", ""),
        ];
        let ladder: Vec<String> = vec!["@".to_string(), "+".to_string()];
        let headings = names_groups(&roster, &ladder);
        let ranks: Vec<&str> = headings.iter().map(|group| group.rank.as_str()).collect();
        // `~` is not on this network's ladder: it reads as a plain member.
        assert_eq!(ranks, ["@", "+", ""]);
        assert_eq!(headings[2].nicks, ["fondatore", "plain"]);
    }

    // ---- the menu -------------------------------------------------------------

    /// The menu cannot grow or lose rows under the pointer because of a rank: the
    /// same twelve, in the same order, for everybody.
    #[test]
    fn the_menu_is_the_same_twelve_rows_for_everybody() {
        let names: Vec<&str> = menu().iter().map(|row| row.event).collect();
        assert_eq!(
            names,
            [
                "op", "deop", "halfop", "dehalfop", "voice", "devoice", "kick", "ban", "banhost",
                "kickban", "query", "whois",
            ]
        );
        // The shape does not depend on the viewer or on the target.
        let rows: Vec<&str> = actions_for(rank_of("@"), rank_of("~"))
            .into_iter()
            .map(|(event, _, _)| event)
            .collect();
        assert_eq!(rows, names);
    }

    /// An oper reaches every row of a plain member, both host rows included: no row
    /// waits for a whois any more, because a host is asked for at click time.
    #[test]
    fn an_oper_may_use_every_row() {
        assert_eq!(
            events(rank_of("@"), rank_of("")),
            [
                "op", "deop", "halfop", "dehalfop", "voice", "devoice", "kick", "ban", "banhost",
                "kickban", "query", "whois",
            ]
        );
    }

    /// A half-op voices, kicks and bans, and stops there: op and half-op are staff
    /// rows, and no rung reaches above itself.
    #[test]
    fn a_halfop_stops_at_voice_and_the_bans() {
        assert_eq!(
            events(rank_of("%"), rank_of("")),
            ["voice", "devoice", "kick", "ban", "banhost", "kickban", "query", "whois"]
        );
    }

    /// A plain member keeps the two rows that need no channel privilege — a query
    /// and a whois are about a person — and a half-op cannot reach an oper: the rows
    /// are there, the verbs are not.
    #[test]
    fn a_plain_member_keeps_the_two_rows_that_need_no_privilege() {
        assert_eq!(events(rank_of(""), rank_of("")), ["query", "whois"]);
        assert_eq!(events(rank_of("%"), rank_of("@")), ["query", "whois"]);
        // The rule is «no higher than your own rung», not «lower»: two owners reach
        // each other, which is what the ircd says too.
        assert_eq!(
            events(rank_of("~"), rank_of("~")),
            [
                "op", "deop", "halfop", "dehalfop", "voice", "devoice", "kick", "ban", "banhost",
                "kickban", "query", "whois",
            ]
        );
    }

    /// The two rows that need no privilege are open at every rung, even above the
    /// target's: the gate is a ceiling, and `None` is «no ceiling at all».
    #[test]
    fn a_row_that_needs_no_privilege_is_open_at_every_rank() {
        for mine in 0..=PLAIN {
            for theirs in 0..=PLAIN {
                let open: Vec<&str> = events(mine, theirs)
                    .into_iter()
                    .filter(|event| *event == "query" || *event == "whois")
                    .collect();
                assert_eq!(open, ["query", "whois"], "rank {mine} against {theirs}");
            }
        }
        let whois = menu().iter().find(|row| row.event == "whois").expect("a whois row");
        assert_eq!(whois.at_most, None);
        let kick = menu().iter().find(|row| row.event == "kick").expect("a kick row");
        assert!(kick.danger);
        assert!(!whois.danger);
    }

    // ---- the user modes -------------------------------------------------------

    /// The switches are the ones the network says it would accept, in its own order.
    #[test]
    fn umodes_draw_the_supported_letters_in_the_networks_order() {
        let supported = ["i".to_string(), "w".to_string(), "g".to_string()];
        let rows = umode_rows(Some(&supported), Some(&[]));
        let letters: Vec<&str> = rows.iter().map(|row| row.letter.as_str()).collect();
        assert_eq!(letters, ["i", "w", "g"]);
        assert!(rows.iter().all(|row| !row.on));
    }

    /// A mode we are in is a fact even when the table never named it: `+r` on a
    /// network whose 005 is silent still gets a switch that is on.
    #[test]
    fn umodes_mark_what_is_on_and_keep_a_mode_the_table_never_named() {
        let supported = ["i".to_string(), "w".to_string()];
        let current = ["w".to_string(), "r".to_string()];
        let rows = umode_rows(Some(&supported), Some(&current));
        assert_eq!(
            rows,
            [
                UmodeRow { letter: "i".into(), on: false },
                UmodeRow { letter: "w".into(), on: true },
                UmodeRow { letter: "r".into(), on: true },
            ]
        );
    }

    /// A wire string may carry the signs, and the table may name a letter twice: the
    /// switch is the letter, once.
    #[test]
    fn umodes_strip_the_signs_a_wire_string_may_carry_and_drop_a_duplicate() {
        let supported = ["+i".to_string(), "-w".to_string(), "i".to_string()];
        let current = ["+i".to_string()];
        let rows = umode_rows(Some(&supported), Some(&current));
        assert_eq!(
            rows,
            [
                UmodeRow { letter: "i".into(), on: true },
                UmodeRow { letter: "w".into(), on: false },
            ]
        );
        assert_eq!(strip_sign("+i"), "i");
        assert_eq!(strip_sign("-w"), "w");
        assert_eq!(strip_sign("i"), "i");
    }

    /// Before the network has said anything there is nothing to draw: inventing
    /// letters is how a dialog offers refusals.
    #[test]
    fn umodes_answer_nothing_before_the_network_says_anything() {
        assert!(umode_rows(None, None).is_empty());
        assert!(umode_rows(Some(&[]), Some(&[])).is_empty());
    }

    // ---- the seam -------------------------------------------------------------

    /// A window arrives sorted, each member with its rung, the headings as spans of
    /// that order, the `NAMES` reading, and the gate — the whole column, resolved,
    /// so the rail renders instead of recomputing.
    #[test]
    fn a_window_with_members_arrives_sorted_with_its_headings_and_its_gate() {
        let payload = json!({
            "windows": [{
                "id": "azzurra/#tazzina",
                "name": "#tazzina",
                "network": "azzurra",
                "kind": "channel",
                "members": [
                    {"nick": "zeta", "mode": ""},
                    {"nick": "Bob", "mode": "@"},
                    {"nick": "alice", "mode": "@"},
                    {"nick": "nina", "mode": "+"},
                    {"nick": "Owner", "mode": "~"}
                ]
            }]
        });
        let window = &with_roster(payload)["windows"][0];

        let nicks: Vec<&str> = window["members"]
            .as_array()
            .expect("members are an array")
            .iter()
            .map(|entry| entry["nick"].as_str().unwrap())
            .collect();
        assert_eq!(nicks, ["Owner", "alice", "Bob", "nina", "zeta"]);
        // The rung travels beside the nick: the menu's comparison needs it, and the
        // ladder is what the sort used.
        assert_eq!(window["members"][0]["rank"], json!(0));
        assert_eq!(window["members"][4]["rank"], json!(PLAIN));

        assert_eq!(
            window["roster"]["groups"],
            json!([
                {"bucket": "staff", "from": 0, "to": 3},
                {"bucket": "voice", "from": 3, "to": 4},
                {"bucket": "member", "from": 4, "to": 5},
            ])
        );
        assert_eq!(
            window["roster"]["names"],
            json!([
                {"rank": "~", "nicks": ["Owner"]},
                {"rank": "@", "nicks": ["alice", "Bob"]},
                {"rank": "+", "nicks": ["nina"]},
                {"rank": "", "nicks": ["zeta"]},
            ])
        );
        assert_eq!(
            window["roster"]["menu"],
            json!([
                {"event": "op", "atMost": 2, "danger": false},
                {"event": "deop", "atMost": 2, "danger": false},
                {"event": "halfop", "atMost": 2, "danger": false},
                {"event": "dehalfop", "atMost": 2, "danger": false},
                {"event": "voice", "atMost": 3, "danger": false},
                {"event": "devoice", "atMost": 3, "danger": false},
                {"event": "kick", "atMost": 3, "danger": true},
                {"event": "ban", "atMost": 3, "danger": true},
                {"event": "banhost", "atMost": 3, "danger": true},
                {"event": "kickban", "atMost": 3, "danger": true},
                {"event": "query", "danger": false},
                {"event": "whois", "danger": false},
            ])
        );
    }

    /// The `NAMES` reading is the window's ladder, and the ladder `with_mirc` already
    /// resolved is read as it is: the walk does not need the 005 beside it.
    #[test]
    fn the_window_ladder_is_read_from_the_ranks_it_carries() {
        let payload = json!({
            "windows": [{
                "id": "libera/#x",
                "ranks": ["@", "+"],
                "isupport": null,
                "members": [{"nick": "fondatore", "mode": "~"}, {"nick": "plain", "mode": ""}]
            }]
        });
        let window = &with_roster(payload)["windows"][0];
        assert_eq!(
            window["roster"]["names"],
            json!([{"rank": "", "nicks": ["fondatore", "plain"]}])
        );
    }

    /// A window with nobody in it is left as it came, and so is every object that is
    /// not a window: there is no order to place, and a menu over no rows is not a
    /// menu.
    #[test]
    fn a_window_with_no_members_is_left_as_it_came() {
        let payload = json!({
            "windows": [{
                "id": "azzurra/$server",
                "name": "$server",
                "members": []
            }],
            "frame": {"kind": "whois", "nick": "pippo"}
        });
        let walked = with_roster(payload);
        let window = &walked["windows"][0];
        assert_eq!(window["members"], json!([]));
        assert!(window.get("roster").is_none());
        // An object with no `members` keeps its shape.
        assert_eq!(walked["frame"], json!({"kind": "whois", "nick": "pippo"}));
    }

    /// A member the wire sent with no nick at all has no rung and no heading: it is
    /// kept after the rows the spans describe, instead of being dropped or ranked as a
    /// stranger.
    #[test]
    fn a_member_with_no_nick_is_parked_after_the_spans() {
        let payload = json!({
            "windows": [{
                "id": "azzurra/#tazzina",
                "members": [{"mode": ""}, {"nick": "alfa", "mode": "@"}]
            }]
        });
        let window = &with_roster(payload)["windows"][0];
        let members = window["members"].as_array().expect("members are an array");
        assert_eq!(members.len(), 2);
        assert_eq!(members[0]["nick"], json!("alfa"));
        assert_eq!(members[1], json!({"mode": ""}));
        assert_eq!(window["roster"]["groups"], json!([{"bucket": "staff", "from": 0, "to": 1}]));
    }

    /// A `/names` answer carries a `members` list too, and it replaces one window's
    /// list whole — so it is decorated like a window: ordered, each row with its rung,
    /// and the headings and the menu the window that adopts it draws from.
    ///
    /// The rows spell their prefix as `modes`, the seals of the `353`, never as the
    /// folded window's `mode`. A walk that read only `mode` ranked the whole channel
    /// `PLAIN` and drew one alphabetical heading — the column with no order at all.
    #[test]
    fn a_names_answer_is_ordered_by_its_seals_like_a_window() {
        let payload = json!({
            "frame": {
                "kind": "names",
                "network": "azzurra",
                "channel": "#tazzina",
                "members": [
                    {"nick": "zeta", "modes": [], "gender": null},
                    {"nick": "nina", "modes": ["+", "%"], "gender": null},
                    {"nick": "alfa", "modes": ["@"], "gender": null},
                    {"nick": "Bob", "modes": ["~"], "gender": null}
                ]
            }
        });
        let answer = &with_roster(payload)["frame"];
        let members = answer["members"].as_array().expect("members are an array");
        let rungs: Vec<(String, u32)> = members
            .iter()
            .map(|row| {
                (
                    row["nick"].as_str().expect("a nick").to_string(),
                    row["rank"].as_u64().expect("a rung") as u32,
                )
            })
            .collect();
        assert_eq!(
            rungs,
            [
                ("Bob".to_string(), 0),
                ("alfa".to_string(), 2),
                ("nina".to_string(), 3),
                ("zeta".to_string(), PLAIN)
            ]
        );
        // The headings are spans of that order, and two seals on one nick are one rung.
        assert_eq!(
            answer["roster"]["groups"],
            json!([
                {"bucket": "staff", "from": 0, "to": 2},
                {"bucket": "voice", "from": 2, "to": 3},
                {"bucket": "member", "from": 3, "to": 4}
            ])
        );
        // The seals stay where the webview reads them, and the gate rides along
        // because the window that adopts this answer offers its clicks.
        assert_eq!(members[3]["modes"], json!([]));
        assert!(answer["roster"]["menu"].as_array().is_some_and(|rows| !rows.is_empty()));
    }

    /// The `members` door answers the same rows in the same spelling, so the cold
    /// start opens on a column ordered by rung instead of an alphabetical list under
    /// one heading.
    #[test]
    fn a_members_read_is_ranked_from_its_seals() {
        let answer = json!({
            "members": [
                {"nick": "zeta", "modes": [], "gender": null},
                {"nick": "alfa", "modes": ["@"], "gender": null}
            ]
        });
        let mut lent = answer.as_object().cloned().expect("an object");
        lent.insert("id".into(), json!(0));
        let walked = with_roster(Value::Object(lent));
        let members = walked["members"].as_array().expect("members are an array");
        assert_eq!(members[0]["nick"], json!("alfa"));
        assert_eq!(members[1]["rank"], json!(PLAIN));
        assert_eq!(
            walked["roster"]["groups"],
            json!([
                {"bucket": "staff", "from": 0, "to": 1},
                {"bucket": "member", "from": 1, "to": 2}
            ])
        );
    }

    /// The user-mode switches ride on the window that carries them, which is the
    /// `$server` one: they are the network's own modes, not a channel's.
    #[test]
    fn a_window_that_carries_our_user_modes_gets_its_switches() {
        let payload = json!({
            "windows": [{
                "id": "azzurra/$server",
                "members": [],
                "umodes": ["w"],
                "supportedUmodes": ["i", "w"]
            }]
        });
        let window = &with_roster(payload)["windows"][0];
        assert_eq!(
            window["umodeRows"],
            json!([{"letter": "i", "on": false}, {"letter": "w", "on": true}])
        );
        // Nothing is invented for a window whose network never spoke.
        let quiet = json!({"windows": [{"id": "azzurra/$server", "members": []}]});
        assert!(with_roster(quiet)["windows"][0].get("umodeRows").is_none());

        // A network that has said what it accepts and not yet where we stand: the
        // letters are drawn, and off, which is a question and not an answer.
        let table_only = json!({
            "windows": [{"id": "azzurra/$server", "members": [], "supportedUmodes": ["i", "w"]}]
        });
        let window = &with_roster(table_only)["windows"][0];
        assert_eq!(
            window["umodeRows"],
            json!([{"letter": "i", "on": false}, {"letter": "w", "on": false}])
        );
    }
}
