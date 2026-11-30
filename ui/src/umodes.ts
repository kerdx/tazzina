/**
 * Our own user modes: the letters the network advertises, and the line that moves
 * them.
 *
 * `supported_umodes_changed` is what the ircd would accept, `umode_changed` what
 * is set now — two different facts, and the dialog needs both: a switch for a
 * letter the network does not know is a refusal waiting to happen, and a switch
 * drawn from the wrong one shows a position nobody took.
 *
 * The line is computed from the difference, exactly like a channel's (`mode.ts`):
 * `/umode +i` is `MODE own_nick +i`, so an untouched switch never travels and a
 * dial that is already there is not re-sent.
 */

export interface UmodeRow {
  letter: string;
  on: boolean;
}

/**
 * The switches to draw: the supported letters, in the network's own order, each
 * with the state it is in now.
 *
 * A letter that is **set** but not in the supported list is kept and drawn on:
 * the list is what the network says it would accept, and a mode we are in is a
 * fact even when the 005 table does not name it. Dropping it would offer to turn
 * off something the dialog never showed.
 */
export function umodeRows(supported: string[] | undefined, current: string[] | undefined): UmodeRow[] {
  const set = new Set((current ?? []).map(stripSign));
  const letters: string[] = [];
  for (const letter of supported ?? []) {
    const clean = stripSign(letter);
    if (clean === '' || letters.includes(clean)) continue;
    letters.push(clean);
  }
  for (const letter of set) {
    if (!letters.includes(letter)) letters.push(letter);
  }
  return letters.map((letter) => ({ letter, on: set.has(letter) }));
}

/** A mode letter without the `+`/`-` a wire string may carry. */
function stripSign(letter: string): string {
  return letter.replace(/^[+-]/, '').trim();
}

/**
 * The change to send, or `null` when nothing moved.
 *
 * One string, `+i-t`, in the order the reader's own switches were built: the wire
 * takes a mode set, and a caller that split it into two verbs would be sending two
 * changes nobody asked for.
 */
export function umodeChange(
  current: string[] | undefined,
  wanted: Record<string, boolean>,
): string | null {
  const set = new Set((current ?? []).map(stripSign));
  let on = '';
  let off = '';
  for (const [letter, want] of Object.entries(wanted)) {
    const clean = stripSign(letter);
    if (clean === '') continue;
    if (want && !set.has(clean)) on += clean;
    if (!want && set.has(clean)) off += clean;
  }
  if (on === '' && off === '') return null;
  let line = '';
  if (on !== '') line += `+${on}`;
  if (off !== '') line += `-${off}`;
  return line;
}

/**
 * The modes as a line reads them, `+i` for none-off: `umode_changed` carries the
 * set that is on, so the empty set is «no modes» and not the same as unknown.
 */
export function umodesLine(current: string[] | undefined): string {
  const letters = (current ?? []).map(stripSign).filter((letter) => letter !== '');
  return `+${letters.join('')}`;
}
