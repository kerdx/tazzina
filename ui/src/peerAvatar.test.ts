import { describe, expect, it } from 'vitest';
import { applyLive } from './live';
import type { LiveLine } from './live';
import type { GrappaWindow } from './types';

function window(): GrappaWindow {
  return {
    id: 'azzurra/#tazzina',
    name: '#tazzina',
    network: 'azzurra',
    networkId: 1,
    kind: 'channel',
    topic: '',
    unread: 0,
    mention: false,
    muted: false,
    e2e: false,
    presence: null,
    lastActivity: '12:00',
    members: [],
  };
}

function frame(payload: Record<string, unknown>): LiveLine {
  return { type: 'frame', payload };
}

describe('whois_avatar_ready', () => {
  it('carries the route as it came, because it names the network id', () => {
    // The route is a path, and the number in it is the network's id — a client
    // that rebuilt it from a slug would be spelling an address the server never
    // gave, and the two would drift the first time a slug changed.
    const applied = applyLive(
      frame({
        kind: 'whois_avatar_ready',
        network: 'azzurra',
        nick: 'anna',
        avatar_url: '/networks/7/peer_avatar/ab12cd',
      }),
      [window()],
      'kerd',
    );
    expect(applied.peerAvatar).toEqual({
      network: 'azzurra',
      nick: 'anna',
      route: '/networks/7/peer_avatar/ab12cd',
    });
    // A patch to a card is not window state: nothing is created and nothing moves.
    expect(applied.changed).toBe(false);
  });

  it('says nothing when the wire forgot a field, rather than drawing half a picture', () => {
    const base = { kind: 'whois_avatar_ready', network: 'azzurra', nick: 'anna' };
    expect(applyLive(frame(base), [window()], 'k').peerAvatar).toBeUndefined();
    expect(
      applyLive(frame({ ...base, avatar_url: '' }), [window()], 'k').peerAvatar,
    ).toBeUndefined();
    expect(
      applyLive(frame({ kind: 'whois_avatar_ready', nick: 'anna', avatar_url: '/x' }), [window()], 'k')
        .peerAvatar,
    ).toBeUndefined();
  });
});
