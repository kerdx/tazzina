import { describe, expect, it } from 'vitest';
import { applyLive } from './live';
import type { LiveLine } from './live';
import type { GrappaWindow } from './types';

/**
 * `own_nick_changed` — our own nick moved on one network.
 *
 * Measured against the local grappa (`tests/live_nick.rs`, driven by
 * `POST /networks/:slug/nick`): `{kind, network_id, nick}` on the **user** topic,
 * the network named by id and never by slug. The reducer hands it up instead of
 * folding it, because the nick is the app's — it decides «is this row mine» in
 * every window at once — and because changing it must not restart the socket the
 * way a new `stage` identity would.
 */
function window(over: Partial<GrappaWindow> = {}): GrappaWindow {
  return {
    id: 'azzurra/#tazzina',
    name: '#tazzina',
    network: 'azzurra',
    networkId: 1,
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

const fold = (payload: Record<string, unknown>, windows: GrappaWindow[] = [window()]) => {
  const frame: LiveLine = { type: 'frame', event: 'event', payload };
  return applyLive(frame, windows, 'tazzina', [{ id: 1, slug: 'azzurra' }]);
};

describe('own_nick_changed', () => {
  it('hands the new nick up, by network id', () => {
    const applied = fold({ kind: 'own_nick_changed', network_id: 1, nick: 'tazzina2' });
    expect(applied.ownNick).toEqual({ networkId: 1, nick: 'tazzina2' });
  });

  it('touches no window: the nick is the app’s, not a window’s', () => {
    const windows = [window()];
    const applied = fold({ kind: 'own_nick_changed', network_id: 1, nick: 'tazzina2' }, windows);
    expect(applied.windows).toBe(windows);
    expect(applied.changed).toBe(false);
    expect(applied.row).toBeNull();
  });

  it('is dropped whole when the frame is missing what names it', () => {
    // A nick with no network cannot be applied: the app keys its state by id, and
    // a guessed network would rename the wrong session.
    expect(fold({ kind: 'own_nick_changed', nick: 'tazzina2' }).ownNick).toBeUndefined();
    expect(fold({ kind: 'own_nick_changed', network_id: 1 }).ownNick).toBeUndefined();
    expect(fold({ kind: 'own_nick_changed', network_id: 1, nick: '' }).ownNick).toBeUndefined();
  });
});
