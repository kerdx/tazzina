import { describe, expect, it } from 'vitest';
import { missingValues, positionOf, rowState, withToggle } from './modeWants';
import type { ModeRow } from '../mode';

/** One row of the dialog, as `compose::with_mode_rows` writes it. */
const row = (
  letter: string,
  kind: ModeRow['kind'],
  on = false,
  value: string | null = null,
): ModeRow => ({ letter, kind, on, value });

describe('the channel modes a dialog sends', () => {
  it('never sends a value-taking letter as a bare flag', () => {
    // `+k` ticked and nothing typed is `MODE #x +k`, which the ircd answers 461:
    // the dialog has to refuse it, because `mode::command` has no argument to
    // put after the letter.
    const k = row('k', 'b');
    const wanted = { k: withToggle(k, {}, true) };
    expect(wanted.k).toBe('');
    expect(missingValues([k], wanted)).toEqual(['k']);
    expect(positionOf([k], wanted)).toEqual({ k: '' });
  });

  it('sends the value once it is typed, and stops asking for one', () => {
    const k = row('k', 'b');
    const wanted = { k: 'sekret' };
    expect(missingValues([k], wanted)).toEqual([]);
    expect(positionOf([k], wanted)).toEqual({ k: 'sekret' });
    expect(rowState(k, wanted)).toEqual({ on: true, value: 'sekret' });
  });

  it('removes a valued letter with a flag, and keeps the value it had', () => {
    const k = row('k', 'b', true, 'vecchia');
    expect(withToggle(k, {}, false)).toBe(false);
    expect(positionOf([k], { k: withToggle(k, {}, false) })).toEqual({ k: false });
    // Flipped back on: the server's value comes with it, so the line is a `+k` the
    // ircd can read instead of one it refuses.
    expect(rowState(k, { k: withToggle(k, {}, true) })).toEqual({ on: true, value: 'vecchia' });
  });

  it('keeps a switch a boolean and asks it for nothing', () => {
    const i = row('i', 'd');
    expect(withToggle(i, {}, true)).toBe(true);
    expect(positionOf([i], { i: true })).toEqual({ i: true });
    expect(rowState(i, { i: true })).toEqual({ on: true, value: '' });
    expect(missingValues([i], { i: true })).toEqual([]);
  });

  it('leaves an untouched row exactly as the server reported it', () => {
    const rows = [row('i', 'd', true), row('l', 'c', true, '50'), row('b', 'a')];
    // A switch stays on, a type-C letter keeps its value, and a list letter that
    // was never set is «off» — none of the three is a change.
    expect(positionOf(rows, {})).toEqual({ i: true, l: '50', b: false });
    expect(missingValues(rows, {})).toEqual([]);
  });

  it('refuses a valued letter whose field the reader emptied', () => {
    const k = row('k', 'b', true, 'vecchia');
    expect(missingValues([k], { k: '' })).toEqual(['k']);
  });
});
