import { describe, expect, it } from 'vitest';
import { groupMembers, searchMembers } from './names';
import type { Member } from './types';

const member = (nick: string, mode = ''): Member => ({ nick, mode });

describe('groupMembers', () => {
  it('puts the ranks in order and everybody else last', () => {
    const groups = groupMembers([
      member('zeta'),
      member('voce', '+'),
      member('alfa', '@'),
      member('beta', '~'),
      member('gamma', '%'),
      member('delta', '&'),
    ]);
    expect(groups.map((group) => group.rank)).toEqual(['~', '&', '@', '%', '+', '']);
    expect(groups[5].nicks).toEqual(['zeta']);
  });

  it('sorts inside a group case-insensitively and never repeats a nick', () => {
    const groups = groupMembers([
      member('Pippo', '@'),
      member('anna', '@'),
      member('Pippo', '@'),
      member('Bruno', '@'),
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0].nicks).toEqual(['anna', 'Bruno', 'Pippo']);
  });

  it('drops an empty nick and treats an unknown prefix as plain', () => {
    const groups = groupMembers([member(''), member('tizio', '!')]);
    expect(groups).toEqual([{ rank: '', nicks: ['tizio'] }]);
  });
});

describe('searchMembers', () => {
  const roster = [
    member('Pippo', '@'),
    member('pluto', ''),
    member('Paperino', '@'),
    member('pi', '+'),
  ];

  it('matches a piece of a nick, whatever the case', () => {
    expect(searchMembers(roster, 'pp').map((entry) => entry.nick)).toEqual(['Pippo']);
    expect(searchMembers(roster, 'PI').map((entry) => entry.nick)).toEqual(['Pippo', 'pi']);
    // `Paperino` has no `pi` in it: a substring match is not a fuzzy one.
    expect(searchMembers(roster, 'aper').map((entry) => entry.nick)).toEqual(['Paperino']);
  });

  it('reads a leading prefix as a rank, not as part of the name', () => {
    expect(searchMembers(roster, '@pi').map((entry) => entry.nick)).toEqual(['Pippo']);
    // A lone `@` is a rank with no name: every operator.
    expect(searchMembers(roster, '@').map((entry) => entry.nick)).toEqual([
      'Pippo',
      'Paperino',
    ]);
  });

  it('returns everything for an empty query', () => {
    expect(searchMembers(roster, '   ')).toBe(roster);
  });
});
