//! What a network says it can do, as `isupport_changed` reports it.
//!
//! grappa parses the 005 RPL_ISUPPORT tokens server-side and pushes the **typed** facts,
//! never the raw token bag: which mode letters exist, which of them are membership modes
//! and with which sigil, which take a parameter, which lists can be queried. That is why
//! this module holds a table and not a parser — the parsing happened upstream.
//!
//! It matters because everything a client used to hard-code is a property of the ircd,
//! not of IRC: the rank order (`~ & @ % +` on a PREFIX-rich network, `@ % +` on a plain
//! one), whether `+t` is a flag or needs a value, and whether a ban list can be asked for
//! at all.
//!
//! The serialised names are **camelCase** on purpose: the UI read this table as
//! `prefixOrder` while the fold lived in TypeScript, and the fold moving here must not
//! rename a field under the components that draw it.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// The widest rank order tazzina knows, senior first.
///
/// The fallback, not the truth: a network that advertises `PREFIX` narrows and orders
/// this by itself, and this list is what a window ranks with before the 005 arrives —
/// wide enough to place a founder on a network that has one, so a `~` never reads as a
/// plain member in the meantime.
pub const DEFAULT_RANKS: [&str; 5] = ["~", "&", "@", "%", "+"];

/// The four classes of channel mode (`CHANMODES=A,B,C,D`), each a list of letters.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Chanmodes {
    /// Type A: the list modes (`b`, `e`, `I`), always with a parameter.
    pub a: Vec<String>,
    /// Type B: always with a parameter (`k`).
    pub b: Vec<String>,
    /// Type C: a parameter only when being set (`l`).
    pub c: Vec<String>,
    /// Type D: never a parameter (`i`, `m`, `n`, …).
    pub d: Vec<String>,
}

/// The table, once the payload turned out to be one.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Isupport {
    pub chanmodes: Chanmodes,
    /// Membership mode letter → the sigil that prefixes the nick.
    pub prefix: BTreeMap<String, String>,
    /// The same token's mode letters, **highest rank first**. The map above has no
    /// order, so rank is a second projection and not something a reader can recover
    /// from the table beside it.
    pub prefix_order: Vec<String>,
    /// The sigils that open a channel name on this network.
    pub chantypes: Vec<String>,
    /// The type-A letters the server knows how to answer a list query for.
    pub list_modes_queryable: Vec<String>,
    pub maxlist: BTreeMap<String, u32>,
    /// `None` means «not advertised», which every reader must read as «do not enforce».
    pub nicklen: Option<u32>,
    pub channellen: Option<u32>,
    pub topiclen: Option<u32>,
    pub casemapping: String,
    /// The per-frame budget base, and `None` when the server predates the field: an
    /// absent ceiling is not a ceiling of zero.
    pub frame_budget_base: Option<u32>,
    /// The 005 `NETWORK=` token, when the network advertises one.
    pub network: Option<String>,
}

fn strings(value: Option<&Value>) -> Option<Vec<String>> {
    let entries = value?.as_array()?;
    entries
        .iter()
        .map(|entry| entry.as_str().map(str::to_string))
        .collect()
}

fn number(value: Option<&Value>) -> Option<u32> {
    value?.as_u64().and_then(|number| u32::try_from(number).ok())
}

