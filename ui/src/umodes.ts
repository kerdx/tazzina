import type { GrappaWindow } from './types';

/**
 * The user modes of this session: the line that moves them.
 *
 * The switches are the session's (`crates/tazzina-doors/src/roster.rs`,
 * `umode_rows`): the letters the network says it would accept, in its own order,
 * each with the state it is in now — two different facts the wire keeps apart, and
 * a switch drawn from the wrong one shows a position nobody took.
 *
 * What is left here is the one thing the screen knows and the socket does not: which
 * switches the reader has moved and not yet sent. The line is computed from that
 * difference exactly like a channel's (`mode.ts`): `/umode +i` is `MODE own_nick +i`,
 * so an untouched switch never travels and a dial that is already there is not
 * re-sent.
 */

/** One switch: a letter the network knows, and where it stands now. */
export interface UmodeRow {
  letter: string;
  on: boolean;
}

/** The switches this window was handed, or none before the network has spoken. */
export function umodeRowsOf(window: GrappaWindow): UmodeRow[] {
  return window.umodeRows ?? [];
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

/** A mode letter without the `+`/`-` a wire string may carry. */
function stripSign(letter: string): string {
  return letter.replace(/^[+-]/, '').trim();
}
