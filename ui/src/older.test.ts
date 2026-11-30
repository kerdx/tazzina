import { describe, expect, it } from 'vitest';
import { olderRemaining } from './older';

describe('olderRemaining', () => {
  it('says nothing when the server was never asked', () => {
    // No count means the button keeps its old shape rather than claiming «zero».
    expect(olderRemaining(undefined, 40)).toBeNull();
  });

  it('is the rows the thread does not hold yet', () => {
    expect(olderRemaining(120, 50)).toBe(70);
  });

  it('is zero once the whole window is on screen', () => {
    expect(olderRemaining(50, 50)).toBe(0);
  });

  it('never goes negative when the thread holds more than the count', () => {
    // Possible while a page and a count race: the count was read before a page
    // landed. A negative remainder is not a number of rows.
    expect(olderRemaining(50, 63)).toBe(0);
  });

  it('counts an empty thread as nothing held', () => {
    expect(olderRemaining(7, 0)).toBe(7);
  });
});
