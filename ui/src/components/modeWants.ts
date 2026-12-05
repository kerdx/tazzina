import type { ModeRow, ModeWant } from '../mode';

/**
 * What one row of the channel-mode dialog holds.
 *
 * `on` is «this letter should be in the resulting set»; `value` is what a letter
 * that takes an argument carries. The two are one fact per class: a switch (`d`)
 * has no value at all, a list / always-argument / argument-when-set letter (`a`,
 * `b`, `c`) is on exactly when it has one.
 *
 * The map the dialog keeps (`wanted`) is what the reader moved and has not sent;
 * the state below is what a row draws, so one row cannot read «acceso» while the
 * line it becomes is a `-k`.
 */
export interface RowState {
  on: boolean;
  value: string;
}

/** What a row holds now: the reader's move, else what the server reported. */
export function rowState(row: ModeRow, wanted: Record<string, ModeWant>): RowState {
  const set = wanted[row.letter];
  if (row.kind === 'd') {
    return { on: typeof set === 'boolean' ? set : row.on, value: '' };
  }
  if (set === undefined) return { on: row.on, value: row.value ?? '' };
  if (typeof set === 'boolean') {
    // Ticked but nothing typed yet: on, and the server's own value if it had one.
    return { on: set, value: set ? (row.value ?? '') : '' };
  }
  // A typed value is the letter being asked for. An empty one is still «on», and
  // `missingValues` is what refuses to send it — the ircd would answer 461.
  return { on: true, value: set };
}

/**
 * One click on a row's checkbox, as the map holds it.
 *
 * A switch is a boolean. A letter that takes a value keeps it: unticking sends
 * `false` («remove it»), ticking keeps whatever the field shows, and only the
 * field itself ever writes a string.
 */
export function withToggle(
  row: ModeRow,
  wanted: Record<string, ModeWant>,
  on: boolean,
): ModeWant {
  if (row.kind === 'd') return on;
  return on ? rowState(row, wanted).value : false;
}

/**
 * The `wanted` map the door reads (`compose::mode_change`), one entry per row.
 *
 * A switch travels as a boolean; a letter that takes a value travels as the
 * string it carries, or `false` when it is off. A bare `true` for such a letter
 * used to be sent as `MODE #x +k` with no argument, because `mode::command` has
 * nothing to put in `params`.
 */
export function positionOf(
  rows: ModeRow[],
  wanted: Record<string, ModeWant>,
): Record<string, ModeWant> {
  const position: Record<string, ModeWant> = {};
  for (const row of rows) {
    const state = rowState(row, wanted);
    position[row.letter] = row.kind === 'd' ? state.on : state.on ? state.value : false;
  }
  return position;
}

/**
 * The letters that are on and carry no value: a `+k` the dialog must not send.
 *
 * The row is the only place the fact is in hand — the network's `CHANMODES`
 * class says which letters want a value, and `mode::command` cannot invent one.
 */
export function missingValues(rows: ModeRow[], wanted: Record<string, ModeWant>): string[] {
  return rows
    .filter((row) => row.kind !== 'd')
    .filter((row) => {
      const state = rowState(row, wanted);
      return state.on && state.value.trim() === '';
    })
    .map((row) => row.letter);
}
