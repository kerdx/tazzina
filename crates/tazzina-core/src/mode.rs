//! A channel's modes, read and written.
//!
//! The two halves are different questions with the same answer for table: what the
//! channel **has** (a letter list plus the value each letter carries), and what a change
//! from that state means on the wire (`+im-kl key`). Both need the network's own table,
//! because `+i` is a flag on one ircd and `+t` needs a value on another — guessing here
//! sends modes the server refuses.
//!
//! Membership modes are deliberately absent: setting one takes a person, not a value, and
//! that is the grants' own door (`/op`, `/voice`, …).

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::isupport::{self, Isupport};

/// A channel's mode set: the letters it holds, and the value each carries.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ModeState {
    pub letters: Vec<String>,
    /// A letter with no value maps to `None` — an empty string here would be a value the
    /// server never sent.
    pub params: BTreeMap<String, Option<String>>,
}

/// One row of a MODE dialog: the letter, its class, whether it is on, and its value.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ModeRow {
    pub letter: String,
    pub kind: String,
    /// What the channel holds now.
    pub on: bool,
    /// The value it carries, when it carries one.
    pub value: Option<String>,
}

/// One toggle as a dialog holds it: on or off, with the typed value when it takes one.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Want {
    Flag(bool),
    Value(String),
}

/// The `MODE` line a change becomes, or `None` when nothing changed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ModeChange {
    /// `+im-kl`, adds before removes.
    pub modes: String,
    /// The values, in the order the letters named them.
    pub params: Vec<String>,
}

/// One row per channel mode this network has, with its current state.
///
/// Before the 005 the table is empty and so is this list: a dialog of guessed letters is
/// worse than no dialog, because every toggle in it is a mode the network may not have.
pub fn rows(table: Option<&Isupport>, state: Option<&ModeState>) -> Vec<ModeRow> {
    isupport::channel_modes(table)
        .into_iter()
        .map(|(letter, kind)| ModeRow {
            on: state.is_some_and(|state| state.letters.contains(&letter)),
            value: state
                .and_then(|state| state.params.get(&letter))
                .and_then(|value| value.clone()),
            letter,
            kind: kind.to_string(),
        })
        .collect()
}

/// The `MODE` line that takes `before` to the toggles in `wanted`.
///
/// `None` when nothing changed — an empty line is not a request to send, and a `MODE` with
/// no modes is a query the server answers with the snapshot.
///
/// Letters go in the network's table order, adds before removes, because a keyhole
/// (`+k`/`-k`) applied twice on the same line otherwise depends on the ircd's own
/// left-to-right reading. Values travel for the modes that take one: type A always (a ban
/// mask), B whenever it is set, C only when being set — a `-l` with a value is a line the
/// server has to refuse.
pub fn command(
    table: Option<&Isupport>,
    before: Option<&ModeState>,
    wanted: &BTreeMap<String, Want>,
) -> Option<ModeChange> {
    let mut adds: Vec<String> = Vec::new();
    let mut add_params: Vec<String> = Vec::new();
    let mut removes: Vec<String> = Vec::new();
    let mut remove_params: Vec<String> = Vec::new();

    for (letter, _) in isupport::channel_modes(table) {
        let Some(want) = wanted.get(&letter) else {
            // A letter the dialog never spoke about is «leave it as it is», not «off»:
            // sending `-x` for every mode the reader did not look at would clear a
            // channel nobody asked to change.
            continue;
        };
        let takes = isupport::takes_argument(table, &letter);
        let now = before.is_some_and(|state| state.letters.contains(&letter));
        let current = before
            .and_then(|state| state.params.get(&letter))
            .and_then(|value| value.clone())
            .unwrap_or_default();

        // A mode that takes no argument is a switch, so only a flag speaks for it; a value
        // there is a caller mistake and is not sent as a flag.
        if !takes && matches!(want, Want::Value(_)) {
            continue;
        }
        let wanted_on = match want {
            Want::Value(value) => takes && !value.trim().is_empty(),
            Want::Flag(on) => *on,
        };

        if wanted_on && now {
            // On and staying on — unless its value changed, which is still a `+k`.
            let next = match want {
                Want::Value(value) => value.trim().to_string(),
                Want::Flag(_) => String::new(),
            };
            if !takes || next.is_empty() || next == current {
                continue;
            }
            adds.push(letter.clone());
            add_params.push(next);
            continue;
        }

        if wanted_on {
            adds.push(letter.clone());
            let next = match want {
                Want::Value(value) => value.trim().to_string(),
                Want::Flag(_) => String::new(),
            };
            // A value that was typed but is not needed is not sent: the server would read
            // it as the next letter's argument.
            if takes && !next.is_empty() {
                add_params.push(next);
            }
            continue;
        }

        // Off and staying off is not a change either.
        if !now {
            continue;
        }
        removes.push(letter.clone());
        // `-k` carries the key it removes; a **type C** letter (`l` on every network this
        // client has met) never carries the value it drops, and a list mode is cleared by
        // removing its entries, not by the mode. The class is read off the network's own
        // `CHANMODES` instead of a letter name, which is where a second type-C letter would
        // otherwise be sent a parameter the server reads as the next letter's.
        if takes && !current.is_empty() && !is_drop_without_value(table, &letter) {
            remove_params.push(current);
        }
    }

    if adds.is_empty() && removes.is_empty() {
        return None;
    }
    let mut modes = String::new();
    if !adds.is_empty() {
        modes.push('+');
        modes.push_str(&adds.concat());
    }
    if !removes.is_empty() {
        modes.push('-');
        modes.push_str(&removes.concat());
    }
    let mut params = add_params;
    params.extend(remove_params);
    Some(ModeChange { modes, params })
}

