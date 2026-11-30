import { describe, expect, it } from 'vitest';
import { pushOf } from './settingsPush';

/**
 * The rule in capitals from `CLIENT_PROTOCOL.md` §4d: the key is **always present**
 * and `null` is a meaning. These cases pin the difference between «cleared» and
 * «not a push», which is the one a client can get wrong and never notice.
 */
describe('pushOf', () => {
  it('reads a cleared value as null, not as an absence', () => {
    expect(pushOf('auto_away_reason_changed', { auto_away_reason: null })).toEqual({
      kind: 'auto_away_reason',
      reason: null,
    });
    expect(pushOf('quit_part_reason_changed', { quit_part_reason: null })).toEqual({
      kind: 'quit_part_reason',
      reason: null,
    });
    expect(pushOf('away_nick_suffix_changed', { away_nick_suffix: null })).toEqual({
      kind: 'away_nick_suffix',
      suffix: null,
    });
  });

  it('carries the three states of the debounce apart', () => {
    // `null` = no preference, `0` = auto-away off, N = seconds. Coalescing the
    // first two is how a client shows "off" for a server that still has a timer.
    expect(pushOf('auto_away_debounce_changed', { auto_away_debounce_seconds: null })).toEqual({
      kind: 'auto_away_debounce',
      seconds: null,
    });
    expect(pushOf('auto_away_debounce_changed', { auto_away_debounce_seconds: 0 })).toEqual({
      kind: 'auto_away_debounce',
      seconds: 0,
    });
    expect(pushOf('auto_away_debounce_changed', { auto_away_debounce_seconds: 300 })).toEqual({
      kind: 'auto_away_debounce',
      seconds: 300,
    });
  });

  it('refuses a frame whose key is missing, rather than inventing a null', () => {
    for (const kind of [
      'auto_away_debounce_changed',
      'auto_away_reason_changed',
      'quit_part_reason_changed',
      'away_nick_suffix_changed',
    ]) {
      expect(pushOf(kind, { kind, network: 'azzurra' })).toBeNull();
    }
  });

  it('refuses a value of the wrong type', () => {
    expect(pushOf('auto_away_debounce_changed', { auto_away_debounce_seconds: '300' })).toBeNull();
    expect(pushOf('auto_away_debounce_changed', { auto_away_debounce_seconds: -1 })).toBeNull();
    expect(pushOf('auto_away_reason_changed', { auto_away_reason: 42 })).toBeNull();
    expect(pushOf('away_nick_suffix_changed', { away_nick_suffix: {} })).toBeNull();
  });

  it('ignores a kind that is not one of the four', () => {
    expect(pushOf('keep_nick_changed', { keep_nick: true })).toBeNull();
  });
});
