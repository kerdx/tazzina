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
  it('offers the way out of a channel you are in, and not the way back in', () => {
    const rows = windowActions(channel());
    expect(rows.map((row) => [row.id, row.enabled])).toEqual([
      ['join', false],
      ['part', true],
    ]);
    // A grey row says why it is grey instead of leaving the pointer guessing.
    expect(rows[0].hint).toBeDefined();
    expect(rows[1].hint).toBeUndefined();
  });

  it('offers the way back into a channel you left', () => {
    const rows = windowActions(channel({ state: 'left' }));
    expect(rows.map((row) => [row.id, row.enabled])).toEqual([
      ['join', true],
      ['part', false],
    ]);
    expect(rows[0].command).toBe('/join #tazzina');
  });

  it('has nothing to say about a conversation with one person', () => {
    expect(windowActions(channel({ kind: 'dm', name: 'pippo' }))).toEqual([]);
  });
});
