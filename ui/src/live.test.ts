import { describe, expect, it } from 'vitest';
import { RANKS, membersFrom, prefixOf } from './live';
describe('the member list', () => {
  it('reads the senior prefix and drops a nick named twice', () => {
    expect(prefixOf(['+', '%'])).toBe('%');
    expect(prefixOf(['~', '@'])).toBe('~');
    expect(prefixOf([])).toBe('');
    expect(prefixOf(undefined)).toBe('');

    const list = membersFrom([
      { nick: 'alice', modes: ['@'] },
      { nick: 'bob', modes: ['+'] },
      { nick: 'alice', modes: ['@', '+'] },
      { nick: '', modes: ['@'] },
    ]);
    expect(list).toEqual([
      { nick: 'alice', mode: '@' },
      { nick: 'bob', mode: '+' },
    ]);
    expect(RANKS[0]).toBe('~');
  });
});
