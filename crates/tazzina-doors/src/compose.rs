//! What the composer builds before a line is sent.
//!
//! Four jobs lived in the webview, none of them touches the DOM, and every one of
//! them decides something that ends up on the wire:
//!
//! - **a channel's modes** — the letters the network has, with the state the
//!   channel holds now ([`with_mode_rows`]), and the `MODE` line a reader's toggles
//!   become ([`mode_change`], which is `tazzina_core::mode::command` reached through
//!   JSON so both shells call the same arithmetic);
//! - **a reply** — `<nick> what they said << `, cut at
//!   [`REPLY_QUOTE_BODY_LIMIT`] **code points**, and [`append_quote`], which sheds
//!   the previous marker so two replies in a row do not repeat it;
//! - **an alias** — the map is the server's, expanding it is the client's, and a
//!   cycle is an error naming the chain instead of a hang;
//! - **a DCC offer** — which window it is filed under, the shape of a banner, the
//!   fold that replaces a handle instead of drawing it twice, the merge of the live
//!   push with the cold list, and the `+i-t` line a user-mode dialog becomes.
//!
//! # What travels and how
//!
//! Two mechanisms, the ones this crate already uses, and neither is a new one:
//!
//! - **a seam**, for the fact a frame carries. [`with_mode_rows`] walks a boot
//!   payload or an `applied` value and writes `modeRows` on every window that
//!   carries the network's table, beside `roster` and `umodeRows`. A dialog then
//!   opens on rows that are already resolved — `ui/src/mode.ts` keeps the type and
//!   a reader, and no longer reads the 005 at all: the letters themselves arrive as
//!   `window.modes` from [`crate::with_mirc`].
//! - **a door**, for the reader's own input: the toggles they moved, the line they
//!   typed, the row they asked to quote, the DCC frame that arrived. Those cannot be
//!   decorated in advance because the webview is the only place they exist. The door
//!   is the father's (`lib.rs`), and it is one `match` over the `*_json` functions
//!   here:
//!
//! ```text
//! "alias"       => Ok(compose::alias(&args))            // {line, aliases}
//! "appendQuote" => Ok(compose::append_quote_json(&args)) // {draft, quote}
//! "dccFold"     => Ok(compose::fold_dcc(&args))          // {state, payload}
//! "dccMerge"    => Ok(compose::merge_offers(&args))      // {live, cold}
//! "modeChange"  => Ok(compose::mode_change(&args))       // {isupport, before, wanted}
//! "quote"       => Ok(compose::quote(&args))             // the row itself
//! "umodeChange" => Ok(compose::umode_change(&args))      // {current, wanted}
//! ```
//!
//! What stays in the webview is the buffer itself: where the caret lands after a
//! reply, what the draft holds while it is being typed, and the alias map as the
//! settings screen keeps it between two reads. No copy: every sentence a reader
//! sees is still the catalogue's, in `ui/src/locales` — the one exception is the
//! alias cycle, which travels as [`Expansion::error`] because it names the chain the
//! reader typed.
//!
//! # Why the reply shape is here
//!
//! Grappa's message POST has no reply field: a reply is **text the reader sends**,
//! and the shape is the reference client's (cicchetto's `lib/replyQuote.ts`), so the
//! server never parses it and what matters is that the two clients agree on the line
//! a human reads. That is a fact of the wire, not of a `<div>`.

use std::collections::{BTreeMap, BTreeSet};

use serde_json::{json, Map, Value};

use tazzina_core::isupport;
use tazzina_core::mode;

use crate::roster::strip_sign;

/// The reply tail, verbatim: leading space so it never sits flush, trailing so the
/// answer is typed straight after the caret.
pub const REPLY_QUOTE_TAIL: &str = " << ";

/// How much of the quoted body comes along, in code points.
pub const REPLY_QUOTE_BODY_LIMIT: usize = 100;

/// The marker past the cut — the literal the request spells, not `…`.
pub const REPLY_QUOTE_ELLIPSIS: &str = "...";

/// The tail with no spaces: what a second reply takes back from the draft.
const REPLY_QUOTE_MARKER: &str = "<<";

/// How many expansions one line may go through before it is called a cycle.
pub const MAX_ALIAS_DEPTH: usize = 5;

/// The chain arrow, as the error a reader sees spells it.
const ARROW: &str = " → ";

// ---------------------------------------------------------------------------
// A channel's modes
// ---------------------------------------------------------------------------

/// Add to every window the rows a channel-mode dialog opens on.
///
/// The seam is here for the same reason as [`crate::with_mirc`] and
/// [`crate::roster::with_roster`]: both shells hand their frames through this crate,
/// so the rows are resolved once instead of at every paint. A window is an object
/// that carries the network's table under `isupport` — the same condition
/// `with_mirc` uses to write `modes`, so a screen can never hold one derivation and
/// not the other.
///
/// What is written, per window, is `modeRows`: `[{letter, kind, on, value}]`, one
/// row per channel mode **the network** has, in its own order, `on` for the letters
/// `channelModes` holds and `value` for the one it carries. A window that has not
/// heard a 005 is left exactly as it came: a dialog of guessed letters would offer
/// toggles the ircd refuses, and that is the one thing an absent table can tell us.
///
/// The rows are built by `tazzina_core::mode::rows` from the same
/// `isupport::channel_modes` that `with_mirc` classifies the letters with, so the
/// dialog and `window.modes` cannot disagree about which modes exist — the walk can
/// therefore sit anywhere in `dress`, before or after `with_mirc`.
pub fn with_mode_rows(value: Value) -> Value {
    match value {
        Value::Object(mut map) => {
            if let Some(isupport) = map.get("isupport").cloned() {
                if let Ok(table) = serde_json::from_value::<isupport::Isupport>(isupport) {
                    // `channelModes` absent is «no 324 yet», which is a channel the
                    // network has said nothing about — not one without modes.
                    let state = map
                        .get("channelModes")
                        .and_then(|raw| serde_json::from_value::<mode::ModeState>(raw.clone()).ok());
                    let rows = mode::rows(Some(&table), state.as_ref());
                    map.insert(
                        "modeRows".into(),
                        serde_json::to_value(rows).unwrap_or(Value::Null),
                    );
                }
            }
            let walked: Map<String, Value> =
                map.into_iter().map(|(key, value)| (key, with_mode_rows(value))).collect();
            Value::Object(walked)
        }
        Value::Array(items) => Value::Array(items.into_iter().map(with_mode_rows).collect()),
        other => other,
    }
}