/// Whether a letter drops its value without carrying it: a type-A list (cleared by its
/// entries) or a type-C letter (set with a parameter, unset without one).
fn is_drop_without_value(table: Option<&Isupport>, letter: &str) -> bool {
    let Some(table) = table else {
        // Before the 005 there is no class to read: the one letter every network this
        // client has met treats that way is `l`.
        return letter == "l";
    };
    table.chanmodes.a.iter().any(|known| known == letter)
        || table.chanmodes.c.iter().any(|known| known == letter)
}

/// The sigil a membership mode letter grants, for the rows that take a nick.
pub fn sigil_of(table: Option<&Isupport>, letter: &str) -> Option<String> {
    table?.prefix.get(letter).cloned()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::isupport::fold;
    use serde_json::json;

    fn table() -> Isupport {
        fold(&json!({
            "chanmodes_a": ["b", "e"],
            "chanmodes_b": ["k"],
            "chanmodes_c": ["l"],
            "chanmodes_d": ["i", "m", "t"],
            "list_modes_queryable": ["b"],
            "prefix": { "o": "@", "v": "+" },
            "prefix_order": ["o", "v"],
            "chantypes": ["#"],
            "maxlist": {},
        }))
        .expect("a table")
    }

    fn state(letters: &[&str], params: &[(&str, &str)]) -> ModeState {
        ModeState {
            letters: letters.iter().map(|letter| letter.to_string()).collect(),
            params: params
                .iter()
                .map(|(letter, value)| (letter.to_string(), Some(value.to_string())))
                .collect(),
        }
    }

    fn want(pairs: &[(&str, Want)]) -> BTreeMap<String, Want> {
        pairs
            .iter()
            .map(|(letter, want)| (letter.to_string(), want.clone()))
            .collect()
    }

    #[test]
    fn the_dialog_has_one_row_per_letter_the_network_has_and_no_other() {
        let rows = rows(Some(&table()), Some(&state(&["i", "k"], &[("k", "chiave")])));
        let letters: Vec<&str> = rows.iter().map(|row| row.letter.as_str()).collect();
        assert_eq!(letters, ["b", "e", "k", "l", "i", "m", "t"]);
        assert!(!rows[0].on, "a ban list letter is not on");
        assert_eq!(
            rows.iter()
                .find(|row| row.letter == "k")
                .and_then(|row| row.value.clone()),
            Some("chiave".to_string())
        );
    }

    #[test]
    fn before_the_005_there_is_no_dialog_to_draw() {
        // A guessed letter is a mode the network may not have.
        assert!(rows(None, None).is_empty());
    }

    #[test]
    fn nothing_changed_is_not_a_line_to_send() {
        let before = state(&["i"], &[]);
        // Saying yes to what is already on, and no to what is already off.
        assert!(command(Some(&table()), Some(&before), &want(&[("i", Want::Flag(true))])).is_none());
        assert!(
            command(Some(&table()), Some(&before), &want(&[("m", Want::Flag(false))])).is_none(),
            "an untouched letter is left alone, not cleared"
        );
        assert!(
            command(Some(&table()), Some(&before), &want(&[("s", Want::Flag(true))])).is_none(),
            "a letter the network does not have is not a change, whatever the dialog says"
        );
    }

    #[test]
    fn adds_come_before_removes_and_letters_follow_the_table() {
        let before = state(&["m"], &[]);
        let change = command(
            Some(&table()),
            Some(&before),
            &want(&[("t", Want::Flag(true)), ("i", Want::Flag(true)), ("m", Want::Flag(false))]),
        )
        .expect("a change");
        // `i` before `t` is the table's order, not the caller's, because a keyhole applied
        // twice on one line depends on the ircd reading it left to right.
        assert_eq!(change.modes, "+it-m");
        assert!(change.params.is_empty());
    }

    #[test]
    fn a_value_travels_only_for_the_modes_that_take_one() {
        let change = command(
            Some(&table()),
            Some(&ModeState::default()),
            &want(&[("k", Want::Value("  chiave  ".into())), ("i", Want::Flag(true))]),
        )
        .expect("a change");
        assert_eq!(change.modes, "+ki");
        assert_eq!(change.params, ["chiave"]);
        // A value typed for a flag is not sent: the server would read it as the next
        // letter's argument.
        let change = command(
            Some(&table()),
            Some(&ModeState::default()),
            &want(&[("i", Want::Value("chiave".into()))]),
        );
        assert!(change.is_none());
    }

    #[test]
    fn removing_a_key_carries_it_but_a_limit_never_does() {
        let before = state(&["k", "l"], &[("k", "chiave"), ("l", "30")]);
        let change = command(
            Some(&table()),
            Some(&before),
            &want(&[("k", Want::Flag(false)), ("l", Want::Flag(false))]),
        )
        .expect("a change");
        assert_eq!(change.modes, "-kl");
        assert_eq!(change.params, ["chiave"], "`-l` never carries the limit it drops");
    }

    /// A network whose type-C group is more than `l` (`CHANMODES=b,k,l,f`): the letter that
    /// drops its value without carrying it is a **class**, not a name.
    #[test]
    fn a_second_type_c_letter_also_drops_its_value() {
        let table = fold(&json!({
            "chanmodes_a": ["b"], "chanmodes_b": ["k"], "chanmodes_c": ["l", "f"],
            "chanmodes_d": ["i"], "list_modes_queryable": ["b"],
            "prefix": { "o": "@" }, "prefix_order": ["o"], "chantypes": ["#"],
        }))
        .expect("a table");
        let before = state(&["f"], &[("f", "acceso")]);
        let change = command(
            Some(&table),
            Some(&before),
            &want(&[("f", Want::Flag(false))]),
        )
        .expect("a change");
        assert_eq!(change.modes, "-f");
        assert!(change.params.is_empty(), "`-f` carries nothing: {:?}", change.params);
    }

    #[test]
    fn changing_a_value_is_still_a_set() {
        let before = state(&["k"], &[("k", "vecchia")]);
        let change = command(
            Some(&table()),
            Some(&before),
            &want(&[("k", Want::Value("nuova".into()))]),
        )
        .expect("a change");
        assert_eq!(change.modes, "+k");
        assert_eq!(change.params, ["nuova"]);
        // And the same value again is not a change.
        assert!(command(
            Some(&table()),
            Some(&before),
            &want(&[("k", Want::Value("vecchia".into()))])
        )
        .is_none());
    }

    #[test]
    fn a_list_mode_is_cleared_by_its_entries_and_not_by_the_mode() {
        let before = state(&["b"], &[("b", "*!*@host")]);
        let change = command(Some(&table()), Some(&before), &want(&[("b", Want::Flag(false))])).expect("a change");
        assert_eq!(change.modes, "-b");
        assert!(
            change.params.is_empty(),
            "removing the mode is not how a ban is lifted; the mask is"
        );
    }

    #[test]
    fn a_sigil_comes_back_from_the_letter_that_grants_it() {
        assert_eq!(sigil_of(Some(&table()), "o").as_deref(), Some("@"));
        assert_eq!(sigil_of(Some(&table()), "z"), None);
        assert_eq!(sigil_of(None, "o"), None);
    }
}
