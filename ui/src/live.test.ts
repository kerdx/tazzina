import { describe, expect, it } from 'vitest';
import { RANKS, applyLive, membersFrom, prefixOf } from './live';
import type { LiveLine } from './live';
import type { GrappaWindow } from './types';

function room(over: Partial<GrappaWindow> = {}): GrappaWindow {
  return {
    id: 'azzurra/#tazzina',
    name: '#tazzina',
    network: 'azzurra',
    kind: 'channel',
    topic: 'IRC a bolle',
    unread: 0,
    mention: false,
    muted: false,
    e2e: false,
    presence: null,
    lastActivity: '12:00',
    members: [],
    ...over,
  };
}

function row(line: Record<string, unknown>, over: Partial<GrappaWindow> = {}) {
  const frame: LiveLine = { type: 'frame', event: 'event', payload: { kind: 'message', message: line } };
  return applyLive(frame, [room(over)], 'kerd');
}

describe('the member list', () => {
  it('reads the senior prefix and drops a nick named twice', () => {
    expect(prefixOf(['+', '%'])).toBe('%');
    expect(prefixOf(['~', '@'])).toBe('~');
    expect(prefixOf([])).toBe('');
    expect(prefixOf(undefined)).toBe('');

    const list = membersFrom([
      { nick: 'alice', modes: ['@'] },
      { nick: 'bob', modes: ['+'] },
      { nick: 'alice', modes: ['@', '+'] },
      { nick: '', modes: ['@'] },
    ]);
    expect(list).toEqual([
      { nick: 'alice', mode: '@' },
      { nick: 'bob', mode: '+' },
    ]);
    expect(RANKS[0]).toBe('~');
  });

  it('applies what a mode row says a member holds now, not what was asked', () => {
    // Verbatim shape from the local grappa: `/halfop tazzina` on a nick holding op.
    const applied = row(
      {
        kind: 'mode',
        channel: '#tazzina',
        sender: 'tazzina',
        meta: { args: ['tazzina'], modes: '+h', member_modes: { tazzina: ['@', '%'] } },
      },
      { members: [{ nick: 'tazzina', mode: '@' }] },
    );
    expect(applied.changed).toBe(true);
    expect(applied.windows[0].members).toEqual([{ nick: 'tazzina', mode: '@' }]);
    expect(applied.row).toBeNull();
  });

  it('takes a granted prefix off a deop and adds a nick it did not know', () => {
    const applied = row(
      {
        kind: 'mode',
        channel: '#tazzina',
        meta: { args: ['tazzina', 'carol'], modes: '-o+v', member_modes: { tazzina: [], carol: ['+'] } },
      },
      { members: [{ nick: 'tazzina', mode: '@' }] },
    );
    expect(applied.windows[0].members).toEqual([
      { nick: 'tazzina', mode: '' },
      { nick: 'carol', mode: '+' },
    ]);
  });

  it('adds on join, drops on part and on kick', () => {
    const joined = row({ kind: 'join', channel: '#tazzina', sender: 'dave' }, { members: [] });
    expect(joined.windows[0].members).toEqual([{ nick: 'dave', mode: '' }]);

    const parted = row(
      { kind: 'part', channel: '#tazzina', sender: 'dave' },
      { members: [{ nick: 'dave', mode: '' }, { nick: 'eve', mode: '@' }] },
    );
    expect(parted.windows[0].members).toEqual([{ nick: 'eve', mode: '@' }]);

    const kicked = row(
      { kind: 'kick', channel: '#tazzina', sender: 'eve', meta: { args: ['dave'], modes: '' } },
      { members: [{ nick: 'dave', mode: '+' }, { nick: 'eve', mode: '@' }] },
    );
    expect(kicked.windows[0].members).toEqual([{ nick: 'eve', mode: '@' }]);
  });
});

describe('the traffic', () => {
  it('appends a privmsg as a message row and moves the window clock', () => {
    const applied = row({
      id: 42,
      kind: 'privmsg',
      channel: '#tazzina',
      network: 'azzurra',
      sender: 'vjt',
      body: 'ciao a tutti',
      server_time: 1795868723982,
    });
    expect(applied.row?.body).toBe('ciao a tutti');
    expect(applied.row?.author).toBe('vjt');
    expect(applied.row?.windowId).toBe('azzurra/#tazzina');
    // The clock is local: assert the shape and that it moved off the fixture's,
    // not a literal that only matches one timezone.
    expect(applied.windows[0].lastActivity).toMatch(/^\d{2}:\d{2}$/);
    expect(applied.windows[0].lastActivity).not.toBe('12:00');
  });

  it('ignores a row for another network that happens to share the channel name', () => {
    const frame: LiveLine = {
      type: 'frame',
      payload: {
        kind: 'message',
        message: { kind: 'privmsg', channel: '#tazzina', network: 'libera', sender: 'x', body: 'no' },
      },
    };
    const applied = applyLive(frame, [room()], 'kerd');
    expect(applied.changed).toBe(false);
    expect(applied.row).toBeNull();
  });

  it('ignores state events and relay errors without touching the windows', () => {
    const windows = [room()];
    expect(applyLive({ type: 'error', message: 'upstream gone' }, windows, 'k').changed).toBe(false);
    expect(
      applyLive({ type: 'frame', payload: { kind: 'window_counts' } }, windows, 'k').changed,
    ).toBe(false);
  });
});

describe('a rename', () => {
  it('renames the member on the spelling the server uses', () => {
    const base = room({ members: [{ nick: 'pippo', mode: '' }] });
    const applied = applyLive(
      {
        type: 'frame',
        event: 'message',
        payload: {
          kind: 'message',
          message: {
            id: 99,
            network: 'azzurra',
            channel: '#tazzina',
            server_time: 1795000000,
            kind: 'nick_change',
            sender: 'pippo',
            body: null,
            meta: { args: ['paperino'] },
          },
        },
      } as unknown as LiveLine,
      [base],
      'tazzina',
    );
    expect(applied.windows[0].members.map((member) => member.nick)).toEqual(['paperino']);
  });
});