/// The payload narrowed to a table, or `None` when it is not one.
///
/// Strict on purpose, and strict about **shape** rather than about missing keys: a frame
/// that is there and wrong must be dropped, not half-read — a guessed `PREFIX` would rank
/// every member of a network the client only thinks it knows. The two fields the wire
/// nullable-guarantees (`network`, `frame_budget_base`) are the only ones allowed to be
/// absent.
pub fn fold(payload: &Value) -> Option<Isupport> {
    let chanmodes = Chanmodes {
        a: strings(payload.get("chanmodes_a"))?,
        b: strings(payload.get("chanmodes_b"))?,
        c: strings(payload.get("chanmodes_c"))?,
        d: strings(payload.get("chanmodes_d"))?,
    };

    let raw_prefix = payload.get("prefix")?;
    let raw_prefix = raw_prefix.as_object()?;
    let mut prefix = BTreeMap::new();
    for (letter, sigil) in raw_prefix {
        prefix.insert(letter.clone(), sigil.as_str()?.to_string());
    }

    let prefix_order = strings(payload.get("prefix_order"))?;
    let chantypes = strings(payload.get("chantypes"))?;
    let list_modes_queryable = strings(payload.get("list_modes_queryable"))?;
    // A rank order that names a letter the map does not carry is a table nobody can
    // read: drop it instead of skipping the gap silently.
    for letter in &prefix_order {
        if !prefix.contains_key(letter) {
            return None;
        }
    }

    let mut maxlist = BTreeMap::new();
    if let Some(raw) = payload.get("maxlist") {
        if !raw.is_null() {
            for (letter, cap) in raw.as_object()? {
                let cap = cap.as_u64()?;
                maxlist.insert(letter.clone(), u32::try_from(cap).ok()?);
            }
        }
    }

    Some(Isupport {
        chanmodes,
        prefix,
        prefix_order,
        chantypes,
        list_modes_queryable,
        maxlist,
        nicklen: number(payload.get("nicklen")),
        channellen: number(payload.get("channellen")),
        topiclen: number(payload.get("topiclen")),
        casemapping: payload
            .get("casemapping")
            .and_then(Value::as_str)
            .unwrap_or("ascii")
            .to_string(),
        frame_budget_base: number(payload.get("frame_budget_base")),
        network: payload
            .get("network")
            .and_then(Value::as_str)
            .map(str::to_string),
    })
}

/// A name folded the way the network folds it (`casemapping`, RFC 1459 §2.2).
///
/// `rfc1459` is what most ircds advertise: `[]\\~` fold to `{}|^` on top of the ASCII
/// case fold, so two spellings are one person. `ascii` folds nothing else, and a table this
/// client has not been handed folds ASCII — which is exactly what the wire does to a topic
/// (`event::fold`), and is the answer that invents nothing.
pub fn fold_by(name: &str, casemapping: &str) -> String {
    // The value a 005 publishes is `strict-rfc1459`; the reversed spelling is accepted
    // because this file wrote it that way for a while, and a network that publishes one
    // must not be folded as if it had published the other.
    let rfc = matches!(casemapping, "rfc1459" | "strict-rfc1459" | "rfc1459-strict");
    let tilde = casemapping == "rfc1459";
    let mut out = String::with_capacity(name.len());
    for character in name.chars() {
        let lower = character.to_ascii_lowercase();
        let folded = match lower {
            '[' if rfc => '{',
            ']' if rfc => '}',
            '\\' if rfc => '|',
            '~' if tilde => '^',
            _ => lower,
        };
        out.push(folded);
    }
    out
}

/// Whether two names are the same name on a network that folds with `casemapping`.
pub fn same_in(name: &str, other: &str, casemapping: &str) -> bool {
    fold_by(name, casemapping) == fold_by(other, casemapping)
}

/// The membership sigils, highest rank first.
///
/// An advertised network answers its own order; one that has not spoken yet answers
/// [`DEFAULT_RANKS`], so a window is never unranked.
pub fn ranks_of(table: Option<&Isupport>) -> Vec<String> {
    let Some(table) = table else {
        return DEFAULT_RANKS.iter().map(|rank| rank.to_string()).collect();
    };
    let ranks: Vec<String> = table
        .prefix_order
        .iter()
        .filter_map(|letter| table.prefix.get(letter))
        .filter(|sigil| !sigil.is_empty())
        .cloned()
        .collect();
    if ranks.is_empty() {
        DEFAULT_RANKS.iter().map(|rank| rank.to_string()).collect()
    } else {
        ranks
    }
}

/// The highest sigil in `modes`, by the network's own order.
pub fn prefix_in(modes: &[String], ranks: &[String]) -> String {
    for rank in ranks {
        if modes.iter().any(|mode| mode == rank) {
            return rank.clone();
        }
    }
    String::new()
}

/// The mode letter that grants a sigil, e.g. `@` → `o`.
pub fn mode_of_sigil(table: Option<&Isupport>, sigil: &str) -> Option<String> {
    let table = table?;
    table
        .prefix
        .iter()
        .find(|(_, candidate)| *candidate == sigil)
        .map(|(letter, _)| letter.clone())
}

