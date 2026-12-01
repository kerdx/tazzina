import type { GrappaWindow } from './types';

/**
 * The user modes of this session, as the dialog draws them.
 *
 * The switches are the session's (`crates/tazzina-doors/src/roster.rs`,
 * `umode_rows`): the letters the network says it would accept, in its own order,
 * each with the state it is in now — two different facts the wire keeps apart, and
 * a switch drawn from the wrong one shows a position nobody took.
 *
 * The line the switches become is the session's too: `/umode +i` is `MODE own_nick
 * +i`, so it is the same difference a channel's dialog makes and it lives beside that
 * one, in `crates/tazzina-doors/src/compose.rs::umode_change`. What is left here is a
 * reader and the row's type.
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
