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

describe('connection_state_changed', () => {
  it('folds the state and the slug the payload carries twice', () => {
    // `Networks.Wire.connection_state_changed_event/5`: the state is `to`, the
    // slug is on `network_slug` and again on the `network` row, and the row also
    // carries the live nick — the shape `GET /networks` would answer with.
    const applied = applyLive(
      frame({
        kind: 'connection_state_changed',
        network_id: 1,
        network_slug: 'azzurra',
        from: 'connected',
        to: 'parked',
        reason: 'quit',
        network: { slug: 'azzurra', nick: 'kerd', connection_state: 'parked' },
      }),
      [window()],
      'kerd',
    );
    expect(applied.networkState).toEqual({
      slug: 'azzurra',
      state: 'parked',
      reason: 'quit',
      nick: 'kerd',
    });
    // A state is a fact about a network, never a new window.
    expect(applied.changed).toBe(false);
  });

  it('takes the state from the row when `to` is missing, instead of guessing', () => {
    const applied = applyLive(
      frame({
        kind: 'connection_state_changed',
        network: { slug: 'azzurra', nick: 'kerd', connection_state: 'connected' },
      }),
      [window()],
      'kerd',
    );
    expect(applied.networkState).toBeUndefined();
  });
});

describe('connection_progress', () => {
  it('is a badge, not a state', () => {
    const applied = applyLive(
      frame({ kind: 'connection_progress', network: 'azzurra', state: 'connecting' }),
      [window()],
      'kerd',
    );
    expect(applied.progress).toEqual({ slug: 'azzurra', state: 'connecting' });
  });

  it('drops a state it does not know', () => {
    expect(
      applyLive(
        frame({ kind: 'connection_progress', network: 'azzurra', state: 'dancing' }),
        [window()],
        'k',
      ).progress,
    ).toBeUndefined();
  });
});

describe('the three frames that only say «re-read»', () => {
  it.each(['network_attached', 'network_detached', 'channels_changed'])(
    '%s asks for the surfaces that own the answer',
    (kind) => {
      // `network_attached`/`network_detached` carry a slug and NO state (a detach
      // is not a transition), and `channels_changed` carries nothing at all.
      const applied = applyLive(
        frame({ kind, network_id: 1, network_slug: 'azzurra' }),
        [window()],
        'kerd',
      );
      expect(applied.networksChanged).toBe(true);
      expect(applied.changed).toBe(false);
    },
  );
});

describe('keep_nick_changed', () => {
  it('carries one boolean, keyed by the network slug', () => {
    const applied = applyLive(
      frame({ kind: 'keep_nick_changed', network_id: 1, network_slug: 'azzurra', keep_nick: true }),
      [window()],
      'kerd',
    );
    expect(applied.keepNick).toEqual({ slug: 'azzurra', keepNick: true });
  });

  it('says nothing when the boolean is missing', () => {
    expect(
      applyLive(
        frame({ kind: 'keep_nick_changed', network_slug: 'azzurra' }),
        [window()],
        'k',
      ).keepNick,
    ).toBeUndefined();
  });
});

describe('window_invite_declined', () => {
  /** The window an invite drew, which is the only thing a decline may remove. */
  function invited(): GrappaWindow {
    return { ...window(), id: 'azzurra/#prova', name: '#prova', state: 'invited' };
  }

  it('drops the invited window instead of greying it', () => {
    const applied = applyLive(
      frame({ kind: 'window_invite_declined', network: 'azzurra', channel: '#prova' }),
      [invited()],
      'kerd',
    );
    expect(applied.windows).toEqual([]);
    expect(applied.changed).toBe(true);
  });

  it('leaves a window that already joined alone', () => {
    // #976: nothing carries `state: declined`, because a declined invite lands in
    // no state at all. A frame that arrives late, after the join, must not take
    // the live window away.
    const joined: GrappaWindow = { ...invited(), state: 'joined' };
    expect(
      applyLive(
        frame({ kind: 'window_invite_declined', network: 'azzurra', channel: '#prova' }),
        [joined],
        'kerd',
      ).windows,
    ).toEqual([joined]);
  });

  it('says nothing about a window nobody holds', () => {
    expect(
      applyLive(
        frame({ kind: 'window_invite_declined', network: 'azzurra', channel: '#altrove' }),
        [],
        'kerd',
      ).changed,
    ).toBe(false);
  });
});
