import { describe, expect, it } from 'vitest';
import { lettersOf, modeStrip, stripOf, valuedLetters } from './modeStrip';

/**
 * `channel_modes_changed` carries `{modes: [...letters], params: {letter: value}}`
 * and `live.ts` folds it onto the window. These cases pin what the header may draw:
 * the letters, and **never** a value — `+k`'s value is the channel key.
 */
describe('lettersOf', () => {
  it('keeps the server order and drops duplicates', () => {
    expect(lettersOf({ letters: ['n', 't', 'k', 'n'], params: {} })).toEqual(['n', 't', 'k']);
  });

  it('drops anything that is not a single character', () => {
    expect(lettersOf({ letters: ['n', 'nt', '', 't'], params: {} })).toEqual(['n', 't']);
  });

  it('answers empty for a channel with no modes, and for one that is not a channel', () => {
    expect(lettersOf({ letters: [], params: {} })).toEqual([]);
    expect(lettersOf(undefined)).toEqual([]);
    expect(lettersOf(null)).toEqual([]);
  });
});

describe('modeStrip', () => {
  it('spells the set with a plus, as a human reads it', () => {
    expect(modeStrip({ letters: ['n', 't', 'k'], params: { k: 'segreta' } })).toBe('+ntk');
  });

  it('is empty rather than a bare plus, which would claim a set', () => {
    expect(modeStrip({ letters: [], params: {} })).toBe('');
    expect(modeStrip(undefined)).toBe('');
  });

  it('never puts a value in the strip', () => {
    const strip = modeStrip({ letters: ['k'], params: { k: 'la-chiave' } });
    expect(strip).toBe('+k');
    expect(strip).not.toContain('la-chiave');
  });
});

describe('valuedLetters', () => {
  it('names the letters that have something behind them', () => {
    expect(valuedLetters({ letters: ['n', 't', 'k'], params: { k: 'segreta' } })).toEqual(['k']);
  });

  it('answers empty when nothing has a value', () => {
    expect(valuedLetters({ letters: ['n', 't'], params: {} })).toEqual([]);
  });
});

describe('stripOf', () => {
  it('reads the window it is given', () => {
    expect(stripOf({ channelModes: { letters: ['s'], params: {} } })).toBe('+s');
    expect(stripOf({})).toBe('');
  });
});
