/**
 * The `/who` table, as the session hands it over.
 *
 * grappa answers an explicit `/who` with one ephemeral frame on the user topic —
 * `who_reply` = `{kind, network, target, users: [who_user]}` — and a `who_user`
 * is `{nick, user, host, server, modes, hops, realname, channel}`
 * (`session_wire.ex`, `who_user/1`). Nothing about it is persisted, so this is
 * the whole of the answer: a list that is read once and closed.
 *
 * The rows of a chat are the wrong shape for that — a set with columns reads as
 * a paragraph — so the answer is a table. The **classification** (which fields a
 * column has, the identity joined once, a hop count that was not a number) and
 * the **order** (five columns, two directions, an empty cell always last, ties on
 * the nick) are `crates/tazzina-doors/src/numerics.rs`'s: `with_numerics` writes
 * every row onto the entry the frame carried, and its place in each of the ten
 * orders beside it. What is left here is a read and a subtraction.
 */
export const WHO_COLUMNS = ['nick', 'identity', 'server', 'realname', 'channel'] as const;

export type WhoColumn = (typeof WHO_COLUMNS)[number];

/** One row, already narrowed: every field a string, the ones that can be absent empty. */
export interface WhoRow {
  nick: string;
  /** `user@host`, the pair a reader recognises; empty when the 352 carried neither. */
  identity: string;
  server: string;
  realname: string;
  channel: string;
  modes: string;
  /** The 352's hop count, when it was a number. */
  hops: number | null;
  /**
   * This row's place in each of the ten orders the table can be read in:
   * `[ascending, descending]` per column, as `numerics::places` wrote them.
   *
   * A place and not a comparator, because the click that picks a column happens
   * long after the frame landed: the session answers every order it knows at
   * once, and the table sorts ten integers instead of re-deriving the rules.
   */
  at: Record<WhoColumn, [number, number]>;
}

export type WhoSort = { column: WhoColumn; direction: 'asc' | 'desc' };

/**
 * Whether the session placed this entry in the table.
 *
 * The places are a **map**, one pair per column (`{nick: [1, 0], …}` — the shape
 * `numerics::dress_who` writes), so a test for an array answered «no» for every
 * row and the table was empty for every `/who` this client ever sent.
 */
function placed(user: Record<string, unknown>): boolean {
  const at = user.at;
  return at !== null && typeof at === 'object' && !Array.isArray(at);
}

/**
 * The answer as rows, in the order the session placed them.
 *
 * Nothing is derived here: an entry carries the seven fields and its places, or
 * it carries none and is not a row. An entry the session could not place is an
 * element of `users` the server named no nick for — the thread still draws it
 * from its own raw fields, but there is nothing to be a row about.
 */
export function whoRows(users: Record<string, unknown>[]): WhoRow[] {
  return users.filter(placed) as unknown as WhoRow[];
}

/**
 * The same rows in the order one column is read in.
 *
 * The rules — case-insensitively, an empty cell last whichever way the column is
 * read, ties on the nick — are `numerics::who_order`'s and are tested there; this
 * only picks the side and subtracts two places.
 */
export function sortWho(rows: WhoRow[], sort: WhoSort): WhoRow[] {
  const side = sort.direction === 'desc' ? 1 : 0;
  return [...rows].sort((left, right) => left.at[sort.column][side] - right.at[sort.column][side]);
}
