import { describe, expect, it } from 'vitest';
import { umodeChange, umodeRows, umodesLine } from './umodes';

describe('umodeRows', () => {
  it('draws the supported letters, in the network order', () => {
    expect(umodeRows(['i', 'w', 'g'], [])).toEqual([
      { letter: 'i', on: false },
      { letter: 'w', on: false },
      { letter: 'g', on: false },
    ]);
  });

  it('marks the ones that are set now', () => {
    expect(umodeRows(['i', 'w'], ['w'])).toEqual([
      { letter: 'i', on: false },
      { letter: 'w', on: true },
    ]);
  });

  it('keeps a mode we are in even when the table does not name it', () => {
    // `+r` on a network whose 005 never listed it: it is on, and a dialog that
    // hid it would offer no way to turn it off.
    expect(umodeRows(['i'], ['r'])).toEqual([
      { letter: 'i', on: false },
      { letter: 'r', on: true },
    ]);
  });

  it('strips the signs a wire string may carry and de-duplicates', () => {
    expect(umodeRows(['+i', '-w', 'i'], ['+i'])).toEqual([
      { letter: 'i', on: true },
      { letter: 'w', on: false },
    ]);
  });

  it('answers nothing before the network has said anything', () => {
    expect(umodeRows(undefined, undefined)).toEqual([]);
    expect(umodeRows([], [] as string[])).toEqual([]);
  });
});

describe('umodeChange', () => {
  it('sends nothing when nothing moved', () => {
    expect(umodeChange(['i'], { i: true })).toBeNull();
    expect(umodeChange([], {})).toBeNull();
  });

  it('adds and removes in one set', () => {
    expect(umodeChange(['w'], { i: true, w: false })).toBe('+i-w');
  });

  it('only adds when nothing is coming off, and only removes otherwise', () => {
    expect(umodeChange([], { i: true })).toBe('+i');
    expect(umodeChange(['i'], { i: false })).toBe('-i');
  });

  it('ignores letters the switch was never given', () => {
    expect(umodeChange(['i'], { i: true, w: false })).toBeNull();
  });
});

describe('umodesLine', () => {
  it('reads the set that is on', () => {
    expect(umodesLine(['i', 'w'])).toBe('+iw');
    expect(umodesLine([])).toBe('+');
    expect(umodesLine(undefined)).toBe('+');
  });
});
