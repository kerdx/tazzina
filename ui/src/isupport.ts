/**
 * What a network says it can do, as `isupport_changed` reports it.
 *
 * Grappa parses the 005 RPL_ISUPPORT tokens server-side and pushes the *typed*
 * facts (`Wire.isupport_changed_payload/0`), never the raw token bag: which mode
 * letters exist, which of them are membership modes and with which sigil, which
 * take a parameter, which lists can be queried. That is why this module holds a
 * table and not a parser — the parsing happened upstream.
 *
 * It matters because everything the client used to hard-code is a property of
 * the ircd, not of IRC: the rank order (`~ & @ % +` on a PREFIX-rich network,
 * `@ % +` on a plain one), whether `+t` is a flag or needs a value, and whether a
 * ban list can be asked for at all.
 */

/**
 * The widest rank order tazzina knows, senior first.
 *
 * The fallback, not the truth: a network that advertises `PREFIX` narrows and
 * orders this by itself ([`ranksOf`]), and this list is what a window ranks with
 * before the 005 arrives — wide enough to place a founder on a network that has
 * one, so a `~` never reads as a plain member in the meantime.
 */
export const DEFAULT_RANKS = ['~', '&', '@', '%', '+'] as const;

/** `PREFIX=(qaohv)~&@%+` as the wire sends it: a letter→sigil map and the order. */
export interface Isupport {
  chanmodes: {
    /** Type A: the list modes (`b`, `e`, `I`), always with a parameter. */
    a: string[];
    /** Type B: always with a parameter (`k`). */
    b: string[];
    /** Type C: a parameter only when being set (`l`). */
    c: string[];
    /** Type D: never a parameter (`i`, `m`, `n`, …). */
    d: string[];
  };
  /** Membership mode letter → the sigil that prefixes the nick. */
  prefix: Record<string, string>;
  /**
   * The same token's mode letters, **highest rank first**. The map above has no
   * order (JSON objects do not keep rank), so rank is a second projection and
   * not something a reader can recover from the table beside it.
   */
  prefixOrder: string[];
  /** The sigils that open a channel name on this network. */
  chantypes: string[];
  /** The type-A letters the server knows how to answer a list query for. */
  listModesQueryable: string[];
  maxlist: Record<string, number>;
  /** `null` means «not advertised», which every reader must read as «do not enforce». */
  nicklen: number | null;
  channellen: number | null;
  topiclen: number | null;
  casemapping: string;
  /**
   * The per-frame budget base, and `null` when the server predates the field —
   * an absent ceiling is not a ceiling of zero.
   */
  frameBudgetBase: number | null;
  /** The 005 `NETWORK=` token, when the network advertises one. */
  network: string | null;
}


/**
 * The membership sigils, highest rank first.
 *
 * An advertised network answers its own order; one that has not spoken yet
 * answers [`DEFAULT_RANKS`], so a window is never unranked.
 */
export function ranksOf(table: Isupport | undefined | null): string[] {
  if (!table) return [...DEFAULT_RANKS];
  const ranks = table.prefixOrder
    .map((letter) => table.prefix[letter])
    .filter((sigil): sigil is string => typeof sigil === 'string' && sigil !== '');
  return ranks.length > 0 ? ranks : [...DEFAULT_RANKS];
}

/** The highest sigil in `modes`, by the network's own order. */
export function prefixIn(modes: string[] | undefined, ranks: string[]): string {
  for (const rank of ranks) if (modes?.includes(rank)) return rank;
  return '';
}

/** The mode letter that grants a sigil, e.g. `@` → `o`. */
export function modeOfSigil(table: Isupport | undefined | null, sigil: string): string | null {
  if (!table) return null;
  for (const [letter, candidate] of Object.entries(table.prefix)) {
    if (candidate === sigil) return letter;
  }
  return null;
}

/**
 * Every channel mode this network has, by kind.
 *
 * The letters a MODE dialog may offer, and the class that says how many
 * parameters each takes: `a` a parameter both ways, `b` and `c` a parameter when
 * set, `d` never. Membership modes are deliberately NOT here — they are in
 * `prefix`, because setting them takes a nick and not a value.
 */
export function channelModes(
  table: Isupport | undefined | null,
): { letter: string; kind: 'a' | 'b' | 'c' | 'd' }[] {
  if (!table) return [];
  const rows: { letter: string; kind: 'a' | 'b' | 'c' | 'd' }[] = [];
  for (const kind of ['a', 'b', 'c', 'd'] as const) {
    for (const letter of table.chanmodes[kind]) rows.push({ letter, kind });
  }
  return rows;
}

/** Whether a mode takes a value when being set — the question a MODE dialog asks per letter. */
export function takesArgument(
  table: Isupport | undefined | null,
  letter: string,
): boolean {
  if (!table) return false;
  return (
    table.chanmodes.a.includes(letter) ||
    table.chanmodes.b.includes(letter) ||
    table.chanmodes.c.includes(letter)
  );
}
