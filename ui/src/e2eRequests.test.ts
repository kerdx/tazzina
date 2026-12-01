import { describe, expect, it } from 'vitest';
import type { E2eRequest } from './api';
import { lapsed, targetProblem } from './e2eRequests';

/**
 * What is still the webview's about the consent table (`CLIENT_PROTOCOL.md` §4i): the
 * comparison against the reader's own clock, and the two refusals a typed nick can earn
 * before it becomes a request.
 *
 * The rest of the table's rules are `tazzina_doors::e2e_lines`: the order, what each state
 * allows, the word that names it, which states can lapse at all, the derived `expired`, and
 * the body a consent line carries. The Rust tests pin those cases — including the ones this
 * file used to hold.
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
    // Showing the row is the safer error: hiding a request the server still holds is the
    // one mistake nobody can undo from the UI.
    expect(lapsed(request({ expires_at: 'non una data' }), NOW)).toBe(false);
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
