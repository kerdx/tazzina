/**
 * The `/who` roster, as a table.
 *
 * grappa answers an explicit `/who` with one ephemeral frame on the user topic —
 * `who_reply` = `{kind, network, target, users: [who_user]}` — and a `who_user`
 * is `{nick, user, host, server, modes, hops, realname, channel}`
 * (`session_wire.ex`, `who_user/1`). Nothing about it is persisted, so this is
 * the whole of the answer: a list that is read once and closed.
 *
 * The rows of a chat are the wrong shape for that — a set with columns reads as
 * a paragraph, and «who is on which server» cannot be answered by scanning prose
 * — so the answer is a table, and this module is the sorting behind it. Pure, so
 * the ordering is testable without a DOM.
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
}

export type WhoSort = { column: WhoColumn; direction: 'asc' | 'desc' };

/** The answer as rows. A field that is not a string is not a column here. */
export function whoRows(users: Record<string, unknown>[]): WhoRow[] {
  const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
  return users
    .filter((user) => typeof user.nick === 'string' && (user.nick as string).trim() !== '')
    .map((user) => {
      const handle = text(user.user);
      const host = text(user.host);
      return {
        nick: text(user.nick),
        identity: [handle, host].filter(Boolean).join('@'),
        server: text(user.server),
        realname: text(user.realname),
        channel: text(user.channel),
        modes: text(user.modes),
        hops: typeof user.hops === 'number' ? user.hops : null,
      };
    });
}

/**
 * Sort by one column, ties broken by nick.
 *
 * Case-insensitive, because `Alice` and `alice` are one neighbourhood and a
 * reader looking for a name does not care which spelling the ircd kept. The
 * default is ascending — the direction the eye expects when nothing is marked —
 * and an empty cell sorts last in both directions: a row with no realname is
 * not evidence about the alphabet.
 */
export function sortWho(rows: WhoRow[], sort: WhoSort): WhoRow[] {
  const direction = sort.direction === 'desc' ? -1 : 1;
  const key = (row: WhoRow) => (sort.column === 'nick' ? row.nick : row[sort.column]).toLowerCase();
  return [...rows].sort((left, right) => {
    const a = key(left);
    const b = key(right);
    if (a === '' || b === '') {
      if (a === b) return left.nick.toLowerCase().localeCompare(right.nick.toLowerCase());
      // An empty cell is not «before a»: it is a cell nobody filled.
      return a === '' ? 1 : -1;
    }
    if (a !== b) return a.localeCompare(b) * direction;
    return left.nick.toLowerCase().localeCompare(right.nick.toLowerCase());
  });
}