/// The `MODE` line that takes a channel from `before` to the toggles in `wanted`.
///
/// `args` is `{isupport, before, wanted}`: the network's table, the set the server
/// last reported, and the dialog's own map (`{letter: true|false|"value"}`). A
/// letter the dialog never spoke about is «leave it as it is», never «off» — sending
/// `-x` for every mode the reader did not look at would clear a channel nobody asked
/// to change.
///
/// The answer is `{modes, params}` or `null`: an empty line is not a request to
/// send, and a `MODE` with no modes is a query the server answers with the snapshot.
/// The arithmetic — the table's order, adds before removes, type A/B/C rules — is
/// [`tazzina_core::mode::command`], which is the reason this function is JSON glue
/// and not a second implementation of the same rules.
pub fn mode_change(args: &Value) -> Value {
    let table = args
        .get("isupport")
        .and_then(|raw| serde_json::from_value::<isupport::Isupport>(raw.clone()).ok());
    let before = args
        .get("before")
        .and_then(|raw| serde_json::from_value::<mode::ModeState>(raw.clone()).ok());
    let mut wanted: BTreeMap<String, mode::Want> = BTreeMap::new();
    for (letter, want) in args.get("wanted").and_then(Value::as_object).into_iter().flatten() {
        // A value is «set it to this», a flag is «on or off». Anything else is not a
        // toggle the dialog can draw, and a guess here would travel as one.
        match want {
            Value::Bool(on) => wanted.insert(letter.clone(), mode::Want::Flag(*on)),
            Value::String(value) => wanted.insert(letter.clone(), mode::Want::Value(value.clone())),
            _ => continue,
        };
    }
    match mode::command(table.as_ref(), before.as_ref(), &wanted) {
        Some(change) => json!({"modes": change.modes, "params": change.params}),
        None => Value::Null,
    }
}

// ---------------------------------------------------------------------------
// A reply
// ---------------------------------------------------------------------------

/// The quote for one row, or `null` when there is nothing to quote.
///
/// A system line is this client's own sentence, not something somebody said, and an
/// empty body is nothing at all: the menu entry is offered only where it means
/// something.
///
/// The body is `plain` when the fold resolved it — the mIRC codes somebody's client
/// sent are not part of what a human read, and they would land in the reader's own
/// line — and the raw `body` otherwise. The attribution is outside the count: a nick
/// is not what overflows.
pub fn quote(row: &Value) -> Value {
    if row.get("kind").and_then(Value::as_str) == Some("system") {
        return Value::Null;
    }
    let body = row
        .get("plain")
        .and_then(Value::as_str)
        .or_else(|| row.get("body").and_then(Value::as_str))
        .unwrap_or("")
        .trim();
    if body.is_empty() {
        return Value::Null;
    }
    let author = row.get("author").and_then(Value::as_str).unwrap_or("").trim();
    // `<nick>`, as the scrollback spells a line: the same head the shedding rule
    // below reads back.
    let head = if author.is_empty() { String::new() } else { format!("<{author}> ") };
    Value::String(format!("{head}{}{REPLY_QUOTE_TAIL}", capped_body(body)))
}

/// The body, cut to the limit in **code points**.
///
/// A UTF-16 slice can split a surrogate pair and put half a character on the wire; a
/// byte slice can split anything at all. Replying to a long message must not bury
/// the answer, and it must not mangle it either.
fn capped_body(body: &str) -> String {
    if body.chars().count() <= REPLY_QUOTE_BODY_LIMIT {
        return body.to_string();
    }
    let mut out: String = body.chars().take(REPLY_QUOTE_BODY_LIMIT).collect();
    out.push_str(REPLY_QUOTE_ELLIPSIS);
    out
}

/// A draft plus a new quote: what the composer holds after «rispondi».
///
/// Empty draft, the quote alone. A draft that is nothing but a quote chain to be
/// answered sheds its marker first, so two replies read `<a> primo <b> secondo << `
/// and not two markers. Once the reader has typed after the marker it stays: cutting
/// there would rewrite a sentence somebody wrote, and `shift <<` is prose that
/// happens to end in the marker, not a quote to take back.
pub fn append_quote(draft: &str, quote: &str) -> String {
    let current = draft.trim_end();
    if current.is_empty() {
        return quote.to_string();
    }
    // A quote the reader has not answered yet ends with the marker AND starts with a
    // nick head. Both halves matter, or every sentence ending in `<<` is eaten.
    let marker = current.ends_with(REPLY_QUOTE_MARKER) && starts_with_quote_head(current);
    let shed = if marker {
        current[..current.len() - REPLY_QUOTE_MARKER.len()].trim_end()
    } else {
        current
    };
    if shed.is_empty() {
        return quote.to_string();
    }
    format!("{shed} {quote}")
}

/// The door's entry for [`append_quote`]: `{draft, quote}`.
pub fn append_quote_json(args: &Value) -> Value {
    let draft = args.get("draft").and_then(Value::as_str).unwrap_or("");
    let quote = args.get("quote").and_then(Value::as_str).unwrap_or("");
    Value::String(append_quote(draft, quote))
}

/// Does the line start with a nick head — `<nick> `, the shape a scrollback shows?
///
/// The rule mirrors grappa's `@nick_regex` (RFC 2812 §2.3.1: a letter or a special
/// first, then digits and `-`, thirty characters), anchored at the start of the
/// line, because the head is what tells a quote to take back from prose.
fn starts_with_quote_head(line: &str) -> bool {
    let mut chars = line.chars();
    if chars.next() != Some('<') {
        return false;
    }
    let mut first = chars.next();
    if first == Some('@') {
        first = chars.next();
    }
    match first {
        Some(letter) if is_nick_start(letter) => {}
        _ => return false,
    }
    let mut rest = 0usize;
    loop {
        match chars.next() {
            Some(letter) if is_nick_rest(letter) => {
                rest += 1;
                if rest > 29 {
                    return false;
                }
            }
            Some('>') => return chars.next() == Some(' '),
            _ => return false,
        }
    }
}

/// A nick's first character: a letter, or one of RFC 2812's specials.
fn is_nick_start(letter: char) -> bool {
    letter.is_ascii_alphabetic() || is_special(letter)
}

/// A nick's later character: `\w`, a special, or a hyphen.
fn is_nick_rest(letter: char) -> bool {
    letter.is_ascii_alphanumeric() || letter == '_' || letter == '-' || is_special(letter)
}

/// The specials of RFC 2812 §2.3.1, spelled out because this crate has no regex
/// engine and a hand-rolled scan is one function rather than a dependency.
fn is_special(letter: char) -> bool {
    matches!(letter, '[' | ']' | '\\' | '`' | '_' | '^' | '{' | '|' | '}')
}

// ---------------------------------------------------------------------------
// An alias
// ---------------------------------------------------------------------------

