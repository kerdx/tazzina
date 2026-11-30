import { t } from './i18n';
import type { Key } from './i18n';
import type { Member } from './types';

/**
 * How an IRC client orders a member list.
 *
 * The prefix is the rank: `~` owner, `&` admin, `@` oper, `%` halfop, `+` voice,
 * nothing for everybody else. A prefix we do not know is not dropped and not
 * promoted — it sorts just above plain members, because pretending it is
 * authority would be a lie and hiding it would lose a member.
 *
 * Within a rank the order is alphabetical and case-insensitive, so the list is
 * the same on every device regardless of join order.
 */
export const RANK: Record<string, number> = {
  '~': 0,
  '&': 1,
  '@': 2,
  '%': 3,
  '+': 4,
};

const PLAIN = 5;
const UNKNOWN = 4;

export type Bucket = 'staff' | 'voice' | 'member';

export function rankOf(mode: string): number {
  if (mode === '') return PLAIN;
  return RANK[mode] ?? UNKNOWN;
}

export function bucketOf(mode: string): Bucket {
  if (mode === '~' || mode === '&' || mode === '@') return 'staff';
  if (mode === '%' || mode === '+') return 'voice';
  return 'member';
}

// The catalog keys, not the words: the language is read when a group is made.
const BUCKET_LABEL: Record<Bucket, Key> = {
  staff: 'rail.group.staff',
  voice: 'rail.group.voice',
  member: 'rail.group.member',
};

const BUCKET_ORDER: Bucket[] = ['staff', 'voice', 'member'];

export function sortMembers(members: Member[]): Member[] {
  return [...members].sort((left, right) => {
    const byRank = rankOf(left.mode) - rankOf(right.mode);
    if (byRank !== 0) return byRank;
    return left.nick.localeCompare(right.nick, 'en', { sensitivity: 'base' });
  });
}

export interface MemberGroup {
  bucket: Bucket;
  label: string;
  members: Member[];
}

/** Sorted members, split into the three headings a channel actually has. */
export function groupMembers(members: Member[]): MemberGroup[] {
  const sorted = sortMembers(members);
  return BUCKET_ORDER.map((bucket) => ({
    bucket,
    label: t(BUCKET_LABEL[bucket]),
    members: sorted.filter((member) => bucketOf(member.mode) === bucket),
  })).filter((group) => group.members.length > 0);
}

/**
 * What the menu on a member offers.
 *
 * The list is fixed and both directions are always on it, as in the reference
 * client: the rows you may not use are greyed out, never hidden, so the menu
 * teaches what your rank can do instead of changing shape under the pointer.
 * Which rows can be used is the client's reading of a policy the server can
 * always refuse — every action ends as a verb whose result arrives as a `:mode`
 * row, and that row is the truth.
 *
 * Rank ceilings, from the prefix ladder above: staff may op and half-op,
 * half-op may voice, kick and ban, and nobody reaches above their own rung.
 */
export interface MemberAction {
  /** The relay's event name (`crates/tazzina-serve/src/main.rs`, `verb_from`). */
  event: string;
  label: string;
  payload: Record<string, unknown>;
  /** False means drawn but not clickable. */
  enabled: boolean;
  danger?: boolean;
  /** Why a grey row is grey, as a `title` a mouse can read. */
  hint?: string;
}

const STAFF = 2;
const HALFOP = 3;

export function actionsFor(
  target: Member,
  myMode: string,
  channel: string,
  /** The nick's host, when a WHOIS has told us: the two ban rows need it. */
  host: string | null = null,
): MemberAction[] {
  const mine = myMode === '' ? PLAIN : rankOf(myMode);
  const theirs = rankOf(target.mode);
  // A row that cannot succeed is a lie the ircd would tell us about a second
  // later, as a `$server` notice.
  const reach = mine <= theirs;
  const asStaff = reach && mine <= STAFF;
  const asHalfop = reach && mine <= HALFOP;

  const grant = (event: string, label: string, enabled: boolean): MemberAction => ({
    event,
    label,
    payload: { channel, nicks: [target.nick] },
    enabled,
  });

  return [
    grant('op', t('rail.action.op'), asStaff),
    grant('deop', t('rail.action.deop'), asStaff),
    grant('halfop', t('rail.action.halfop'), asStaff),
    grant('dehalfop', t('rail.action.dehalfop'), asStaff),
    grant('voice', t('rail.action.voice'), asHalfop),
    grant('devoice', t('rail.action.devoice'), asHalfop),
    {
      event: 'kick',
      label: t('rail.action.kick'),
      payload: { channel, nick: target.nick, reason: '' },
      enabled: asHalfop,
      danger: true,
    },
    {
      // The nick mask, which is what a right-click can build without a host: a
      // ban that bans `nick!*@*` is honest about being the weak one, and the
      // rows below are the strong ones.
      event: 'ban',
      label: t('rail.action.ban'),
      payload: { channel, mask: `${target.nick}!*@*` },
      enabled: asHalfop,
      danger: true,
    },
    {
      // A host ban survives the flapper who reconnects under a fresh nick: the
      // mask names the machine, not the name. A host is not part of the member
      // list, so an empty mask means «ask»: the app runs `resolve_userhost` at
      // click time and fills the host in, or shows the server's `not_cached`.
      event: 'banhost',
      label: t('rail.action.banHost'),
      payload: { channel, mask: host === null ? '' : `*!*@${host}` },
      enabled: asHalfop,
      danger: true,
      ...(host === null ? { hint: t('rail.action.banHostHint') } : {}),
    },
    {
      // Both halves of the ruling that removed the bare "Ban": ban the machine,
      // then remove whoever holds the nick now.
      event: 'kickban',
      label: t('rail.action.kickban'),
      payload: {
        channel,
        nick: target.nick,
        reason: '',
        mask: host === null ? '' : `*!*@${host}`,
      },
      enabled: asHalfop,
      danger: true,
      ...(host === null ? { hint: t('rail.action.kickbanHint') } : {}),
    },
    {
      // A conversation with one person: worth a row here because the member
      // list is the only place a client can learn a nick it can write to.
      event: 'query',
      label: t('rail.action.query'),
      payload: { nick: target.nick },
      enabled: true,
    },
    {
      // Always available, like the reference client's: asking a server about a
      // person needs no channel privilege.
      event: 'whois',
      label: t('rail.action.whois'),
      payload: { nick: target.nick },
      enabled: true,
    },
  ];
}
