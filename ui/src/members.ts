import { foldBy } from './isupport';
import { t } from './i18n';
import type { Key } from './i18n';
import type { GrappaWindow, Member } from './types';

/**
 * The member list as the session delivers it, and the little that stays a webview's
 * own.
 *
 * The order, the headings and the rank each menu row needs are Rust's
 * (`crates/tazzina-doors/src/roster.rs`, `with_roster`): the window arrives with its
 * members sorted, the three headings as spans of that one order, the `NAMES` reading
 * and the gate the menu is drawn through. What is left here is what only a browser
 * can do — the words on a row (the catalogue key is copy) and the payload of a click,
 * which names the channel, the nick under the pointer and the host a whois answered.
 */

/** The rank of a nick with no prefix, as `roster::PLAIN` spells it. */
export const PLAIN = 5;

/** The three headings a channel actually has. */
export type Bucket = 'staff' | 'voice' | 'member';

/** One heading of the rail, as a half-open span of the window's members. */
export interface RosterGroup {
  bucket: Bucket;
  from: number;
  to: number;
}

/** One heading of the `NAMES` reading: a rung of the network's ladder, or `''`. */
export interface NamesGroup {
  rank: string;
  nicks: string[];
}

/**
 * One row of the menu on a nick, with the most junior rung that may use it.
 *
 * A row is usable when `mine <= min(theirs, atMost)`, and a row with no `atMost` is
 * one anybody may use. That expression is `roster::allowed`, and it is stated there
 * and pinned by tests rather than spelled twice.
 */
export interface MenuRow {
  /** The relay's event name (`crates/tazzina-serve/src/main.rs`, `verb_from`). */
  event: string;
  atMost?: number;
  danger?: boolean;
}

/** What `with_roster` puts on every window that has somebody in it. */
export interface Roster {
  groups: RosterGroup[];
  names: NamesGroup[];
  menu: MenuRow[];
}

/** A member as the roster delivered them: in the column's order, with their rung. */
export interface RankedMember extends Member {
  rank: number;
}

/**
 * One row of the menu on a member.
 *
 * False means drawn but not clickable: the menu teaches what a rank can do instead of
 * changing shape under the pointer.
 */
export interface MemberAction {
  event: string;
  label: string;
  payload: Record<string, unknown>;
  enabled: boolean;
  danger?: boolean;
  /** Why a grey row is grey, as a `title` a mouse can read. */
  hint?: string;
}

/**
 * Whether a row is one the roster answers to.
 *
 * The member list is the fold's ledger: a `:mode` row, a join, a part, a kick, a rename or
 * a fresh seed moves it, and a read that was asked for before one of those landed is
 * older news. `loadMembers` keeps an epoch per window so a slow answer cannot undo a
 * frame that has already been drawn.
 */
export function movesRoster(row: { event?: { kind?: string } }): boolean {
  const kind = row.event?.kind;
  return (
    kind === 'join' ||
    kind === 'part' ||
    kind === 'quit' ||
    kind === 'kick' ||
    kind === 'nick_change' ||
    kind === 'mode'
  );
}

/** The window's members with the rung the session gave them. */
export function rankedOf(window: GrappaWindow): RankedMember[] {
  return window.members as RankedMember[];
}

/**
 * The roster the session put on this window, or `null` when it is not there — or no
 * longer describes the list beside it.
 *
 * The second half is the point: `members` is also written in the webview — a blank
 * window, a window that failed to join — and a list that did not go through
 * `with_roster` carries neither the rungs nor the order, so the spans beside it
 * would index rows that are no longer the same people. Drawing them would put a
 * nickname under the wrong heading and a rank on a stranger, so the delivery is
 * refused whole and the rail draws one plain list under a single heading instead.
 * Both reads that *replace* a list — the cold start's `GET …/members` and a
 * `/names` answer — are decorated by the door, so they arrive with their rungs.
 */
export function rosterOf(window: GrappaWindow): Roster | null {
  const delivered = window.roster;
  if (delivered === undefined) return null;
  const members = rankedOf(window);
  // The spans must tile the list they describe, from the first row on: a gap or a
  // span pointing past the end names a row that is somebody else now.
  let covered = 0;
  for (const group of delivered.groups) {
    if (group.from !== covered || group.to <= group.from) return null;
    covered = group.to;
  }
  if (covered === 0 || covered > members.length) return null;
  // And every row a span names must carry the rung the sort used. A row the
  // session could not place (a member with no nick at all) sits after the spans.
  if (!members.slice(0, covered).every((member) => typeof member.rank === 'number')) {
    return null;
  }
  return delivered;
}