/// The alias map of one identity: `name → expansion`, lower-cased names.
pub type AliasTable = BTreeMap<String, String>;

/// The result of walking a verb through the alias map.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Expansion {
    pub verb: String,
    pub rest: String,
    /// The cycle, named: `None` unless the walk hit [`MAX_ALIAS_DEPTH`].
    pub error: Option<String>,
}

/// One template, one rest: the substitution rule.
///
/// A template with no placeholder appends the rest (so `alias w whois` is
/// `/w pippo` → `/whois pippo`). With one, only substitutions happen — `$*` takes
/// the raw rest with its spacing kept, `$1`…`$9` the whitespace-collapsed
/// arguments, `$N-` the Nth and every one after. A missing argument is empty, not
/// the literal `$2`.
pub fn substitute_alias(template: &str, rest: &str) -> String {
    if !has_placeholder(template) {
        return if rest.is_empty() {
            template.to_string()
        } else {
            format!("{template} {rest}")
        };
    }
    let args = tokens(rest);
    let mut out = String::with_capacity(template.len());
    let mut at = 0usize;
    while at < template.len() {
        if template.as_bytes()[at] == b'$' {
            if let Some(length) = placeholder_at(&template.as_bytes()[at..]) {
                let spec = &template[at + 1..at + length];
                push_substitution(&mut out, spec, &args, rest);
                at += length;
                continue;
            }
        }
        let letter = template[at..].chars().next().expect("a byte at a character boundary");
        out.push(letter);
        at += letter.len_utf8();
    }
    out
}

/// The whitespace-collapsed arguments of a rest.
fn tokens(rest: &str) -> Vec<String> {
    rest.split_whitespace().map(str::to_string).collect()
}

fn has_placeholder(template: &str) -> bool {
    template
        .bytes()
        .enumerate()
        .any(|(at, byte)| byte == b'$' && placeholder_at(&template.as_bytes()[at..]).is_some())
}

/// The length in bytes of a placeholder at the start of `bytes`, when there is one.
///
/// A placeholder is `$*`, or `$` and a digit 1–9 with an optional trailing `-`.
fn placeholder_at(bytes: &[u8]) -> Option<usize> {
    match bytes {
        [b'$', b'*', ..] => Some(2),
        [b'$', digit @ b'1'..=b'9', b'-', ..] => {
            let _ = digit;
            Some(3)
        }
        [b'$', b'1'..=b'9', ..] => Some(2),
        _ => None,
    }
}

fn push_substitution(out: &mut String, spec: &str, args: &[String], rest: &str) {
    if spec == "*" {
        out.push_str(rest);
        return;
    }
    let position = spec.as_bytes()[0].wrapping_sub(b'1') as usize;
    if spec.ends_with('-') {
        if position < args.len() {
            out.push_str(&args[position..].join(" "));
        }
        return;
    }
    if let Some(argument) = args.get(position) {
        out.push_str(argument);
    }
}

/// Expand a verb and its rest through the alias map.
///
/// Case-insensitive on the head verb, because the map's keys are lower-cased by the
/// server and the parser's words are lower-cased too. A single leading `/` in a
/// stored expansion is tolerated: a settings screen submits what was typed, and
/// `/whois` is what a human writes.
///
/// The head verb is looked up until it is not an alias, bounded at
/// [`MAX_ALIAS_DEPTH`]: a cycle is [`Expansion::error`] naming the chain, not a hang
/// and not something nobody asked for.
pub fn expand_alias(verb: &str, rest: &str, aliases: &AliasTable) -> Expansion {
    let mut current_verb = verb.to_string();
    let mut current_rest = rest.to_string();
    let mut chain: Vec<String> = vec![verb.to_lowercase()];

    for depth in 0.. {
        let Some(stored) = aliases.get(&current_verb.to_lowercase()) else {
            return Expansion { verb: current_verb, rest: current_rest, error: None };
        };
        if depth >= MAX_ALIAS_DEPTH {
            return Expansion {
                verb: current_verb,
                rest: current_rest,
                error: Some(format!(
                    "alias expansion too deep (chain: {})",
                    chain.join(ARROW)
                )),
            };
        }
        let template = stored.strip_prefix('/').unwrap_or(stored);
        let expanded = substitute_alias(template, &current_rest).trim().to_string();
        match expanded.char_indices().find(|(_, letter)| letter.is_whitespace()) {
            Some((space, _)) => {
                current_verb = expanded[..space].to_string();
                current_rest = expanded[space..].trim().to_string();
            }
            None => {
                current_verb = expanded;
                current_rest = String::new();
            }
        }
        chain.push(current_verb.to_lowercase());
    }
    unreachable!("the loop only leaves through a `return`")
}

/// Expand a whole composer line, if it is a command at all.
///
/// Text is returned untouched: an alias is about verbs, and a message that starts
/// with a word is a message. The result is what the parser would have seen had the
/// reader typed the expansion, and a line that expands to itself is handed back
/// **as it was typed**, whitespace and all, so a caller can tell the two apart.
///
/// A cycle comes back as `(original line, Some(error))`: nothing is sent, and the
/// caller has the reader's own words to quote back at them.
pub fn expand_line(line: &str, aliases: &AliasTable) -> (String, Option<String>) {
    let trimmed = line.trim();
    if !trimmed.starts_with('/') {
        return (line.to_string(), None);
    }
    let body = &trimmed[1..];
    let head = body.find(char::is_whitespace).unwrap_or(body.len());
    let verb = &body[..head];
    if verb.is_empty() {
        return (line.to_string(), None);
    }
    let rest = body[head..].trim();
    let expanded = expand_alias(verb, rest, aliases);
    if let Some(error) = expanded.error {
        return (line.to_string(), Some(error));
    }
    let rebuilt = if expanded.rest.is_empty() {
        format!("/{}", expanded.verb)
    } else {
        format!("/{} {}", expanded.verb, expanded.rest)
    };
    if rebuilt == format!("/{verb} {rest}").trim_end() {
        (line.to_string(), None)
    } else {
        (rebuilt, None)
    }
}

/// The door's entry for [`expand_line`]: `{line, aliases}` → `{line, error?}`.
///
/// This is the one the composer calls on Enter, before the parser sees the line: a
/// cycle comes back as an error, and the line comes back untouched so the caller can
/// say what happened instead of sending something nobody asked for.
pub fn alias(args: &Value) -> Value {
    let line = args.get("line").and_then(Value::as_str).unwrap_or("");
    let aliases: AliasTable = args
        .get("aliases")
        .and_then(Value::as_object)
        .map(|map| {
            map.iter()
                .filter_map(|(name, expansion)| {
                    expansion.as_str().map(|value| (name.clone(), value.to_string()))
                })
                .collect()
        })
        .unwrap_or_default();
    let (line, error) = expand_line(line, &aliases);
    match error {
        Some(error) => json!({"line": line, "error": error}),
        None => json!({"line": line}),
    }
}

