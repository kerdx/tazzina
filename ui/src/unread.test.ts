import { describe, expect, it } from 'vitest';
import { applyLive } from './live';
import type { LiveLine } from './live';
import { severityOf } from './severity';
import { markRead, withUnread } from './thread';
import type { GrappaWindow } from './types';

/**
 * The server's own counters (`WindowCounts.snapshot/7`, #267).
 *
 * A window's unread tail is four numbers and a rank: `messages`, `mentions`,
 * `events`, `severity`. This client used to keep two of them — a total and one
 * boolean — which is how a window with nine unread rows and one mention drew
 * the same dot as a window with nine rows of join/part noise.
 */

function window(over: Partial<GrappaWindow> = {}): GrappaWindow {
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
    ...over,
  };
}

function frame(payload: Record<string, unknown>): LiveLine {
  return { type: 'frame', payload };
}

describe('severityOf', () => {
  it('knows the four atoms and nothing else', () => {
    for (const name of ['mention', 'message', 'event', 'none']) {
      expect(severityOf(name)).toBe(name);
    }
    // A name outside the closed set is not a rank this client may paint.
    expect(severityOf('loud')).toBeUndefined();
    expect(severityOf(undefined)).toBeUndefined();
    expect(severityOf(3)).toBeUndefined();
  });
});

describe('window_counts', () => {
  it('folds the count, the mentions and the rank the server sent', () => {
    const applied = applyLive(
      frame({
        kind: 'window_counts',
        network: 'azzurra',
        channel: '#tazzina',
        messages: 9,
        mentions: 2,
        events: 1,
        severity: 'mention',
      }),
      [window()],
      'kerd',
    );
    const [folded] = applied.windows;
    expect(folded.unread).toBe(9);
    expect(folded.mentions).toBe(2);
    expect(folded.mention).toBe(true);
    expect(folded.severity).toBe('mention');
  });

  it('keeps presence-only traffic below a mention', () => {
    const applied = applyLive(
      frame({
        kind: 'window_counts',
        network: 'azzurra',
        channel: '#tazzina',
        messages: 4,
        mentions: 0,
        events: 4,
        severity: 'event',
      }),
      [window()],
      'kerd',
    );
    expect(applied.windows[0].mention).toBe(false);
    expect(applied.windows[0].severity).toBe('event');
  });

  it('is the frame that makes the caller re-read the badge', () => {
    // The counters are per window; the badge is a sum only `/me` can make, so the
    // fold says so instead of leaving the caller to guess.
    expect(
      applyLive(
        frame({ kind: 'window_counts', network: 'azzurra', channel: '#tazzina', messages: 1 }),
        [window()],
        'kerd',
      ).counts,
    ).toBe(true);
    // A row of traffic is not a counter, and must not trigger a read.
    expect(
      applyLive(
        frame({
          kind: 'message',
          network: 'azzurra',
          channel: '#tazzina',
          message: { id: 4, kind: 'privmsg', sender: 'vjt', body: 'ciao' },
        }),
        [window()],
        'kerd',
      ).counts,
    ).toBeUndefined();
  });
});

describe('read_cursor_set', () => {
  it('clears the mention count with the total', () => {
    const applied = applyLive(
      frame({ kind: 'read_cursor_set', network: 'azzurra', channel: '#tazzina', badge_count: 0 }),
      [window({ unread: 9, mention: true, mentions: 2, severity: 'mention' })],
      'kerd',
    );
    const [folded] = applied.windows;
    expect(folded.unread).toBe(0);
    expect(folded.mentions).toBe(0);
    expect(folded.severity).toBe('none');
  });
});

describe('withUnread', () => {
  it('takes the rank and the mention count from `/me`', () => {
    const [folded] = withUnread([window()], {
      unread_counts: { azzurra: { '#tazzina': { messages: 3, mentions: 1, severity: 'mention' } } },
    });
    expect(folded.unread).toBe(3);
    expect(folded.mentions).toBe(1);
    expect(folded.severity).toBe('mention');
  });

  it('leaves a window the server did not count as it was', () => {
    const before = window({ unread: 5, mention: true, mentions: 5, severity: 'mention' });
    const [folded] = withUnread([before], { unread_counts: {} });
    expect(folded).toBe(before);
  });
});

describe('markRead', () => {
  it('clears the rank along with the counts', () => {
    const [folded] = markRead(
      [window({ unread: 3, mention: true, mentions: 1, severity: 'mention' })],
      'azzurra/#tazzina',
    );
    expect(folded.unread).toBe(0);
    expect(folded.mentions).toBe(0);
    expect(folded.severity).toBe('none');
  });
});

describe('the channel join reply', () => {
  /** The face-to-face frame: grappa answers a channel `phx_join` with this. */
  function joinReply(response: Record<string, unknown>): LiveLine {
    return {
      type: 'reply',
      topic: 'grappa:user:tazzina/network:azzurra/channel:#tazzina',
      payload: { status: 'ok', response },
    };
  }

  it('seeds the counters the subscription already carries', () => {
    // Measured on the local grappa: `{"read_cursor":47,"window_counts":{…}}` is
    // what a channel join is answered with, so a reconnect re-seeds every badge
    // through the joins it makes anyway — no extra request.
    const applied = applyLive(
      joinReply({
        read_cursor: 47,
        window_counts: { messages: 2, mentions: 1, events: 0, severity: 'mention' },
      }),
      [window()],
      'kerd',
    );
    const [folded] = applied.windows;
    expect(folded.unread).toBe(2);
    expect(folded.mentions).toBe(1);
    expect(folded.mention).toBe(true);
    expect(folded.severity).toBe('mention');
    // The badge is a sum only `/me` can make, so the caller is told to ask.
    expect(applied.counts).toBe(true);
  });

  it('leaves an ok reply with no counters alone', () => {
    // The user topic answers the same shape minus the snapshot: protocol version
    // and nothing else.
    const before = window();
    const applied = applyLive(joinReply({ protocol_version: 68 }), [before], 'kerd');
    expect(applied.changed).toBe(false);
    expect(applied.windows[0]).toBe(before);
  });
});
