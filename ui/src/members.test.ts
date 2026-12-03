import { describe, expect, it } from 'vitest';
import { actionsFor, movesRoster, PLAIN, rankOfNick, rosterOf } from './members';
import type { MenuRow, RankedMember, Roster } from './members';
import type { GrappaWindow } from './types';

/**
 * The menu rows the session ships (`roster::menu` in
 * `crates/tazzina-doors/src/roster.rs`), as the window carries them. The numbers are
 * that module's to pin; what these cases pin is the half that stayed here — the words,
 * the payloads, and the one comparison each row is drawn through.
 */
const MENU: MenuRow[] = [
  { event: 'op', atMost: 2 },
  { event: 'deop', atMost: 2 },
  { event: 'halfop', atMost: 2 },
  { event: 'dehalfop', atMost: 2 },
  { event: 'voice', atMost: 3 },
  { event: 'devoice', atMost: 3 },
  { event: 'kick', atMost: 3, danger: true },
  { event: 'ban', atMost: 3, danger: true },
  { event: 'banhost', atMost: 3, danger: true },
  { event: 'kickban', atMost: 3, danger: true },
  { event: 'query' },
  { event: 'whois' },
];

const member = (nick: string, mode = '', rank = PLAIN): RankedMember => ({ nick, mode, rank });

const window_ = (over: Partial<GrappaWindow> & { roster?: Roster }): GrappaWindow =>
  ({
    id: 'azzurra/#tazzina',
    name: '#tazzina',
    network: 'azzurra',
    networkId: 1,
    kind: 'channel',
    topic: '',
    members: [],
    unread: 0,
    mention: false,
    muted: false,
    e2e: false,
    presence: null,
    lastActivity: '12:00',
    ...over,
  }) as GrappaWindow;

const payloadOf = (rows: ReturnType<typeof actionsFor>, event: string) =>
  rows.find((row) => row.event === event)?.payload;

describe('the menu on a member', () => {
  it('carries the payload the relay reads, including the ban mask', () => {
    const rows = actionsFor(MENU, 2, member('pippo', '@', 2), '#tazzina');

    expect(payloadOf(rows, 'op')).toEqual({ channel: '#tazzina', nicks: ['pippo'] });
    expect(payloadOf(rows, 'kick')).toEqual({ channel: '#tazzina', nick: 'pippo', reason: '' });
    // The nick mask: what a right-click can build without a host.
    expect(payloadOf(rows, 'ban')).toEqual({ channel: '#tazzina', mask: 'pippo!*@*' });
    expect(payloadOf(rows, 'query')).toEqual({ nick: 'pippo' });
    expect(payloadOf(rows, 'whois')).toEqual({ nick: 'pippo' });
  });

  it('draws the rows in the order the session listed them, with its danger flags', () => {
    const rows = actionsFor(MENU, 2, member('pippo'), '#tazzina');
    expect(rows.map((row) => row.event)).toEqual(MENU.map((row) => row.event));
    expect(rows.filter((row) => row.danger === true).map((row) => row.event)).toEqual([
      'kick',
      'ban',
      'banhost',
      'kickban',
    ]);
    // Every row has words: a key that reached the screen as itself would read
    // `rail.action.op` in a screenshot.
    expect(rows.every((row) => row.label !== '' && !row.label.startsWith('rail.'))).toBe(true);
  });

  it('asks for the host at click time rather than greying the row over it', () => {
    // No whois has answered: the mask is the ask, and the row is usable.
    const unknown = actionsFor(MENU, 2, member('pippo'), '#tazzina', null);
    const banhost = unknown.find((row) => row.event === 'banhost');
    expect(banhost?.enabled).toBe(true);
    expect(banhost?.payload.mask).toBe('');
    expect(banhost?.hint).toBeDefined();
    expect(payloadOf(unknown, 'kickban')).toEqual({
      channel: '#tazzina',
      nick: 'pippo',
      reason: '',
      mask: '',
    });

    // A host already known — from a whois card or an earlier ask — short-circuits it.
    const known = actionsFor(MENU, 2, member('pippo'), '#tazzina', 'host.example');
    expect(payloadOf(known, 'banhost')).toEqual({
      channel: '#tazzina',
      mask: '*!*@host.example',
    });
    expect(payloadOf(known, 'kickban')).toEqual({
      channel: '#tazzina',
      nick: 'pippo',
      reason: '',
      mask: '*!*@host.example',
    });
    expect(known.find((row) => row.event === 'banhost')?.hint).toBeUndefined();
  });

  it('greys the rows a rank does not reach, and never drops one', () => {
    const usable = (mine: number, theirs: number) =>
      actionsFor(MENU, mine, member('pippo', '', theirs), '#tazzina')
        .filter((row) => row.enabled)
        .map((row) => row.event);

    // A plain member keeps the two rows that need no channel privilege.
    expect(usable(PLAIN, PLAIN)).toEqual(['query', 'whois']);
    // A half-op voices, kicks and bans, and stops there.
    expect(usable(3, PLAIN)).toEqual([
      'voice',
      'devoice',
      'kick',
      'ban',
      'banhost',
      'kickban',
      'query',
      'whois',
    ]);
    // And cannot reach an oper: the rows are there, the verbs are not.
    expect(usable(3, 2)).toEqual(['query', 'whois']);
    expect(actionsFor(MENU, 3, member('pippo', '@', 2), '#tazzina')).toHaveLength(12);
  });

  it('sends nothing for an event it has no words or payload for', () => {
    // A row from a newer session than this build: drawing it would put somebody
    // else's sentence on a verb this client cannot spell.
    expect(actionsFor([{ event: 'shun' }], 0, member('pippo'), '#tazzina')).toEqual([]);
  });
});

