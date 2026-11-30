import { describe, expect, it } from 'vitest';
import { isNavKey, nextRow } from './listNav';

// The contract: a listbox walked by the arrow keys, entered at its edge, and not
// wrapped at the ends.

describe('nextRow', () => {
  it('moves one row down and one row up, and stops at both ends', () => {
    expect(nextRow(1, 5, 'ArrowDown')).toBe(2);
    expect(nextRow(1, 5, 'ArrowUp')).toBe(0);
    expect(nextRow(4, 5, 'ArrowDown')).toBe(4);
    expect(nextRow(0, 5, 'ArrowUp')).toBe(0);
  });

  it('enters the list at the edge the key comes from', () => {
    // Nothing focused yet: down is the first row, up is the last.
    expect(nextRow(-1, 5, 'ArrowDown')).toBe(0);
    expect(nextRow(-1, 5, 'ArrowUp')).toBe(4);
  });

  it('takes Home and End to the ends', () => {
    expect(nextRow(3, 5, 'Home')).toBe(0);
    expect(nextRow(1, 5, 'End')).toBe(4);
  });

  it('has nothing to focus in an empty list', () => {
    expect(nextRow(0, 0, 'ArrowDown')).toBe(-1);
    expect(nextRow(-1, 0, 'Home')).toBe(-1);
  });

  it('recovers when the row it was told about is gone', () => {
    // A window can disappear under the focus: the index is stale, not a crash.
    expect(nextRow(9, 3, 'ArrowDown')).toBe(0);
    expect(nextRow(9, 3, 'ArrowUp')).toBe(2);
  });
});

describe('isNavKey', () => {
  it('claims the four keys and nothing else', () => {
    expect(['ArrowDown', 'ArrowUp', 'Home', 'End'].every(isNavKey)).toBe(true);
    expect(isNavKey('Tab')).toBe(false);
    expect(isNavKey('Enter')).toBe(false);
  });
});
