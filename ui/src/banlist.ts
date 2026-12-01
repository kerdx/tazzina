import type { Isupport } from './isupport';

/**
 * The ban list as something a reader can act on.
 *
 * `/banlist` answers two ways: a `$server` row per mask (`systemLine.ts`, text) and
 * a `banlist_bundle` event that the app turns into one card per entry. The cards
 * were read-only, which is the gap §5 named — «the list is a row of text, it does
 * not offer the masks as buttons».
 *
 * What makes this safe to offer is that the removal is **not one verb**: grappa's
 * `unban` is `MODE #chan -b <mask>` and nothing else (`grappa_channel.ex`, the
 * `"unban"` clause), while a list is queried by any type-A letter the network
 * published in its 005. So a mask of letter `b` goes through `/unban`, and a mask
 * of any other letter goes through `/mode #chan -<letter> <mask>` — the same line
 * a human would type, and the only one that works.
 *
 * Two of the three readings are the session's now
 * (`crates/tazzina-doors/src/numerics.rs`): `with_numerics` decides which letters
 * this network will answer a list query for, and writes each entry's row — mask,
 * setter, timestamp — on the entry the frame carried. The **line a click sends**
 * stays here, with the verb a human would type, exactly as the member menu's
 * payloads do (`members.ts`, `WIRING`).
 */

/** The letter `unban` knows: it is a ban removal, not a list removal. */
export const BAN_LETTER = 'b';

/** What `numerics` writes on every 005 table. */
interface DeliveredTable {
  listLetters?: unknown;
}

/**
 * The letters a list can be **asked** for on this network.
 *
 * The session answered it where the table lands: the type-A letters the network
 * published, narrowed to those it will answer a list query for
 * (`numerics::letters_of`). A table that never arrived carries none, and a
 * guessed set of buttons would be a guess with a verb behind it.
 */
export function lettersFor(table: Isupport | undefined | null): string[] {
  const delivered = (table as DeliveredTable | undefined | null)?.listLetters;
  return Array.isArray(delivered) ? (delivered as string[]) : [];
}

export interface BanRow {
  /** The mask, as the server wrote it. Empty masks are not rows. */
  mask: string;
  /** Who set it, when the server said. */
  setter: string | null;
  /** The `set_ts`, as a string: the wire's own spelling, not a parsed instant. */
  at: string | null;
}

/**
 * The row a `banlist` card carries, or null.
 *
 * The row is the session's (`numerics::ban_row`), written on the entry the frame
 * carried: a card with `empty: true` is the sentence «elenco vuoto» and carries no
 * entry at all, and an entry without a mask has nothing to remove. Both answer
 * null rather than a row with a button that would send `-b` with no argument.
 */
export function rowOf(meta: Record<string, unknown> | undefined): BanRow | null {
  if (meta === undefined) return null;
  const entry = meta.entry;
  if (entry === null || typeof entry !== 'object') return null;
  const row = (entry as { ban?: unknown }).ban;
  if (row === null || typeof row !== 'object') return null;
  return row as BanRow;
}

/** The letters that are single characters and are therefore usable in `-<letter>`. */
const LETTER = /^[A-Za-z]$/;

/**
 * The line that removes this mask, or null when there is no such line.
 *
 * `b` is `/unban` (the verb exists for it and expands to `MODE -b`); any other
 * single letter is the same expansion written out, because grappa has no verb for
 * it and inventing one here would be a client-side spelling of a mode the server
 * never named. A multi-character or empty letter is not a list: null.
 *
 * A line and not an answer: this is the payload of a click, and its one caller is
 * `MessageList.tsx`, which this lot may not touch. It goes when that call site
 * reads `rowOf(meta).removal` instead — the same values, one expression further
 * up — and not before, because a button that sends nothing is worse than a rule
 * written twice.
 */
export function removalOf(channel: string, letter: string, mask: string): string | null {
  const name = channel.trim();
  const body = mask.trim();
  if (name === '' || body === '') return null;
  const which = letter.trim() === '' ? BAN_LETTER : letter.trim();
  if (!LETTER.test(which)) return null;
  if (which === BAN_LETTER) return `/unban ${body}`;
  return `/mode ${name} -${which} ${body}`;
}