/// Every channel mode this network has, by kind.
///
/// The letters a MODE dialog may offer, and the class that says how many parameters each
/// takes: `a` a parameter both ways, `b` and `c` a parameter when set, `d` never.
/// Membership modes are deliberately NOT here — they are in `prefix`, because setting
/// them takes a nick and not a value.
pub fn channel_modes(table: Option<&Isupport>) -> Vec<(String, &'static str)> {
    let Some(table) = table else {
        return Vec::new();
    };
    let mut rows = Vec::new();
    for (kind, letters) in [
        ("a", &table.chanmodes.a),
        ("b", &table.chanmodes.b),
        ("c", &table.chanmodes.c),
        ("d", &table.chanmodes.d),
    ] {
        for letter in letters {
            rows.push((letter.clone(), kind));
        }
    }
    rows
}

/// Whether a mode takes a value when being set — the question a MODE dialog asks per
/// letter.
pub fn takes_argument(table: Option<&Isupport>, letter: &str) -> bool {
    let Some(table) = table else {
        return false;
    };
    ["a", "b", "c"].iter().any(|kind| {
        let letters = match *kind {
            "a" => &table.chanmodes.a,
            "b" => &table.chanmodes.b,
            _ => &table.chanmodes.c,
        };
        letters.iter().any(|known| known == letter)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// The payload `Wire.isupport_changed/3` renders for a PREFIX-rich network.
    fn payload(over: Value) -> Value {
        let mut base = json!({
            "kind": "isupport_changed",
            "network_id": 7,
            "chanmodes_a": ["b", "e", "I"],
            "chanmodes_b": ["k"],
            "chanmodes_c": ["l"],
            "chanmodes_d": ["i", "m", "n", "s", "t"],
            "list_modes_queryable": ["b", "e", "I"],
            "prefix": { "q": "~", "a": "&", "o": "@", "h": "%", "v": "+" },
            "prefix_order": ["q", "a", "o", "h", "v"],
            "chantypes": ["#", "&"],
            "casemapping": "ascii",
            "maxlist": { "b": 100 },
            "nicklen": 30,
            "channellen": 50,
            "topiclen": 300,
            "network": "Azzurra",
            "frame_budget_base": 400,
        });
        if let (Some(target), Some(from)) = (base.as_object_mut(), over.as_object()) {
            for (key, value) in from {
                target.insert(key.clone(), value.clone());
            }
        }
        base
    }

    #[test]
    fn reads_the_whole_table_off_the_payload() {
        let table = fold(&payload(json!({}))).expect("a table");
        assert_eq!(table.prefix.get("o").map(String::as_str), Some("@"));
        assert_eq!(table.prefix_order, ["q", "a", "o", "h", "v"]);
        assert!(table.chanmodes.d.contains(&"t".to_string()));
        assert_eq!(table.nicklen, Some(30));
        assert_eq!(table.frame_budget_base, Some(400));
        assert_eq!(table.network.as_deref(), Some("Azzurra"));
    }

    #[test]
    fn an_absent_length_is_not_advertised_never_zero() {
        let table = fold(&payload(json!({
            "nicklen": null, "channellen": null, "topiclen": null
        })))
        .expect("a table");
        assert_eq!(table.nicklen, None);
        assert_eq!(table.channellen, None);
        assert_eq!(table.topiclen, None);
    }

    #[test]
    fn half_a_table_is_worse_than_none() {
        // A guessed PREFIX would rank every member of a network the client only thinks
        // it knows, so a frame that is there and wrong is dropped whole.
        for broken in [
            json!({ "prefix_order": null }),
            json!({ "chanmodes_a": "b" }),
            json!({ "chanmodes_b": ["k", 3] }),
            json!({ "prefix": { "o": 4 } }),
            json!({ "maxlist": { "b": "100" } }),
            json!({ "prefix": null }),
        ] {
            assert!(fold(&payload(broken.clone())).is_none(), "{broken}");
        }
    }

    #[test]
    fn a_rank_order_that_names_a_missing_letter_is_refused() {
        // `prefix_order` naming a letter the map does not carry is a table nobody can
        // read: skipping the gap silently would rank by an order that is half known.
        assert!(fold(&payload(json!({ "prefix_order": ["q", "z"] }))).is_none());
    }

    /// RFC 1459 §2.2: `[]\~` are the upper case of `{}|^`, and `rfc1459-strict` leaves the
    /// tilde out. `ascii` folds nothing but the letters.
    #[test]
    fn a_strict_network_still_folds_its_brackets() {
        // The value the 005 publishes is `strict-rfc1459`, and the strict variant leaves
        // out the tilde alone: a client that read the spelling backwards folded it as
        // ASCII and split `anna[` from `anna{` on a network that says they are one person.
        assert!(same_in("anna[", "anna{", "strict-rfc1459"));
        assert!(same_in("anna]", "anna}", "strict-rfc1459"));
        assert!(same_in("anna\\", "anna|", "strict-rfc1459"));
        assert!(!same_in("anna~", "anna^", "strict-rfc1459"), "the tilde is what strict drops");
        assert!(same_in("anna~", "anna^", "rfc1459"));
        assert!(!same_in("anna[", "anna{", "ascii"));
    }

    #[test]
    fn a_name_folds_the_way_the_network_says_it_does() {
        assert!(same_in("Anna[1]", "anna{1}", "rfc1459"));
        assert!(same_in("a\\b", "A|b", "rfc1459"));
        assert!(same_in("a~b", "a^b", "rfc1459"));
        // Strict keeps the tilde, and `ascii` keeps all four.
        assert!(!same_in("a~b", "a^b", "rfc1459-strict"));
        assert!(!same_in("Anna[1]", "anna{1}", "ascii"));
        assert!(same_in("Anna[1]", "anna[1]", "ascii"));
    }

    #[test]
    fn a_missing_casemapping_defaults_and_a_missing_network_is_null() {
        let table = fold(&payload(json!({ "casemapping": "rfc1459", "network": null })))
            .expect("a table");
        assert_eq!(table.casemapping, "rfc1459");
        assert_eq!(table.network, None);
        let table = fold(&payload(json!({ "casemapping": 4 }))).expect("a table");
        assert_eq!(table.casemapping, "ascii");
    }

    #[test]
    fn the_ranks_are_the_networks_own_order_and_the_default_before_any_005() {
        let table = fold(&payload(json!({}))).expect("a table");
        assert_eq!(ranks_of(Some(&table)), ["~", "&", "@", "%", "+"]);
        // A plain network narrows it: three ranks, not five.
        let plain = fold(&payload(json!({
            "prefix": { "o": "@", "v": "+" },
            "prefix_order": ["o", "v"],
        })))
        .expect("a table");
        assert_eq!(ranks_of(Some(&plain)), ["@", "+"]);
        // And before any 005 a window is never unranked.
        assert_eq!(ranks_of(None), ["~", "&", "@", "%", "+"]);
    }

    #[test]
    fn the_most_senior_sigil_a_nick_holds_wins() {
        let table = fold(&payload(json!({}))).expect("a table");
        let ranks = ranks_of(Some(&table));
        assert_eq!(prefix_in(&["+".into(), "@".into()], &ranks), "@");
        assert_eq!(prefix_in(&["%".into(), "+".into()], &ranks), "%");
        // Nothing held, and modes outside the set, both answer nothing rather than a
        // guess.
        assert_eq!(prefix_in(&[], &ranks), "");
        assert_eq!(prefix_in(&["!".into()], &ranks), "");
    }

    #[test]
    fn a_sigil_turns_back_into_the_letter_that_grants_it() {
        let table = fold(&payload(json!({}))).expect("a table");
        assert_eq!(mode_of_sigil(Some(&table), "@").as_deref(), Some("o"));
        assert_eq!(mode_of_sigil(Some(&table), "~").as_deref(), Some("q"));
        assert_eq!(mode_of_sigil(Some(&table), "!"), None);
        assert_eq!(mode_of_sigil(None, "@"), None);
    }

    #[test]
    fn the_channel_modes_come_by_kind_and_say_which_take_a_value() {
        let table = fold(&payload(json!({}))).expect("a table");
        let rows = channel_modes(Some(&table));
        assert_eq!(rows[0], ("b".to_string(), "a"));
        assert!(rows.contains(&("k".to_string(), "b")));
        assert!(rows.contains(&("l".to_string(), "c")));
        assert!(rows.contains(&("t".to_string(), "d")));
        // `t` is a flag; `b` and `k` take a value; `l` takes one only when being set,
        // which the dialog still has to offer a box for.
        assert!(!takes_argument(Some(&table), "t"));
        assert!(takes_argument(Some(&table), "b"));
        assert!(takes_argument(Some(&table), "k"));
        assert!(takes_argument(Some(&table), "l"));
        // Membership modes are not here: setting them takes a nick, not a value.
        assert!(!takes_argument(Some(&table), "o"));
    }

    #[test]
    fn nothing_is_offered_before_the_network_has_spoken() {
        assert!(channel_modes(None).is_empty());
        assert!(!takes_argument(None, "b"));
    }
}
