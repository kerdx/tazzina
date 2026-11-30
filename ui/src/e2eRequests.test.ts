import { describe, expect, it } from 'vitest';
import type { E2eRequest } from './api';
import {
  CONSENT_PAYLOAD,
  STATE_KEYS,
  actionsOf,
  lapsed,
  ordered,
  stateKeyOf,
  stateOf,
  targetProblem,
  visible,
} from './e2eRequests';

/**
 * The table's rules, read off `CLIENT_PROTOCOL.md` §4i.
 *
 * The one that costs a bug when guessed is `expired`: the wire **derives** it and
 * stores nothing, so a client holding an `outgoing` row from a minute ago has to
 * apply the same deadline the server does. The rest are about which action a state
 * allows — an accept needs a listed device, a live `outgoing` dismissal is a
 * CANCEL and needs a body, an answer just goes.
 */
const NOW = Date.parse('2026-11-01T15:00:00Z');

const request = (over: Partial<E2eRequest> = {}): E2eRequest => ({
  id: 1,
  peer: 'alice',
  state: 'incoming',
  payload: '{"v":2}',
  at: '2026-11-01T14:00:00Z',
  expires_at: '2026-11-02T14:00:00Z',
  ...over,
});

describe('lapsed', () => {
  it('is false before the deadline and true after it', () => {
    expect(lapsed(request(), NOW)).toBe(false);
    expect(lapsed(request({ expires_at: '2026-11-01T14:59:59Z' }), NOW)).toBe(true);
  });

  it('is false on an answer, which has no deadline at all', () => {
    expect(lapsed(request({ state: 'accepted', expires_at: null }), NOW)).toBe(false);
    expect(lapsed(request({ expires_at: undefined }), NOW)).toBe(false);
  });

  it('does not treat an unparsable date as a deadline', () => {
    // Showing the row is the safer error: hiding a request the server still holds
    // is the one mistake nobody can undo from the UI.
    expect(lapsed(request({ expires_at: 'non una data' }), NOW)).toBe(false);
  });
});

describe('stateOf', () => {
  it('derives expired from an own asking past its deadline', () => {
    expect(stateOf(request({ state: 'outgoing', expires_at: '2026-11-01T14:00:01Z' }), NOW)).toBe(
      'expired',
    );
    expect(stateOf(request({ state: 'outgoing' }), NOW)).toBe('outgoing');
  });

  it('keeps an answer as it is, whenever it arrived', () => {
    expect(
      stateOf(request({ state: 'accepted', expires_at: '2026-10-01T00:00:00Z' }), NOW),
    ).toBe('accepted');
  });
});

describe('visible', () => {
  it('drops an incoming request past its deadline, which grappa stops listing too', () => {
    const kept = request({ id: 1 });
    const gone = request({ id: 2, expires_at: '2026-11-01T14:00:00Z' });
    expect(visible([kept, gone], NOW).map((row) => row.id)).toEqual([1]);
  });

  it('keeps everything else, lapsed or not', () => {
    const rows = [
      request({ id: 1, state: 'outgoing', expires_at: '2026-10-01T00:00:00Z' }),
      request({ id: 2, state: 'accepted', expires_at: null }),
    ];
    expect(visible(rows, NOW).map((row) => row.id)).toEqual([1, 2]);
  });
});

describe('ordered', () => {
  it('puts what waits for an answer first, then what waits for a dismissal', () => {
    const rows = [
      request({ id: 1, state: 'accepted', expires_at: null }),
      request({ id: 2, state: 'outgoing' }),
      request({ id: 3, state: 'incoming' }),
    ];
    expect(ordered(rows, NOW).map((row) => row.id)).toEqual([3, 2, 1]);
  });

  it('keeps the wire order inside a group, so no row moves under a finger', () => {
    const rows = [
      request({ id: 10, state: 'incoming' }),
      request({ id: 11, state: 'incoming' }),
      request({ id: 12, state: 'incoming' }),
    ];
    expect(ordered(rows, NOW).map((row) => row.id)).toEqual([10, 11, 12]);
  });
});

describe('actionsOf', () => {
  it('offers accept and refuse on an incoming request, and no dismissal', () => {
    expect(actionsOf(request(), NOW)).toEqual({
      accept: true,
      refuse: true,
      dismiss: false,
      cancel: false,
    });
  });

  it('calls a live dismissal of an own asking a cancel, because it is a line', () => {
    expect(actionsOf(request({ state: 'outgoing' }), NOW)).toEqual({
      accept: false,
      refuse: false,
      dismiss: false,
      cancel: true,
    });
  });

  it('just lets an answer or a lapsed asking go', () => {
    for (const state of ['accepted', 'refused', 'expired'] as const) {
      expect(actionsOf(request({ state, expires_at: null }), NOW)).toEqual({
        accept: false,
        refuse: false,
        dismiss: true,
        cancel: false,
      });
    }
  });
});

describe('targetProblem', () => {
  it('refuses an empty nick', () => {
    expect(targetProblem('')).toBe('empty');
    expect(targetProblem('   ')).toBe('empty');
  });

  it('refuses a nick that would forge a line', () => {
    // `400 invalid_line` is the server's answer to exactly this.
    expect(targetProblem('ali\nce')).toBe('line');
    expect(targetProblem('ali\rce')).toBe('line');
    expect(targetProblem('ali\0ce')).toBe('line');
  });

  it('accepts an ordinary nick, spaces and all', () => {
    expect(targetProblem('alice|away')).toBeNull();
  });
});

describe('stateKeyOf', () => {
  it('names the five states the wire has', () => {
    for (const state of ['incoming', 'outgoing', 'accepted', 'refused', 'expired']) {
      expect(stateKeyOf(state)).toBe(
        (STATE_KEYS as Record<string, string>)[state],
      );
    }
  });

  it('answers null for a state it does not know, so the row shows the server’s word', () => {
    // Not `expired`: a row mislabelled «scaduta» would be dismissed by somebody
    // who meant to answer it.
    expect(stateKeyOf('pending_review')).toBeNull();
  });
});

describe('CONSENT_PAYLOAD', () => {
  it('is a hint, not a proof: version and nothing else', () => {
    expect(JSON.parse(CONSENT_PAYLOAD)).toEqual({ v: 2 });
  });
});
