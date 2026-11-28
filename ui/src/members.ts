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

const BUCKET_LABEL: Record<Bucket, string> = {
  staff: 'Operatori',
  voice: 'Voice',
  member: 'Membri',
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
    label: BUCKET_LABEL[bucket],
    members: sorted.filter((member) => bucketOf(member.mode) === bucket),
  })).filter((group) => group.members.length > 0);
}

/**
 * What a member menu may offer.
 *
 * The rule is the client's reading of a policy the server can always refuse, so
 * every action here ends as a verb whose result arrives as a `:mode` row — the
 * row is the truth, this is only what to put in the menu. Nobody acts on
 * themselves, a halfop only reaches voice and kick, and an equal-or-higher rank
 * is untouchable.
 */
export interface MemberAction {
  /** The relay's event name (`crates/tazzina-serve/src/main.rs`, `verb_from`). */
  event: string;
  label: string;
  payload: Record<string, unknown>;
  danger?: boolean;
}

const STAFF = 2;
const HALFOP = 3;

export function actionsFor(
  target: Member,
  myMode: string,
  self: boolean,
  channel: string,
): MemberAction[] {
  if (self) return [];
  const mine = myMode === '' ? PLAIN : rankOf(myMode);
  if (mine > HALFOP) return [];
  const theirs = rankOf(target.mode);
  if (mine > theirs) return [];

  const grant = (event: string, label: string, danger = false): MemberAction => ({
    event,
    label,
    payload: { channel, nicks: [target.nick] },
    ...(danger ? { danger } : {}),
  });

  const actions: MemberAction[] = [];
  // One direction per rank: offering both "dai" and "togli" makes the menu a
  // puzzle about the current state, which the prefix already answers.
  if (mine <= STAFF) {
    actions.push(
      target.mode === '@'
        ? grant('deop', 'Togli operatore')
        : grant('op', 'Dai operatore'),
      target.mode === '%'
        ? grant('dehalfop', 'Togli halfop')
        : grant('halfop', 'Dai halfop'),
    );
  }
  actions.push(
    target.mode === '+'
      ? grant('devoice', 'Togli voice')
      : grant('voice', 'Dai voice'),
    {
      event: 'kick',
      label: 'Espelli',
      payload: { channel, nick: target.nick, reason: '' },
      danger: true,
    },
    {
      event: 'ban',
      label: 'Banna',
      payload: { channel, mask: `${target.nick}!*@*` },
      danger: true,
    },
  );
  return actions;
}