describe('rosterOf', () => {
  const delivered: Roster = {
    groups: [{ bucket: 'staff', from: 0, to: 2 }],
    names: [{ rank: '@', nicks: ['alfa', 'bob'] }],
    menu: MENU,
  };

  it('answers the roster the session put on the window', () => {
    const window = window_({
      members: [member('alfa', '@', 2), member('bob', '@', 2)],
      roster: delivered,
    });
    expect(rosterOf(window)?.groups).toEqual([{ bucket: 'staff', from: 0, to: 2 }]);
    expect(rankOfNick(window, 'bob')).toBe(2);
    expect(rankOfNick(window, 'nobody')).toBe(PLAIN);
  });

  it('finds the reader under the server’s spelling, and not only under theirs', () => {
    // IRC names are case-insensitive; the roster keeps the wire's spelling. A byte
    // comparison said the reader had no rank here, and every staff row of every menu went
    // grey for a nick the ircd happened to spell with a capital (`STATE` §5.45).
    const window = window_({
      members: [{ nick: 'Tazzina', mode: '@', rank: 2 }] as RankedMember[],
      roster: { groups: [{ bucket: 'staff', from: 0, to: 1 }], names: [], menu: [] },
    });
    expect(rankOfNick(window, 'tazzina')).toBe(2);
    expect(rankOfNick(window, 'TAZZINA')).toBe(2);
  });

  it('knows which rows move the roster, so a slow read cannot undo one', () => {
    // The epoch guard in `App` turns on this: a `GET …/members` asked for before a join is
    // older news, and applying it put the departed member back in the rail.
    expect(movesRoster({ event: { kind: 'join' } })).toBe(true);
    expect(movesRoster({ event: { kind: 'mode' } })).toBe(true);
    expect(movesRoster({ event: { kind: 'privmsg' } })).toBe(false);
    expect(movesRoster({})).toBe(false);
  });

  it('refuses a roster that no longer describes the members beside it', () => {
    // The webview writes `members` too — a blank window, a window whose join failed —
    // and a list that did not come back through the walk carries no rung and no
    // order: the spans beside it would name other people. Refused whole, rather than
    // drawn one heading off.
    const rewritten = window_({
      members: [{ nick: 'alfa', mode: '' }, { nick: 'bob', mode: '' }],
      roster: delivered,
    });
    expect(rosterOf(rewritten)).toBeNull();

    const shorter = window_({
      members: [member('alfa', '@', 2)],
      roster: delivered,
    });
    expect(rosterOf(shorter)).toBeNull();

    // And a window the session never decorated has nothing to answer.
    expect(rosterOf(window_({ members: [member('alfa', '@', 2)] }))).toBeNull();
  });

  it('tolerates a row the session could not place, parked after the spans', () => {
    // A member the wire sent with no nick at all has no rung and no heading; it is
    // kept at the end of the list, and the headings still describe the rows above.
    const window = window_({
      members: [member('alfa', '@', 2), member('bob', '@', 2), { nick: '', mode: '' }],
      roster: delivered,
    });
    expect(rosterOf(window)?.groups).toEqual([{ bucket: 'staff', from: 0, to: 2 }]);
  });
});
