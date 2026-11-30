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
  const withHost = (host: string | null) =>
    actionsFor(member('pippo'), '@', '#tazzina', host).filter((action) => action.enabled);
  const usable = (target: Member, myMode: string) =>
    actionsFor(target, myMode, '#tazzina')
      .filter((action) => action.enabled)
      .map((action) => action.event);

  it('lists the same twelve rows for everybody, in the same order', () => {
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
      'banhost',
      'kickban',
      'query',
      'whois',
    ]);
    expect(events(member('capo', '~'), '')).toEqual(rows);
  });

  it('lets an oper use every row, the two host ones included', () => {
    // No row waits for a whois any more: a host is asked for at click time
    // (`resolve_userhost`), so the menu does not go grey over a fact the client
    // can fetch.
    expect(usable(member('pippo'), '@')).toEqual([
      'op',
      'deop',
      'halfop',
      'dehalfop',
      'voice',
      'devoice',
      'kick',
      'ban',
      'banhost',
      'kickban',
      'query',
      'whois',
    ]);
  });

  it('stops a halfop at voice, kick, the two bans, query and whois', () => {
    expect(usable(member('pippo'), '%')).toEqual([
      'voice',
      'devoice',
      'kick',
      'ban',
      'banhost',
      'kickban',
      'query',
      'whois',
    ]);
  });

  it('leaves a plain member only with the two rows that need no privilege', () => {
    // A query and a whois are about a person, not about the channel: even a
    // plain member can ask either.
    expect(usable(member('pippo'), '')).toEqual(['query', 'whois']);
    // A halfop cannot reach an oper: the rows are there, the verbs are not.
    expect(usable(member('capo', '@'), '%')).toEqual(['query', 'whois']);
  });

  it('asks for the host at click time rather than greying the row over it', () => {
    // The payload of an unresolved row is the ask: an empty mask, which the app
    // turns into a `resolve_userhost` and a filled-in `*!*@host`.
    const withoutHost = withHost(null).map((action) => action.event);
    expect(withoutHost).toContain('banhost');
    expect(withoutHost).toContain('kickban');
    const rows = actionsFor(member('pippo'), '@', '#tazzina', null);
    const unknown = rows.find((action) => action.event === 'banhost');
    expect(unknown?.enabled).toBe(true);
    expect(unknown?.payload.mask).toBe('');
    expect(unknown?.hint).toBeDefined();
    expect(rows.find((action) => action.event === 'kickban')?.payload.mask).toBe('');

    // A host that is already known — from a whois card or from an earlier ask —
    // still short-circuits the ask, and the mask is the one that was built.
    const known = withHost('host.example');
    expect(known.map((action) => action.event)).toContain('banhost');
    const mask = known.find((action) => action.event === 'banhost')?.payload.mask;
    expect(mask).toBe('*!*@host.example');
    const kickban = known.find((action) => action.event === 'kickban');
    expect(kickban?.payload).toEqual({
      channel: '#tazzina',
      nick: 'pippo',
      reason: '',
      mask: '*!*@host.example',
    });
  });

  it('always offers a whois, whatever your rank', () => {
    expect(actionsFor(member('pippo'), '', '#tazzina').find((a) => a.event === 'whois')?.enabled).toBe(
      true,
    );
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
