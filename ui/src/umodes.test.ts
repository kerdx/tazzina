import { describe, expect, it } from 'vitest';
import { umodeRowsOf } from './umodes';
import type { GrappaWindow } from './types';

/**
 * The switches themselves are the session's (`roster::umode_rows`, pinned in
 * `crates/tazzina-doors/src/roster.rs`) and so is the line they become
 * (`compose::umode_change`, `crates/tazzina-doors/src/compose.rs`). What is left
 * here is the reader of the rows the seam wrote.
 */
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
