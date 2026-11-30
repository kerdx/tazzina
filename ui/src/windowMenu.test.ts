import { describe, expect, it } from 'vitest';
import { windowActions } from './windowMenu';
import type { GrappaWindow } from './types';

const channel = (over: Partial<GrappaWindow> = {}): GrappaWindow => ({
  id: 'azzurra/#tazzina',
  name: '#tazzina',
  network: 'azzurra',
  kind: 'channel',
  unread: 0,
  mention: false,
  muted: false,
  e2e: false,
  presence: null,
  lastActivity: '12:00',
  members: [],
  ...over,
});

describe('windowActions', () => {
  // The state in the window is the client's belief, and a belief goes stale:
  // a grey row would take away the only way back into a channel the server
  // dropped while the client still thought it was in.
  it('never offers a row that cannot be used', () => {
    for (const state of ['joined', 'left', 'kicked', 'failed', 'pending', 'invited'] as const) {
      const rows = windowActions(channel({ state }));
      expect(rows.length).toBe(2);
      for (const row of rows) expect(row).not.toHaveProperty('enabled');
    }
  });

  it('says on hover what it knows about the state, on the row that ignores it', () => {
    const inside = windowActions(channel({ state: 'joined' }));
    expect(inside[0].hint).toBeDefined();
    expect(inside[1].hint).toBeUndefined();

    const outside = windowActions(channel({ state: 'left' }));
    expect(outside[0].hint).toBeUndefined();
    expect(outside[1].hint).toBeDefined();
    expect(outside[0].command).toBe('/join #tazzina');
  });

  // A JOIN for a channel the session already holds is a `202` that does
  // nothing. Inside a channel, «back in» therefore means out first.
  it('asks a part before a join when it believes the reader is inside', () => {
    const inside = windowActions(channel({ state: 'joined' }))[0];
    expect(inside.id).toBe('rejoin');
    expect(inside.command).toBe('/rejoin');
    // A window that came from `/boot` has no state event yet: the client still
    // reads it as inside, and that is exactly the case the reported rejoin hit.
    expect(windowActions(channel())[0].command).toBe('/rejoin');
    expect(windowActions(channel({ state: 'kicked' }))[0]).toEqual(
      expect.objectContaining({ id: 'join', command: '/join #tazzina' }),
    );
  });

  // A conversation has no PART, so the one thing its menu can do is close the
  // conversation — the server's row, not just this client's window.
  it('closes a conversation, and offers the way back into a closed one', () => {
    const open = windowActions(channel({ kind: 'dm', name: 'pippo' }));
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ id: 'close', command: '/close', danger: true });
    // A closed conversation keeps its scrollback and reopens with the same
    // request that created it.
    const closed = windowActions(channel({ kind: 'dm', name: 'pippo', state: 'closed' }));
    expect(closed).toHaveLength(1);
    expect(closed[0]).toMatchObject({ id: 'query', command: '/query pippo' });
  });
});
