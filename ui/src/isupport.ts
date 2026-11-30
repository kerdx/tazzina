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

const strings = (value: unknown): string[] | null =>
  Array.isArray(value) && value.every((entry) => typeof entry === 'string')
    ? (value as string[])
    : null;

const numberOrNull = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

/**
 * The payload narrowed to a table, or `null` when it is not one.
 *
 * Strict on purpose, and strict about *shape* rather than about missing keys:
 * a frame that is there and wrong must be dropped, not half-read — a guessed
 * `PREFIX` would rank every member of a network the client only thinks it knows.
 * The two fields the wire nullable-guarantees (`network`, `frame_budget_base`)
 * are the only ones allowed to be absent.
 */
export function foldIsupport(payload: Record<string, unknown>): Isupport | null {
  const chanmodes: Isupport['chanmodes'] = { a: [], b: [], c: [], d: [] };
  for (const field of ['a', 'b', 'c', 'd'] as const) {
    const letters = strings(payload[`chanmodes_${field}`]);
    if (letters === null) return null;
    chanmodes[field] = letters;
  }

  const rawPrefix = payload.prefix;
  if (rawPrefix === null || typeof rawPrefix !== 'object' || Array.isArray(rawPrefix)) return null;
  const prefix: Record<string, string> = {};
  for (const [letter, sigil] of Object.entries(rawPrefix as Record<string, unknown>)) {
    if (typeof sigil !== 'string') return null;
    prefix[letter] = sigil;
  }

  const prefixOrder = strings(payload.prefix_order);
  const chantypes = strings(payload.chantypes);
  const listModesQueryable = strings(payload.list_modes_queryable);
  if (prefixOrder === null || chantypes === null || listModesQueryable === null) return null;
  // A rank order that names a letter the map does not carry is a table nobody
  // can read: drop it instead of skipping the gap silently.
  for (const letter of prefixOrder) if (prefix[letter] === undefined) return null;

  const rawMaxlist = payload.maxlist;
  const maxlist: Record<string, number> = {};
  if (rawMaxlist !== null && rawMaxlist !== undefined) {
    if (typeof rawMaxlist !== 'object' || Array.isArray(rawMaxlist)) return null;
    for (const [letter, cap] of Object.entries(rawMaxlist as Record<string, unknown>)) {
      if (typeof cap !== 'number' || !Number.isFinite(cap)) return null;
      maxlist[letter] = cap;
    }
  }

  return {
    chanmodes,
    prefix,
    prefixOrder,
    chantypes,
    listModesQueryable,
    maxlist,
    nicklen: numberOrNull(payload.nicklen),
    channellen: numberOrNull(payload.channellen),
    topiclen: numberOrNull(payload.topiclen),
    casemapping: typeof payload.casemapping === 'string' ? payload.casemapping : 'ascii',
    frameBudgetBase: numberOrNull(payload.frame_budget_base),
    network: typeof payload.network === 'string' ? payload.network : null,
  };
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
