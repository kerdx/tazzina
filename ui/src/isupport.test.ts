import { describe, expect, it } from 'vitest';
import {
  channelModes,
  DEFAULT_RANKS,
  modeOfSigil,
  prefixIn,
  ranksOf,
  takesArgument,
} from './isupport';
import type { Isupport } from './isupport';

/**
 * A table as the fold hands it over, not as a payload parses into one.
 *
 * The fold itself is `crates/tazzina-core/src/isupport.rs` now — the frame is
 * built into the window on the Rust side, and `state.rs` is the only caller. Its
 * ten tests carry the rules this file used to pin (a wrong frame dropped whole, a
 * rank order that names a missing letter refused, an absent length read as «not
 * advertised» and never as zero), so what is left here is the readers: given a
 * table, what do they answer.
 */
const table = (over: Partial<Isupport> = {}): Isupport => ({
  chanmodes: { a: ['b', 'e', 'I'], b: ['k'], c: ['l'], d: ['i', 'm', 'n', 's', 't'] },
  prefix: { q: '~', a: '&', o: '@', h: '%', v: '+' },
  prefixOrder: ['q', 'a', 'o', 'h', 'v'],
  chantypes: ['#', '&'],
  listModesQueryable: ['b', 'e', 'I'],
  maxlist: { b: 100 },
  nicklen: 30,
  channellen: 50,
  topiclen: 300,
  casemapping: 'ascii',
  frameBudgetBase: 400,
  network: 'Azzurra',
  ...over,
});

describe('ranksOf', () => {
  it('answers the network’s own order, highest first', () => {
    expect(ranksOf(table())).toEqual(['~', '&', '@', '%', '+']);
    expect(ranksOf(table({ prefix: { o: '@', v: '+' }, prefixOrder: ['o', 'v'] }))).toEqual([
      '@',
      '+',
    ]);
  });

  it('answers the wide default before any 005: a window is never unranked', () => {
    expect(ranksOf(null)).toEqual([...DEFAULT_RANKS]);
    expect(ranksOf(table({ prefix: {}, prefixOrder: [] }))).toEqual([...DEFAULT_RANKS]);
  });
});

describe('prefixIn', () => {
  it('picks the most senior sigil the nick holds', () => {
    expect(prefixIn(['+', '@'], ['@', '%', '+'])).toBe('@');
    expect(prefixIn(['+'], ['@', '%', '+'])).toBe('+');
  });

  it('answers nothing for a nick with no modes, and for modes outside the set', () => {
    expect(prefixIn(undefined, ['@', '+'])).toBe('');
    expect(prefixIn([], ['@', '+'])).toBe('');
    // A founder sigil on a network that does not advertise it is not a rank here.
    expect(prefixIn(['~'], ['@', '+'])).toBe('');
  });
});

describe('modeOfSigil and the mode table', () => {
  it('turns a sigil back into the letter that grants it', () => {
    expect(modeOfSigil(table(), '~')).toBe('q');
    expect(modeOfSigil(table(), '!')).toBeNull();
    expect(modeOfSigil(null, '@')).toBeNull();
  });

  it('groups the channel modes by kind, and says which take a value', () => {
    expect(channelModes(table()).find((row) => row.letter === 'k')?.kind).toBe('b');
    expect(takesArgument(table(), 'k')).toBe(true);
    expect(takesArgument(table(), 'l')).toBe(true);
    expect(takesArgument(table(), 'i')).toBe(false);
  });

  it('offers no letter at all before the network has spoken', () => {
    // An empty table is the honest answer: a dialog of guessed letters would
    // send modes the ircd refuses.
    expect(channelModes(null)).toEqual([]);
    expect(takesArgument(null, 'i')).toBe(false);
  });
});
