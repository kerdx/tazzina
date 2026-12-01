import type { GrappaWindow } from './types';

/**
 * A channel's modes, as the dialog draws them.
 *
 * The rows are the session's now: `tazzina_doors::compose::with_mode_rows` walks a
 * boot payload or an `applied` value and writes `modeRows` on every window that
 * carries the network's table — one row per channel mode **the network** has, in its
 * own order, with the state the 324 reported. The letters themselves are not read
 * here either: they arrive as `window.modes` from `with_mirc`, so this file no longer
 * knows what a `CHANMODES` token is.
 *
 * What is left in the browser is the two facts a screen owns: which switches the
 * reader has moved and has not sent yet, and the sentence the dialog prints. The line
 * those switches become is a `MODE` line — `compose::mode_change`, whose arithmetic is
 * `tazzina_core::mode::command`, the same one the CLI uses.
 */

/**
 * One row of the dialog: the letter, its class, whether it is on, and the value it
 * carries.
 *
 * `kind` is the 005's `CHANMODES` class of the letter — `a` a list (`b`, `e`, `I`),
 * `b` always with a value (`k`), `c` a value only when set (`l`), `d` a switch. The
 * dialog needs it for one thing: a valued mode's control is a text field, a switch's
 * is a checkbox.
 */
export interface ModeRow {
  letter: string;
  kind: 'a' | 'b' | 'c' | 'd';
  /** What the channel holds now. */
  on: boolean;
  /** The value it carries, when it carries one. */
  value: string | null;
}

/** One toggle as the dialog holds it: on or off, with the typed value when it takes one. */
export type ModeWant = boolean | string;

/** The window the seam decorated: the rows are resolved, or absent. */
export interface Modes {
  modeRows?: ModeRow[];
}

/**
 * One row per channel mode this network has, or none.
 *
 * The empty list is two answers and the dialog distinguishes them with
 * `window.modes`: no table means «the network has not spoken», and a table with no
 * rows means a network without channel modes. Before the 005 a dialog of guessed
 * letters is worse than no dialog, because every toggle in it is a mode the network
 * may not have.
 */
export function modeRowsOf(window: Modes | GrappaWindow): ModeRow[] {
  return (window as Modes).modeRows ?? [];
}
