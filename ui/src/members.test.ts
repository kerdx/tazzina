import { describe, expect, it } from 'vitest';
import { actionsFor, bucketOf, groupMembers, rankOf, sortMembers } from './members';
import type { Member } from './types';

const member = (nick: string, mode = ''): Member => ({ nick, mode });

describe('member ranking', () => {
  it('orders owner, admin, oper, halfop, voice, plain', () => {
    const modes = ['~', '&', '@', '%', '+', ''];
    expect(modes.map(rankOf)).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it('keeps an unknown prefix just above plain members', () => {
    // bahamut and friends have prefixes this client has never seen; the member
    // must still be listed, and not above a real oper.
    expect(rankOf('!')).toBe(4);
    expect(rankOf('!')).toBeLessThan(rankOf(''));
    expect(bucketOf('!')).toBe('member');
  });
});

describe('sortMembers', () => {
  it('sorts by rank first, then case-insensitively by nick', () => {
    const sorted = sortMembers([
      member('zeta'),
      member('Bob', '@'),
      member('alice', '@'),
      member('nina', '+'),
      member('Owner', '~'),
    ]);
    expect(sorted.map((entry) => entry.nick)).toEqual(['Owner', 'alice', 'Bob', 'nina', 'zeta']);
  });

  it('does not mutate the array it was given', () => {
    const input = [member('b'), member('a', '@')];
    const snapshot = [...input];
    sortMembers(input);
    expect(input).toEqual(snapshot);
  });

  it('is stable for two members with the same nick and rank', () => {
    const sorted = sortMembers([member('dup', '+'), member('dup', '+')]);
    expect(sorted).toHaveLength(2);
  });
});

describe('groupMembers', () => {
  it('splits into the three headings a channel has, in order', () => {
    const groups = groupMembers([
      member('plain'),
      member('voiced', '+'),
      member('oper', '@'),
      member('halfop', '%'),
    ]);
    expect(groups.map((group) => group.label)).toEqual(['Operatori', 'Voice', 'Membri']);
    expect(groups.map((group) => group.members.map((entry) => entry.nick))).toEqual([
      ['oper'],
      ['halfop', 'voiced'],
      ['plain'],
    ]);
  });

  it('omits an empty heading instead of printing an empty section', () => {
    const groups = groupMembers([member('a'), member('b')]);
    expect(groups).toHaveLength(1);
    expect(groups[0].label).toBe('Membri');
  });
});

describe('member actions', () => {
  const events = (target: Member, myMode: string) =>
    actionsFor(target, myMode, '#tazzina').map((action) => action.event);
  const usable = (target: Member, myMode: string) =>
    actionsFor(target, myMode, '#tazzina')
      .filter((action) => action.enabled)
      .map((action) => action.event);

  it('lists the same eight rows for everybody, in the same order', () => {
    // Fixed shape is the point: the menu cannot grow or lose rows under the
    // pointer because of a rank.
    const rows = events(member('pippo'), '@');
    expect(rows).toEqual([
      'op',
      'deop',
      'halfop',
      'dehalfop',
      'voice',
      'devoice',
      'kick',
      'ban',
    ]);
    expect(events(member('capo', '~'), '')).toEqual(rows);
  });

  it('lets an oper use all eight on a plain member', () => {
    expect(usable(member('pippo'), '@')).toEqual(events(member('pippo'), '@'));
  });

  it('stops a halfop at voice, kick and ban', () => {
    expect(usable(member('pippo'), '%')).toEqual(['voice', 'devoice', 'kick', 'ban']);
  });

  it('greys everything out for a plain member, and for anyone above their rung', () => {
    expect(usable(member('pippo'), '')).toEqual([]);
    // A halfop cannot reach an oper: the rows are there, the verbs are not.
    expect(usable(member('capo', '@'), '%')).toEqual([]);
  });

  it('carries the payload the relay reads, including the ban mask', () => {
    const actions = actionsFor(member('pippo'), '@', '#tazzina');
    const ban = actions.find((action) => action.event === 'ban');
    expect(ban?.payload).toEqual({ channel: '#tazzina', mask: 'pippo!*@*' });
    expect(ban?.danger).toBe(true);
    const kick = actions.find((action) => action.event === 'kick');
    expect(kick?.payload).toEqual({ channel: '#tazzina', nick: 'pippo', reason: '' });
    expect(kick?.danger).toBe(true);
    const op = actions.find((action) => action.event === 'op');
    expect(op?.payload).toEqual({ channel: '#tazzina', nicks: ['pippo'] });
  });
});