/**
 * The rung of `nick` in this window, or `PLAIN` for a nick the roster does not list.
 *
 * IRC names are case-insensitive and the roster keeps the server's spelling, so the
 * comparison folds: a byte comparison said the reader had no rank at all, and every staff
 * row of every member menu went grey (`docs/STATE.md` §5.45).
 */
export function rankOfNick(window: GrappaWindow, nick: string): number {
  const casemapping = window.isupport?.casemapping;
  const wanted = foldBy(nick, casemapping);
  return (
    rankedOf(window).find((member) => foldBy(member.nick, casemapping) === wanted)?.rank ??
    PLAIN
  );
}

/** The words on a row, and the payload its click sends. */
interface Wiring {
  label: Key;
  payload: (nick: string, channel: string, host: string | null) => Record<string, unknown>;
  /** A `title` for the rows whose payload is still a question. */
  hint?: Key;
}

/**
 * What each row says and what it sends.
 *
 * The list of rows is the session's; this table only lends them words and a payload.
 * An event this table does not know is a row this build cannot send, so it is dropped
 * rather than drawn with somebody else's sentence.
 */
const WIRING: Record<string, Wiring> = {
  op: {
    label: 'rail.action.op',
    payload: (nick, channel) => ({ channel, nicks: [nick] }),
  },
  deop: {
    label: 'rail.action.deop',
    payload: (nick, channel) => ({ channel, nicks: [nick] }),
  },
  halfop: {
    label: 'rail.action.halfop',
    payload: (nick, channel) => ({ channel, nicks: [nick] }),
  },
  dehalfop: {
    label: 'rail.action.dehalfop',
    payload: (nick, channel) => ({ channel, nicks: [nick] }),
  },
  voice: {
    label: 'rail.action.voice',
    payload: (nick, channel) => ({ channel, nicks: [nick] }),
  },
  devoice: {
    label: 'rail.action.devoice',
    payload: (nick, channel) => ({ channel, nicks: [nick] }),
  },
  kick: {
    label: 'rail.action.kick',
    payload: (nick, channel) => ({ channel, nick, reason: '' }),
  },
  ban: {
    // The nick mask, which is what a right-click can build without a host: a ban
    // that bans `nick!*@*` is honest about being the weak one.
    label: 'rail.action.ban',
    payload: (nick, channel) => ({ channel, mask: `${nick}!*@*` }),
  },
  banhost: {
    // A host ban survives the flapper who reconnects under a fresh nick. A host is
    // not part of the member list, so an empty mask means «ask»: the app runs
    // `resolve_userhost` at click time and fills it in, or shows `not_cached`.
    label: 'rail.action.banHost',
    payload: (_nick, channel, host) => ({
      channel,
      mask: host === null ? '' : `*!*@${host}`,
    }),
    hint: 'rail.action.banHostHint',
  },
  kickban: {
    // Both halves of the ruling that removed the bare "Ban": ban the machine, then
    // remove whoever holds the nick now.
    label: 'rail.action.kickban',
    payload: (nick, channel, host) => ({
      channel,
      nick,
      reason: '',
      mask: host === null ? '' : `*!*@${host}`,
    }),
    hint: 'rail.action.kickbanHint',
  },
  query: {
    // A conversation with one person: the member list is the only place a client can
    // learn a nick it can write to.
    label: 'rail.action.query',
    payload: (nick) => ({ nick }),
  },
  whois: {
    label: 'rail.action.whois',
    payload: (nick) => ({ nick }),
  },
};

/**
 * The menu on one nick: every row the session listed, with its words, its payload and
 * whether this rank may use it.
 *
 * `host` is the nick's host when a whois has told us; `null` means «ask at click
 * time», which is why the two host rows are not greyed over it.
 */
export function actionsFor(
  menu: MenuRow[],
  mine: number,
  target: RankedMember,
  channel: string,
  host: string | null = null,
): MemberAction[] {
  const rows: MemberAction[] = [];
  for (const row of menu) {
    const wiring = WIRING[row.event];
    if (wiring === undefined) continue;
    // `roster::allowed`: nobody reaches above their own rung, and a row with a
    // ceiling is closed below it.
    const enabled = row.atMost === undefined || mine <= Math.min(target.rank, row.atMost);
    const action: MemberAction = {
      event: row.event,
      label: t(wiring.label),
      payload: wiring.payload(target.nick, channel, host),
      enabled,
    };
    if (row.danger === true) action.danger = true;
    if (wiring.hint !== undefined && host === null) action.hint = t(wiring.hint);
    rows.push(action);
  }
  return rows;
}