// ---------------------------------------------------------------------------
// Our own user modes
// ---------------------------------------------------------------------------

/// The change to send to our own user modes, or `null` when nothing moved.
///
/// `args` is `{current, wanted}`: the letters `umode_changed` says are **on**, and
/// the position the dialog's switches hold. The line is one set, `+i-t`, because the
/// wire takes a mode set and a caller that split it into two verbs would send two
/// changes nobody asked for. A switch that already stands where it was is not a
/// change, and a letter the network never gave the dialog is not ours to send.
///
/// This is the channel dialog's rule one line up (`/umode +i` is `MODE own_nick
/// +i`), with the rank of letters coming from the map: a set of user modes is
/// unordered on the wire, and the letters here name no keyhole to apply twice.
pub fn umode_change(args: &Value) -> Value {
    let current: BTreeSet<String> = args
        .get("current")
        .and_then(Value::as_array)
        .map(|letters| {
            letters
                .iter()
                .filter_map(Value::as_str)
                .map(strip_sign)
                .collect()
        })
        .unwrap_or_default();
    let mut on = String::new();
    let mut off = String::new();
    for (letter, want) in args.get("wanted").and_then(Value::as_object).into_iter().flatten() {
        let clean = strip_sign(letter);
        if clean.is_empty() {
            continue;
        }
        let wants_on = want.as_bool().unwrap_or(false);
        if wants_on && !current.contains(&clean) {
            on.push_str(&clean);
        }
        if !wants_on && current.contains(&clean) {
            off.push_str(&clean);
        }
    }
    if on.is_empty() && off.is_empty() {
        return Value::Null;
    }
    let mut line = String::new();
    if !on.is_empty() {
        line.push('+');
        line.push_str(&on);
    }
    if !off.is_empty() {
        line.push('-');
        line.push_str(&off);
    }
    Value::String(line)
}

// ---------------------------------------------------------------------------
// A DCC offer
// ---------------------------------------------------------------------------

/// One offer's text field: a non-empty string, or nothing at all.
fn text(value: Option<&Value>) -> Option<String> {
    match value.and_then(Value::as_str) {
        Some(text) if !text.is_empty() => Some(text.to_string()),
        _ => None,
    }
}

/// The window id an offer belongs to: `slug/name`, like every window (§5l).
///
/// `CLIENT_PROTOCOL.md` §4b is emphatic that an offer is **not** window state: it
/// sits *in* a window, so this reads the window the payload names and never mints
/// one. `channel` says where to draw the prompt and nothing more, and it is very
/// often `$server`, because a CTCP from a stranger creates no window at all.
pub fn dcc_window_of(payload: &Value) -> Option<String> {
    let network = text(payload.get("network"))?;
    let channel = text(payload.get("channel"))?;
    Some(format!("{network}/{channel}"))
}

/// One offer, with every field beyond the handle left as it came.
///
/// The handle, `offer_id`, is the only field both answers need, so an offer without
/// one is dropped rather than drawn as a button that cannot work.
pub fn dcc_offer_of(payload: &Value) -> Option<Value> {
    let offer_id = text(payload.get("offer_id"))?;
    Some(json!({
        "offer_id": offer_id,
        "from": text(payload.get("from")),
        "filename": text(payload.get("filename")),
        "size": match payload.get("size") {
            Some(size) if size.is_number() => size.clone(),
            _ => Value::Null,
        },
        "channel": text(payload.get("channel")),
        "network": text(payload.get("network")),
    }))
}

/// One `dcc_offer` or `dcc_offer_resolved` folded into the map of held offers.
///
/// `args` is `{state, payload}`, and the answer is the new map — keyed by the window
/// the payload names, one banner per handle. A repeat of the same offer (the
/// after-join snapshot re-pushes every held one) replaces rather than duplicates.
///
/// A resolution removes by handle whatever the reason was (`accepted`, `refused`,
/// `expired`): it is the only signal on every device, so a decision taken on a phone
/// has to take the laptop's banner down. A client that kept one after the hold
/// lapsed would offer a button whose answer is a `404 not_held`. A resolution for a
/// window (or a handle) this client never held is not news, so the map comes back
/// untouched rather than re-rendering a screen for nothing.
pub fn fold_dcc(args: &Value) -> Value {
    let state = args.get("state").cloned().unwrap_or_else(|| json!({}));
    let payload = args.get("payload").cloned().unwrap_or(Value::Null);
    let Some(window) = dcc_window_of(&payload) else {
        return state;
    };
    let mut held: Map<String, Value> = state.as_object().cloned().unwrap_or_default();
    let rows = |held: &Map<String, Value>| -> Vec<Value> {
        held.get(&window).and_then(Value::as_array).cloned().unwrap_or_default()
    };
    let without = |rows: &[Value], handle: &str| -> Vec<Value> {
        rows.iter()
            .filter(|row| row.get("offer_id").and_then(Value::as_str) != Some(handle))
            .cloned()
            .collect()
    };

    match payload.get("kind").and_then(Value::as_str) {
        Some("dcc_offer") => {
            let Some(offer) = dcc_offer_of(&payload) else {
                return Value::Object(held);
            };
            let handle = offer.get("offer_id").and_then(Value::as_str).unwrap_or("").to_string();
            let mut kept = without(&rows(&held), &handle);
            kept.push(offer);
            held.insert(window, Value::Array(kept));
            Value::Object(held)
        }
        Some("dcc_offer_resolved") => {
            let Some(handle) = text(payload.get("offer_id")) else {
                return Value::Object(held);
            };
            if !held.contains_key(&window) {
                return Value::Object(held);
            }
            let kept = without(&rows(&held), &handle);
            if kept.is_empty() {
                held.remove(&window);
            } else {
                held.insert(window, Value::Array(kept));
            }
            Value::Object(held)
        }
        _ => Value::Object(held),
    }
}

