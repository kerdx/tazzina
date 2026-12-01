import { DEFAULT_RANKS } from './isupport';
import type { NamesGroup } from './members';

/**
 * The roster narrowed by what the reader typed.
 *
 * The grouping is the session's (`crates/tazzina-doors/src/roster.rs`,
 * `names_groups`): the window arrives with its `NAMES` reading — one heading per rung
 * of the network's ladder, everybody else last, each group alphabetical and without a
 * nick twice. What cannot move is this: the query is written in the browser, one
 * keystroke at a time, and a filter over a list that is already grouped and already
 * sorted needs no order of its own.
 *
 * A prefix in the query is a prefix in the answer: `@pi` finds the operators whose
 * nick starts with `pi`, which is how a reader thinks about a name they half
 * remember. The ladder says which characters are rungs; a network that has not
 * spoken yet answers [`DEFAULT_RANKS`].
 */
export function searchMembers(
  groups: NamesGroup[],
  query: string,
  ranks: readonly string[] = DEFAULT_RANKS,
): NamesGroup[] {
  const wanted = query.trim().toLowerCase();
  // Nothing typed is the list as it came, not a copy of it.
  if (wanted === '') return groups;
  // A lone prefix is a rung with no name: `@` asks for every operator.
  const byRank = ranks.includes(wanted.slice(0, 1));
  const rank = byRank ? wanted.slice(0, 1) : '';
  const text = byRank ? wanted.slice(1) : wanted;
  return groups
    .map((group) => ({
      rank: group.rank,
      nicks: group.nicks.filter(
        (nick) => (rank === '' || group.rank === rank) && nick.toLowerCase().includes(text),
      ),
    }))
    .filter((group) => group.nicks.length > 0);
}
