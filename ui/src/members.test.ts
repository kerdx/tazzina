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
  const events = (target: Member, myMode: string, self = false) =>
    actionsFor(target, myMode, self, '#tazzina').map((action) => action.event);

  it('offers an oper the whole reach on a plain member', () => {
    expect(events(member('pippo'), '@')).toEqual(['op', 'halfop', 'voice', 'kick', 'ban']);
  });

  it('offers the opposite direction on somebody who already holds it', () => {
    expect(events(member('pippo', '@'), '@')).toEqual([
      'deop',
      'halfop',
      'voice',
      'kick',
      'ban',
    ]);
    expect(events(member('pippo', '+'), '@')).toContain('devoice');
  });

  it('stops a halfop at voice and kick', () => {
    expect(events(member('pippo'), '%')).toEqual(['voice', 'kick', 'ban']);
  });

  it('offers nothing to a plain member, or on yourself, or upward', () => {
    expect(events(member('pippo'), '')).toEqual([]);
    expect(events(member('pippo'), '@', true)).toEqual([]);
    expect(events(member('capo', '@'), '')).toEqual([]);
    // A halfop cannot reach an oper: a menu that cannot succeed is not a menu.
    expect(events(member('capo', '@'), '%')).toEqual([]);
  });

  it('carries the payload the relay reads, including the ban mask', () => {
    const ban = actionsFor(member('pippo'), '@', false, '#tazzina').find(
      (action) => action.event === 'ban',
    );
    expect(ban?.payload).toEqual({ channel: '#tazzina', mask: 'pippo!*@*' });
    const kick = actionsFor(member('pippo'), '@', false, '#tazzina').find(
      (action) => action.event === 'kick',
    );
    expect(kick?.payload).toEqual({ channel: '#tazzina', nick: 'pippo', reason: '' });
    expect(kick?.danger).toBe(true);
  });
});