/// The cold read and the live list, one banner per handle.
///
/// `args` is `{live, cold}`, both lists of offers. The live one wins on a tie: it is
/// the same shape, and the cold answer may be a moment older than the push that
/// arrived while the request was in flight.
pub fn merge_offers(args: &Value) -> Value {
    let live = args.get("live").and_then(Value::as_array).cloned().unwrap_or_default();
    let cold = args.get("cold").and_then(Value::as_array).cloned().unwrap_or_default();
    let mut seen: BTreeSet<Option<String>> = BTreeSet::new();
    let mut out: Vec<Value> = Vec::new();
    for offer in live.iter().chain(cold.iter()) {
        let handle = offer
            .get("offer_id")
            .and_then(Value::as_str)
            .map(str::to_string);
        if !seen.insert(handle) {
            continue;
        }
        out.push(offer.clone());
    }
    Value::Array(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The table the mode dialog's tests are written against, spelled out because
    /// these tests are about the dialog and not about reading a 005 frame.
    ///
    /// The shape is the one a window carries, not the one the 005 arrives in: the
    /// fold classified the frame, so what the webview sees is
    /// `tazzina_core::isupport::Isupport` serialised — camelCase, with the four
    /// `CHANMODES` classes nested under `chanmodes`.
    fn table() -> Value {
        json!({
            "chanmodes": {
                "a": ["b", "e", "I"],
                "b": ["k"],
                "c": ["l"],
                "d": ["i", "m", "n", "s", "t"],
            },
            "prefix": {"o": "@", "h": "%", "v": "+"},
            "prefixOrder": ["o", "h", "v"],
            "chantypes": ["#"],
            "listModesQueryable": ["b"],
            "maxlist": {},
            "casemapping": "rfc1459",
        })
    }

    fn state(letters: &[&str], params: &[(&str, &str)]) -> Value {
        let params: Map<String, Value> = params
            .iter()
            .map(|(letter, value)| ((*letter).to_string(), json!(value)))
            .collect();
        json!({"letters": letters, "params": params})
    }

    /// A window as the shells hand it over: an `id`, the network's table, and the
    /// set `channel_modes_changed` last reported.
    fn window(table: Option<Value>, channel_modes: Option<Value>) -> Value {
        let mut map = Map::new();
        map.insert("id".into(), json!("azzurra/#tazzina"));
        map.insert("name".into(), json!("#tazzina"));
        map.insert("network".into(), json!("azzurra"));
        map.insert("members".into(), json!([]));
        if let Some(table) = table {
            map.insert("isupport".into(), table);
        }
        if let Some(state) = channel_modes {
            map.insert("channelModes".into(), state);
        }
        Value::Object(map)
    }

    fn rows_of(window: Value) -> Vec<Value> {
        match with_mode_rows(window).get("modeRows").cloned() {
            Some(Value::Array(rows)) => rows,
            other => panic!("no modeRows written: {other:?}"),
        }
    }

    fn letters(rows: &[Value]) -> Vec<String> {
        rows.iter()
            .map(|row| {
                let letter = row["letter"].as_str().unwrap_or("");
                let sign = if row["on"].as_bool().unwrap_or(false) { '+' } else { '-' };
                format!("{letter}{sign}")
            })
            .collect()
    }

    fn want(pairs: &[(&str, Value)]) -> Value {
        Value::Object(
            pairs
                .iter()
                .map(|(letter, value)| ((*letter).to_string(), value.clone()))
                .collect(),
        )
    }

    fn change(table: Option<Value>, before: Option<Value>, wanted: Value) -> Value {
        let mut args = Map::new();
        if let Some(table) = table {
            args.insert("isupport".into(), table);
        }
        if let Some(before) = before {
            args.insert("before".into(), before);
        }
        args.insert("wanted".into(), wanted);
        mode_change(&Value::Object(args))
    }

    // -- the mode dialog's rows ---------------------------------------------

    /// One row per letter the network has, with what the channel holds now. The
    /// letters come from the 005 the fold classified, the state from the 324.
    #[test]
    fn the_rows_are_every_letter_the_network_has_with_its_state() {
        let rows = rows_of(window(Some(table()), Some(state(&["n", "t", "k"], &[("k", "segreta")]))));
        assert_eq!(
            letters(&rows),
            ["b-", "e-", "I-", "k+", "l-", "i-", "m-", "n+", "s-", "t+"]
        );
        assert_eq!(rows[3]["kind"], json!("b"));
        assert_eq!(rows[3]["value"], json!("segreta"));
        assert_eq!(rows[7]["value"], Value::Null);
    }

    /// A dialog of guessed letters would send modes the ircd refuses, so a window
    /// whose network has not spoken gets no rows at all — and is otherwise left
    /// exactly as it came.
    #[test]
    fn before_the_network_has_spoken_there_are_no_rows() {
        let quiet = window(None, Some(state(&[], &[])));
        let walked = with_mode_rows(quiet.clone());
        assert!(walked.get("modeRows").is_none());
        assert_eq!(walked, quiet, "a window with no table keeps its shape");

        // And the answer of the whole seam on something that is not a window.
        assert_eq!(with_mode_rows(json!({"frame": {"kind": "whois"}})), json!({"frame": {"kind": "whois"}}));
    }

    /// An empty snapshot is a modeless channel, not an unknown one: every row is off
    /// and every value empty, which is exactly what `/mode #canale` would answer.
    #[test]
    fn an_empty_snapshot_is_a_modeless_channel() {
        for snapshot in [Some(state(&[], &[])), None] {
            let rows = rows_of(window(Some(table()), snapshot));
            assert!(rows.iter().all(|row| row["on"] == json!(false)));
            assert!(rows.iter().all(|row| row["value"] == Value::Null));
        }
    }

    // -- the mode line -------------------------------------------------------

    /// Saying yes to what is already on, and no to what is already off, is not a
    /// change: an empty line is not a request to send.
    #[test]
    fn toggles_that_say_what_the_channel_already_is_send_nothing() {
        let before = Some(state(&["n", "t"], &[]));
        let same = change(Some(table()), before.clone(), want(&[("n", json!(true)), ("t", json!(true))]));
        assert_eq!(same, Value::Null);
        assert_eq!(change(Some(table()), Some(state(&[], &[])), want(&[])), Value::Null);
    }

    /// Adds and removes come in the network's own order, and in two groups:
    /// `+…-…`, never interleaved. The table here is `b e I k l i m n s t`.
    #[test]
    fn adds_come_before_removes_and_letters_follow_the_table() {
        let adds = change(
            Some(table()),
            Some(state(&["n"], &[])),
            want(&[("t", json!(true)), ("i", json!(true))]),
        );
        assert_eq!(adds, json!({"modes": "+it", "params": []}));

        let removes = change(
            Some(table()),
            Some(state(&["n", "t"], &[])),
            want(&[("t", json!(false)), ("n", json!(false))]),
        );
        assert_eq!(removes, json!({"modes": "-nt", "params": []}));

        let mixed = change(
            Some(table()),
            Some(state(&["n"], &[])),
            want(&[("n", json!(true)), ("t", json!(true)), ("i", json!(false))]),
        );
        assert_eq!(mixed, json!({"modes": "+t", "params": []}));
    }

    /// A value travels for the modes that take one, and only then: `+k` and `+l`
    /// take a parameter, `+i` does not, and a key being replaced is the new value.
    #[test]
    fn the_value_travels_with_the_mode_that_takes_one() {
        let keyed = change(
            Some(table()),
            Some(state(&[], &[])),
            want(&[("k", json!("segreta")), ("i", json!(true))]),
        );
        assert_eq!(keyed, json!({"modes": "+ki", "params": ["segreta"]}));

        let limit = change(Some(table()), Some(state(&[], &[])), want(&[("l", json!("40"))]));
        assert_eq!(limit, json!({"modes": "+l", "params": ["40"]}));

        let replaced = change(
            Some(table()),
            Some(state(&["k"], &[("k", "vecchia")])),
            want(&[("k", json!("nuova"))]),
        );
        assert_eq!(replaced, json!({"modes": "+k", "params": ["nuova"]}));
    }

    /// `-l` never carries the limit it clears; `-k` carries the key it removes.
    #[test]
    fn the_limit_is_dropped_without_its_value_and_the_key_with_it() {
        let limit = change(
            Some(table()),
            Some(state(&["l"], &[("l", "40")])),
            want(&[("l", json!(false))]),
        );
        assert_eq!(limit, json!({"modes": "-l", "params": []}));

        let key = change(
            Some(table()),
            Some(state(&["k"], &[("k", "segreta")])),
            want(&[("k", json!(false))]),
        );
        assert_eq!(key, json!({"modes": "-k", "params": ["segreta"]}));
    }

    /// A ban is cleared by removing its entry, not by `-b`: the mode is a list, and a
    /// `-b` with a mask would add a second rule about the same mask.
    #[test]
    fn a_list_mask_is_never_sent_as_a_mode_removal() {
        assert_eq!(
            change(Some(table()), Some(state(&["b"], &[])), want(&[("b", json!(false))])),
            json!({"modes": "-b", "params": []})
        );
    }

    /// A value typed for a mode that does not take one is not sent as a flag: the
    /// server would read it as the next letter's argument.
    #[test]
    fn a_value_typed_for_a_switch_is_ignored() {
        assert_eq!(
            change(Some(table()), Some(state(&[], &[])), want(&[("i", json!("ciao"))])),
            Value::Null
        );
    }

    // -- a reply -------------------------------------------------------------

    fn said(body: &str, author: &str, kind: &str, plain: Option<&str>) -> Value {
        match plain {
            Some(plain) => json!({"author": author, "body": body, "kind": kind, "plain": plain}),
            None => json!({"author": author, "body": body, "kind": kind}),
        }
    }

    /// The head names the nick and the tail closes the quote with its own spaces, so
    /// the answer is typed straight after the caret.
    #[test]
    fn a_quote_heads_with_the_nick_and_closes_with_the_tail() {
        let quoted = quote(&said("ciao", "pippo", "message", None));
        let quoted = quoted.as_str().expect("a quote");
        assert_eq!(quoted, "<pippo> ciao << ");
        assert!(quoted.ends_with(REPLY_QUOTE_TAIL));
    }

    /// The body is cut at the limit in code points, and the nick is outside the
    /// count: it is not what overflows.
    #[test]
    fn a_long_body_is_cut_at_the_limit_past_the_head() {
        let long = "a".repeat(REPLY_QUOTE_BODY_LIMIT + 10);
        assert_eq!(
            quote(&said(&long, "pippo", "message", None)),
            json!(format!("<pippo> {}{REPLY_QUOTE_TAIL}", "a".repeat(REPLY_QUOTE_BODY_LIMIT) + "..."))
        );
        // Exactly at the limit is not cut.
        let exact = "b".repeat(REPLY_QUOTE_BODY_LIMIT);
        assert_eq!(
            quote(&said(&exact, "pippo", "message", None)),
            json!(format!("<pippo> {exact}{REPLY_QUOTE_TAIL}"))
        );
    }

    /// Code points, not UTF-16 units and not bytes: a 16-bit slice would split a
    /// surrogate pair in half and put half a character on the wire.
    #[test]
    fn the_cut_counts_characters_not_bytes() {
        let emoji = "😀".repeat(REPLY_QUOTE_BODY_LIMIT + 1);
        let quoted = quote(&said(&emoji, "pippo", "message", None));
        let quoted = quoted.as_str().expect("a quote").to_string();
        assert_eq!(
            quoted,
            format!("<pippo> {}{REPLY_QUOTE_TAIL}", "😀".repeat(REPLY_QUOTE_BODY_LIMIT) + "...")
        );
        assert!(!quoted.contains('\u{FFFD}'), "no character was cut in half");
    }

    /// A system line is this client's own sentence and an empty body is nothing at
    /// all: the menu entry is offered only where it means something.
    #[test]
    fn a_system_line_and_an_empty_body_have_nothing_to_quote() {
        assert_eq!(quote(&said("è entrato", "", "system", None)), Value::Null);
        assert_eq!(quote(&said("   ", "pippo", "message", None)), Value::Null);
    }

    /// A quote is words: the control bytes somebody's client sent are not part of
    /// what a human read, and they must not land in the reader's own line.
    #[test]
    fn a_quote_takes_the_plain_text_and_not_the_control_bytes() {
        assert_eq!(
            quote(&said(
                "\u{2}forte\u{2} e \u{3}4rosso",
                "pippo",
                "message",
                Some("forte e rosso")
            )),
            json!(format!("<pippo> forte e rosso{REPLY_QUOTE_TAIL}"))
        );
    }

    /// A row with no author gets no invented head.
    #[test]
    fn a_row_with_no_author_has_no_head() {
        assert_eq!(
            quote(&said("nota", "", "message", None)),
            json!(format!("nota{REPLY_QUOTE_TAIL}"))
        );
    }

    fn first() -> String {
        quote(&said("primo", "pippo", "message", None)).as_str().unwrap().to_string()
    }

    fn second() -> String {
        quote(&said("secondo", "pluto", "message", None)).as_str().unwrap().to_string()
    }

    /// An empty draft becomes the quote alone — and whitespace is an empty draft,
    /// because nobody typed anything.
    #[test]
    fn an_empty_draft_is_filled_with_the_quote_alone() {
        assert_eq!(append_quote("", &first()), first());
        assert_eq!(append_quote("   ", &first()), first());
    }

    /// A drafted answer is kept exactly, with the quote after it.
    #[test]
    fn a_drafted_answer_is_appended_to_untouched() {
        assert_eq!(append_quote("risposta", &first()), format!("risposta {}", first()));
    }

    /// Two replies in a row read in sequence: the previous marker is taken back, so
    /// the line does not carry two of them.
    #[test]
    fn a_second_reply_sheds_the_previous_marker() {
        assert_eq!(append_quote(&first(), &second()), format!("<pippo> primo {}", second()));
    }

    /// The shedding rule is for a draft that is nothing but a quote chain: text a
    /// human wrote in front of it makes the marker part of their sentence.
    #[test]
    fn a_quote_behind_the_reader_s_own_words_keeps_its_marker() {
        assert_eq!(
            append_quote(&format!("guarda {}", first()), &second()),
            format!("guarda {}{}", first(), second())
        );
    }

    /// Once the reader has typed past the marker it stays: their line is theirs.
    #[test]
    fn a_quote_the_reader_has_answered_keeps_its_marker() {
        let typed = format!("{}la mia risposta", first());
        assert_eq!(append_quote(&typed, &second()), format!("{typed} {}", second()));
    }

    /// `shift <<` ends with the marker but has no nick head: prose, not a quote to
    /// take back.
    #[test]
    fn prose_ending_in_the_marker_is_not_taken_for_a_quote() {
        assert_eq!(append_quote("shift <<", &second()), format!("shift << {}", second()));
        // And a nick head with neither bracket is not a head either.
        assert_eq!(
            append_quote("pippo ciao <<", &second()),
            format!("pippo ciao << {}", second())
        );
    }

    // -- an alias ------------------------------------------------------------

    fn table_of(pairs: &[(&str, &str)]) -> AliasTable {
        pairs
            .iter()
            .map(|(name, expansion)| ((*name).to_string(), (*expansion).to_string()))
            .collect()
    }

    /// A template with no placeholder appends the rest — and no rest means no
    /// trailing space, so `/w` on its own stays one word.
    #[test]
    fn a_template_with_no_placeholder_appends_the_rest() {
        assert_eq!(substitute_alias("whois", "pippo"), "whois pippo");
        assert_eq!(substitute_alias("whois", ""), "whois");
    }

    /// The three placeholder forms, which is why the placeholder form must not
    /// append: `$1 $1` would otherwise repeat the reader's line once more.
    #[test]
    fn the_placeholders_take_a_position_a_tail_and_the_raw_rest() {
        assert_eq!(substitute_alias("whois $1 $1", "pippo pluto"), "whois pippo pippo");
        assert_eq!(substitute_alias("msg $2-", "a b c  d"), "msg b c d");
        assert_eq!(substitute_alias("kick $2 $1-", "a b c  d"), "kick b a b c d");
        // `$*` keeps the reader's own spacing; `$1-` collapses it.
        assert_eq!(
            substitute_alias("msg $*", "pippo   ciao  a tutti"),
            "msg pippo   ciao  a tutti"
        );
        // A missing argument is empty, not the literal `$2`.
        assert_eq!(substitute_alias("mode $2", "solo"), "mode ");
    }

    /// A chain is walked until the head verb is not an alias any more.
    #[test]
    fn an_alias_chain_stops_at_the_first_verb_that_is_not_an_alias() {
        let expanded = expand_alias("wii", "pippo", &table_of(&[("w", "whois"), ("wi", "w"), ("wii", "wi")]));
        assert_eq!(
            expanded,
            Expansion { verb: "whois".into(), rest: "pippo".into(), error: None }
        );
    }

    /// The head verb is matched without regard to case, and a stored expansion may
    /// carry the slash a human typed.
    #[test]
    fn an_alias_is_case_insensitive_and_tolerates_a_leading_slash() {
        assert_eq!(
            expand_alias("W", "pippo", &table_of(&[("w", "/whois")])),
            Expansion { verb: "whois".into(), rest: "pippo".into(), error: None }
        );
    }

    /// An alias that expands into itself names the chain instead of looping: the
    /// reader can see what they wrote and fix it.
    #[test]
    fn an_alias_that_expands_into_itself_names_the_chain() {
        let looped = expand_alias("a", "", &table_of(&[("a", "a")]));
        let error = looped.error.expect("a cycle is an error");
        assert!(error.contains("too deep"), "{error}");
        assert!(error.contains("a →"), "{error}");
    }

    /// A chain one longer than the cap gives up: each definition is legal on its
    /// own, and no definition is a cycle.
    #[test]
    fn a_chain_longer_than_the_cap_gives_up() {
        let mut chain = AliasTable::new();
        for index in 0..=MAX_ALIAS_DEPTH {
            chain.insert(format!("a{index}"), format!("a{}", index + 1));
        }
        let expanded = expand_alias("a0", "", &chain);
        assert!(expanded.error.is_some());
    }

    /// A verb the map has never heard of comes back exactly as it went in.
    #[test]
    fn an_unknown_verb_is_left_exactly_as_it_was() {
        assert_eq!(
            expand_alias("whois", "pippo", &AliasTable::new()),
            Expansion { verb: "whois".into(), rest: "pippo".into(), error: None }
        );
    }

    /// A command is expanded and text is left alone: a message that happens to start
    /// with a word is a message.
    #[test]
    fn a_command_is_expanded_and_text_is_left_alone() {
        let table_of_aliases = json!({"w": "whois", "ciao": "msg $1 buongiorno"});
        assert_eq!(alias(&json!({"line": "/w pippo", "aliases": table_of_aliases})), json!({"line": "/whois pippo"}));
        assert_eq!(
            alias(&json!({"line": "/ciao pippo", "aliases": {"ciao": "msg $1 buongiorno"}})),
            json!({"line": "/msg pippo buongiorno"})
        );
        assert_eq!(
            alias(&json!({"line": "w pippo", "aliases": {"w": "whois"}})),
            json!({"line": "w pippo"})
        );
    }

    /// A line that expands to itself is handed back as it was typed, whitespace and
    /// all: the caller keeps the string, not a rebuilt copy of it.
    #[test]
    fn a_line_that_expands_to_itself_keeps_its_spacing() {
        assert_eq!(alias(&json!({"line": "/whois", "aliases": {}})), json!({"line": "/whois"}));
        assert_eq!(
            alias(&json!({"line": "/whois  pippo ", "aliases": {}})),
            json!({"line": "/whois  pippo "})
        );
    }

    /// A cycle is reported instead of sending something, and the reader's own line
    /// comes back untouched so the caller can say what happened.
    #[test]
    fn a_cycle_is_reported_instead_of_sent() {
        let refused = alias(&json!({"line": "/a", "aliases": {"a": "a"}}));
        assert!(refused["error"].as_str().unwrap_or("").contains("too deep"));
        assert_eq!(refused["line"], json!("/a"));
    }

    // -- our own user modes --------------------------------------------------

    fn umode(current: Value, wanted: Value) -> Value {
        umode_change(&json!({"current": current, "wanted": wanted}))
    }

    /// Saying yes to what is already on, and no to what the network never gave, is
    /// not a change.
    #[test]
    fn a_user_mode_set_that_says_what_it_already_is_sends_nothing() {
        assert_eq!(umode(json!(["i"]), json!({"i": true})), Value::Null);
        assert_eq!(umode(json!([]), json!({})), Value::Null);
    }

    /// Adds and removes travel as one set, never as two verbs.
    #[test]
    fn a_user_mode_change_is_one_set() {
        assert_eq!(umode(json!(["w"]), json!({"i": true, "w": false})), json!("+i-w"));
    }

    /// One group is enough when only one direction moved.
    #[test]
    fn a_user_mode_change_with_one_direction_carries_one_group() {
        assert_eq!(umode(json!([]), json!({"i": true})), json!("+i"));
        assert_eq!(umode(json!(["i"]), json!({"i": false})), json!("-i"));
    }

    /// A letter the switch was never given is not ours to send.
    #[test]
    fn a_user_mode_letter_the_network_never_gave_is_ignored() {
        assert_eq!(umode(json!(["i"]), json!({"i": true, "w": false})), Value::Null);
    }

    // -- a DCC offer ---------------------------------------------------------

    fn offer(over: Value) -> Value {
        let mut base = json!({
            "kind": "dcc_offer",
            "network": "azzurra",
            "channel": "$server",
            "offer_id": "n4xk",
            "from": "alice",
            "filename": "holiday.jpg",
            "size": 12_345,
        });
        if let (Some(base), Some(over)) = (base.as_object_mut(), over.as_object()) {
            for (key, value) in over {
                base.insert(key.clone(), value.clone());
            }
        }
        base
    }

    fn no_offers() -> Value {
        json!({})
    }

    /// An offer belongs to the window the payload names, and never to a new one.
    #[test]
    fn an_offer_belongs_to_the_window_the_payload_names() {
        assert_eq!(dcc_window_of(&offer(json!({}))), Some("azzurra/$server".into()));
        assert_eq!(
            dcc_window_of(&offer(json!({"channel": "#tazzina"}))),
            Some("azzurra/#tazzina".into())
        );
    }

    /// A frame that does not say where to draw has no window, and a drawing with no
    /// window is a banner nobody can answer.
    #[test]
    fn a_frame_with_no_place_to_draw_answers_no_window() {
        assert_eq!(dcc_window_of(&offer(json!({"channel": null}))), None);
        assert_eq!(dcc_window_of(&offer(json!({"network": ""}))), None);
    }

    /// An offer is filed under its window.
    #[test]
    fn an_offer_is_filed_under_its_window() {
        let state = fold_dcc(&json!({"state": no_offers(), "payload": offer(json!({}))}));
        let held = state["azzurra/$server"].as_array().expect("one banner");
        assert_eq!(held.len(), 1);
        assert_eq!(held[0]["offer_id"], json!("n4xk"));
        assert_eq!(held[0]["from"], json!("alice"));
    }

    /// The after-join snapshot re-pushes every held offer as the same payload: one
    /// banner per handle, not two.
    #[test]
    fn a_repeated_handle_replaces_instead_of_doubling() {
        let once = fold_dcc(&json!({"state": no_offers(), "payload": offer(json!({}))}));
        let twice = fold_dcc(&json!({"state": once, "payload": offer(json!({}))}));
        assert_eq!(twice["azzurra/$server"].as_array().map(Vec::len), Some(1));
    }

    /// A resolution takes the banner down whatever the reason was: it is the only
    /// signal on every device.
    #[test]
    fn a_resolved_offer_is_taken_down_whatever_the_reason() {
        let with_one = fold_dcc(&json!({"state": no_offers(), "payload": offer(json!({}))}));
        for resolution in ["accepted", "refused", "expired"] {
            let after = fold_dcc(&json!({
                "state": with_one,
                "payload": {
                    "kind": "dcc_offer_resolved",
                    "network": "azzurra",
                    "channel": "$server",
                    "offer_id": "n4xk",
                    "resolution": resolution,
                },
            }));
            assert!(after.get("azzurra/$server").is_none(), "{resolution}");
        }
    }

    /// One window resolving is not every window resolving.
    #[test]
    fn another_window_is_left_alone_when_one_resolves() {
        let both = fold_dcc(&json!({
            "state": fold_dcc(&json!({"state": no_offers(), "payload": offer(json!({}))})),
            "payload": offer(json!({"channel": "#tazzina", "offer_id": "b7"})),
        }));
        let after = fold_dcc(&json!({
            "state": both,
            "payload": {
                "kind": "dcc_offer_resolved",
                "network": "azzurra",
                "channel": "#tazzina",
                "offer_id": "b7",
            },
        }));
        assert!(after.get("azzurra/#tazzina").is_none());
        assert_eq!(after["azzurra/$server"].as_array().map(Vec::len), Some(1));
    }

    /// A button that cannot answer is not a banner: no handle, no offer.
    #[test]
    fn an_offer_with_no_handle_is_dropped() {
        for missing in [json!({"offer_id": null}), json!({"offer_id": ""})] {
            let state = fold_dcc(&json!({"state": no_offers(), "payload": offer(missing)}));
            assert_eq!(state, no_offers());
        }
    }

    /// A kind this fold was not asked about changes nothing.
    #[test]
    fn a_kind_the_fold_was_not_asked_about_changes_nothing() {
        let state = fold_dcc(&json!({
            "state": no_offers(),
            "payload": offer(json!({"kind": "dcc_offer_resolved"})),
        }));
        assert_eq!(state, no_offers());
    }

    /// One banner per handle, and the live push wins a tie: the cold answer may be a
    /// moment older than what arrived while it was in flight.
    #[test]
    fn one_banner_per_handle_with_the_live_one_winning() {
        let merged = merge_offers(&json!({
            "live": [{"offer_id": "a", "from": "alice"}],
            "cold": [
                {"offer_id": "a", "from": "alice (vecchio)"},
                {"offer_id": "b", "from": "bob"},
            ],
        }));
        let rows: Vec<String> = merged
            .as_array()
            .expect("a list")
            .iter()
            .map(|row| format!("{}:{}", row["offer_id"].as_str().unwrap_or(""), row["from"].as_str().unwrap_or("")))
            .collect();
        assert_eq!(rows, ["a:alice", "b:bob"]);
    }

    /// With nothing live, the cold list is the answer.
    #[test]
    fn with_nothing_live_the_cold_list_is_the_answer() {
        let cold = json!([{"offer_id": "b"}]);
        assert_eq!(merge_offers(&json!({"live": [], "cold": cold})), cold);
    }
}
