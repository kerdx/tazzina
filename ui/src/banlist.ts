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
 */

/** The letter `unban` knows: it is a ban removal, not a list removal. */
export const BAN_LETTER = 'b';

/** The letters that are single characters and are therefore usable in `-<letter>`. */
const LETTER = /^[A-Za-z]$/;

/**
 * The letters a list can be **asked** for on this network.
 *
 * Two facts, and both are needed: the network publishes its type-A letters in
 * `CHANMODES` (`chanmodes.a` — `b`, and on a server that has them `e`, `I`, `q`),
 * and `list_modes_queryable` is the subset the server will answer a list query
 * for. A letter in the first set and not in the second is one where `/banlist x`
 * earns `unsupported_list_mode`, so it is not offered.
 *
 * No table (`/isupport` never landed) means no switcher: `[]` is «I know nothing
 * about this network», and a guessed set of buttons would be a guess with a verb
 * behind it.
 */
export function lettersFor(table: Isupport | undefined | null): string[] {
  if (table === undefined || table === null) return [];
  return table.chanmodes.a.filter(
    (letter) => LETTER.test(letter) && table.listModesQueryable.includes(letter),
  );
}

export interface BanRow {
  /** The mask, as the server wrote it. Empty masks are not rows. */
  mask: string;
  /** Who set it, when the server said. */
  setter: string | null;
  /** The `set_ts`, as a string: the wire's own spelling, not a parsed instant. */
  at: string | null;
}

function text(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

/**
 * The row a `banlist` card carries, or null.
 *
 * A card with `empty: true` is the sentence «elenco vuoto», not a mask, and a card
 * without a mask has nothing to remove: both answer null rather than a row with a
 * button that would send `-b` with no argument.
 */
export function rowOf(meta: Record<string, unknown> | undefined): BanRow | null {
  if (meta === undefined || meta.empty === true) return null;
  const entry =
    meta.entry !== null && typeof meta.entry === 'object'
      ? (meta.entry as Record<string, unknown>)
      : null;
  const mask = text(entry?.mask);
  if (mask === null) return null;
  return {
    mask,
    setter: text(entry?.setter),
    at: text(entry?.set_ts),
  };
}

/**
 * The line that removes this mask, or null when there is no such line.
 *
 * `b` is `/unban` (the verb exists for it and expands to `MODE -b`); any other
 * single letter is the same expansion written out, because grappa has no verb for
 * it and inventing one here would be a client-side spelling of a mode the server
 * never named. A multi-character or empty letter is not a list: null.
 */
export function removalOf(
  channel: string,
  letter: string,
  mask: string,
): string | null {
  const name = channel.trim();
  const body = mask.trim();
  if (name === '' || body === '') return null;
  const which = letter.trim() === '' ? BAN_LETTER : letter.trim();
  if (!LETTER.test(which)) return null;
  if (which === BAN_LETTER) return `/unban ${body}`;
  return `/mode ${name} -${which} ${body}`;
}
