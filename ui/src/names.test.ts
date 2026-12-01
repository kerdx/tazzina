import { describe, expect, it } from 'vitest';
import { searchMembers } from './names';
import type { NamesGroup } from './members';

/**
 * The `NAMES` reading as the window delivers it (`roster::names_groups`): one heading
 * per rung, everybody else last, each group already alphabetical. What is left to pin
 * here is the filter the reader types, one keystroke at a time.
 */
const GROUPS: NamesGroup[] = [
  { rank: '@', nicks: ['Paperino', 'Pippo'] },
  { rank: '+', nicks: ['pi'] },
  { rank: '', nicks: ['pluto'] },
];

const nicks = (groups: NamesGroup[]) => groups.flatMap((group) => group.nicks);

describe('searchMembers', () => {
  it('matches a piece of a nick, whatever the case', () => {
    expect(nicks(searchMembers(GROUPS, 'pp'))).toEqual(['Pippo']);
    // A case-insensitive substring: `pi` is a nick in its own right, and it matches.
    expect(nicks(searchMembers(GROUPS, 'PI'))).toEqual(['Pippo', 'pi']);
    // `Paperino` has no `pi` in it: a substring match is not a fuzzy one.
    expect(nicks(searchMembers(GROUPS, 'aper'))).toEqual(['Paperino']);
  });

  it('reads a leading prefix as a rank, not as part of the name', () => {
    expect(nicks(searchMembers(GROUPS, '@pi'))).toEqual(['Pippo']);
    // A lone `@` is a rank with no name: every operator.
    expect(nicks(searchMembers(GROUPS, '@'))).toEqual(['Paperino', 'Pippo']);
    // A heading nobody is left in goes away instead of printing empty.
    expect(searchMembers(GROUPS, '@zzz')).toEqual([]);
    // `%` is a rung of the wide ladder but nobody holds it here: nothing to show,
    // and the query is not read as a name either.
    expect(nicks(searchMembers(GROUPS, '%i'))).toEqual([]);
  });

  it('hands back the list it was given for an empty query', () => {
    expect(searchMembers(GROUPS, '   ')).toBe(GROUPS);
  });
});
