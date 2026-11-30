import { RANKS } from './live';
import type { Member } from './types';

/**
 * The member list read as NAMES reads it: by rank, then by nick.
 *
 * A channel's roster is what it is; the question is the order a reader wants it
 * in. The reference client answers with a table sorted by prefix, and so does
 * this — the five prefixes `RANKS` names (founder, admin, op, halfop, voice) and
 * then everybody else, each group in case-insensitive alphabetical order.
 */
export interface NamesGroup {
  /** The prefix the group shares, or `''` for plain members. */
  rank: string;
  /** One entry per nick, sorted, with no duplicates. */
  nicks: string[];
}

/** The rank order plus the unranked tail, as the groups come out. */
const orderOf = (ranks: readonly string[]) => [...ranks, ''];

export function groupMembers(
  members: Member[],
  ranks: readonly string[] = RANKS,
): NamesGroup[] {
  const ORDER = orderOf(ranks);
  const buckets = new Map<string, Set<string>>();
  for (const member of members) {
    if (member.nick === '') continue;
    const rank = ORDER.includes(member.mode) ? member.mode : '';
    const bucket = buckets.get(rank) ?? new Set<string>();
    bucket.add(member.nick);
    buckets.set(rank, bucket);
  }
  return ORDER.filter((rank) => buckets.has(rank)).map((rank) => ({
    rank,
    nicks: [...(buckets.get(rank) ?? [])].sort((left, right) =>
      left.toLowerCase().localeCompare(right.toLowerCase()),
    ),
  }));
}

/**
 * The roster narrowed by what was typed.
 *
 * A prefix in the query is a prefix in the answer: `@pi` finds the operators
 * whose nick starts with `pi`, which is how a reader thinks about a name they
 * half remember.
 */
export function searchMembers(
  members: Member[],
  query: string,
  ranks: readonly string[] = RANKS,
): Member[] {
  const wanted = query.trim().toLowerCase();
  if (wanted === '') return members;
  // A lone prefix is a rank with no name:  asks for every operator.
  const byRank = wanted.length > 0 && ranks.includes(wanted[0]);
  const prefix = byRank ? wanted.slice(0, 1) : '';
  const text = byRank ? wanted.slice(1) : wanted;
  return members.filter((member) => {
    if (prefix !== '' && member.mode !== prefix) return false;
    return member.nick.toLowerCase().includes(text);
  });
}
