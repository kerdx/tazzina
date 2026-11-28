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
