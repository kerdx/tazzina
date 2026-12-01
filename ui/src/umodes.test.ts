import { describe, expect, it } from 'vitest';
import { umodeChange, umodeRowsOf } from './umodes';
import type { GrappaWindow } from './types';

/**
 * The switches themselves are the session's (`roster::umode_rows`, pinned in
 * `crates/tazzina-doors/src/roster.rs`); what stays here is the difference between the
 * switch the reader moved and the mode the server reported, which is the only fact the
 * browser holds.
 */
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

describe('umodeRowsOf', () => {
  const window_ = (over: Record<string, unknown>): GrappaWindow =>
    ({ name: '$server', members: [], ...over }) as unknown as GrappaWindow;

  it('answers the switches the window was handed', () => {
    const window = window_({ umodeRows: [{ letter: 'i', on: true }] });
    expect(umodeRowsOf(window)).toEqual([{ letter: 'i', on: true }]);
  });

  it('answers none for a window the session never decorated', () => {
    // A network that has said nothing, or a window that is not the `$server` one.
    expect(umodeRowsOf(window_({}))).toEqual([]);
  });
});
