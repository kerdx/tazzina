import { describe, expect, it } from 'vitest';
import { canRefresh, scanOf } from './directoryScan';

/**
 * `CLIENT_PROTOCOL.md` §9: three frames, one scan. None of them carries a row, so
 * the only thing a client can get wrong is reading a tally that is not there —
 * which would draw «0 canali» for a scan that never started, or a total for one
 * that is still streaming.
 */
describe('scanOf', () => {
  it('reads the running tally off directory_progress', () => {
    expect(scanOf({ kind: 'directory_progress', network: 'azzurra', count: 42 })).toEqual({
      status: 'running',
      count: 42,
    });
    // Zero is a real tally: the scan started and the ircd has said nothing yet.
    expect(scanOf({ kind: 'directory_progress', network: 'azzurra', count: 0 })).toEqual({
      status: 'running',
      count: 0,
    });
  });

  it('reads the final total off directory_complete', () => {
    expect(scanOf({ kind: 'directory_complete', network: 'azzurra', total: 42 })).toEqual({
      status: 'done',
      total: 42,
    });
  });

  it('carries the server’s own reason off directory_failed', () => {
    expect(scanOf({ kind: 'directory_failed', network: 'azzurra', reason: 'timeout' })).toEqual({
      status: 'failed',
      reason: 'timeout',
    });
  });

  it('drops a frame whose number is missing or not a number', () => {
    // A tally nobody sent is not a zero: `null` and a string are both refusals.
    for (const payload of [
      { kind: 'directory_progress', network: 'azzurra' },
      { kind: 'directory_progress', network: 'azzurra', count: null },
      { kind: 'directory_progress', network: 'azzurra', count: '12' },
      { kind: 'directory_progress', network: 'azzurra', count: -1 },
      { kind: 'directory_complete', network: 'azzurra' },
      { kind: 'directory_failed', network: 'azzurra' },
      { kind: 'directory_failed', network: 'azzurra', reason: '' },
      { kind: 'message' },
      {},
    ]) {
      expect(scanOf(payload)).toBeNull();
    }
  });
});

describe('canRefresh', () => {
  it('closes the door only while a scan is streaming', () => {
    expect(canRefresh({ status: 'running', count: 3 })).toBe(false);
    // Every other state is over, and asking again is a scan the server will take.
    expect(canRefresh({ status: 'idle' })).toBe(true);
    expect(canRefresh({ status: 'done', total: 12 })).toBe(true);
    expect(canRefresh({ status: 'failed', reason: 'timeout' })).toBe(true);
  });
});
