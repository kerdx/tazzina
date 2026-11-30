import { describe, expect, it } from 'vitest';
import {
  channelModes,
  DEFAULT_RANKS,
  foldIsupport,
  modeOfSigil,
  prefixIn,
  ranksOf,
  takesArgument,
} from './isupport';

/** The payload `Wire.isupport_changed/3` renders for a PREFIX-rich network. */
const payload = (over: Record<string, unknown> = {}) => ({
  kind: 'isupport_changed',
  network_id: 7,
  chanmodes_a: ['b', 'e', 'I'],
  chanmodes_b: ['k'],
  chanmodes_c: ['l'],
  chanmodes_d: ['i', 'm', 'n', 's', 't'],
  list_modes_queryable: ['b', 'e', 'I'],
  prefix: { q: '~', a: '&', o: '@', h: '%', v: '+' },
  prefix_order: ['q', 'a', 'o', 'h', 'v'],
  chantypes: ['#', '&'],
  casemapping: 'ascii',
  maxlist: { b: 100 },
  nicklen: 30,
  channellen: 50,
  topiclen: 300,
  network: 'Azzurra',
  frame_budget_base: 400,
  ...over,
});

describe('foldIsupport', () => {
  it('reads the whole table off the payload', () => {
    const table = foldIsupport(payload());
    expect(table).not.toBeNull();
    expect(table?.prefix.o).toBe('@');
    expect(table?.prefixOrder).toEqual(['q', 'a', 'o', 'h', 'v']);
    expect(table?.chanmodes.d).toContain('t');
    expect(table?.nicklen).toBe(30);
    expect(table?.frameBudgetBase).toBe(400);
    expect(table?.network).toBe('Azzurra');
  });

  it('reads an absent length as «not advertised», never as zero', () => {
    const table = foldIsupport(payload({ nicklen: null, channellen: null, topiclen: null }));
    expect(table?.nicklen).toBeNull();
    expect(table?.channellen).toBeNull();
    expect(table?.topiclen).toBeNull();
  });

  it('drops the whole frame when a required list is missing or the wrong shape', () => {
    // Half a table is worse than none: a guessed PREFIX would rank every member
    // of a network the client only thinks it knows.
    expect(foldIsupport(payload({ prefix_order: undefined }))).toBeNull();
    expect(foldIsupport(payload({ chanmodes_a: 'b' }))).toBeNull();
    expect(foldIsupport(payload({ chanmodes_b: ['k', 3] }))).toBeNull();
    expect(foldIsupport(payload({ prefix: { o: 4 } }))).toBeNull();
    expect(foldIsupport(payload({ maxlist: { b: '100' } }))).toBeNull();
  });

  it('drops a rank order that names a letter the map does not carry', () => {
    expect(foldIsupport(payload({ prefix_order: ['q', 'z'] }))).toBeNull();
  });

  it('defaults a casemapping it does not recognise, and a missing NETWORK is null', () => {
    const table = foldIsupport(payload({ casemapping: undefined, network: undefined }));
    expect(table?.casemapping).toBe('ascii');
    expect(table?.network).toBeNull();
  });
});

describe('ranksOf', () => {
  it('answers the network’s own order, highest first', () => {
    expect(ranksOf(foldIsupport(payload()))).toEqual(['~', '&', '@', '%', '+']);
    expect(
      ranksOf(foldIsupport(payload({ prefix: { o: '@', v: '+' }, prefix_order: ['o', 'v'] }))),
    ).toEqual(['@', '+']);
  });

  it('answers the wide default before any 005: a window is never unranked', () => {
    expect(ranksOf(null)).toEqual([...DEFAULT_RANKS]);
    expect(ranksOf(foldIsupport(payload({ prefix: {}, prefix_order: [] })))).toEqual([
      ...DEFAULT_RANKS,
    ]);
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
    const table = foldIsupport(payload());
    expect(modeOfSigil(table, '~')).toBe('q');
    expect(modeOfSigil(table, '!')).toBeNull();
    expect(modeOfSigil(null, '@')).toBeNull();
  });

  it('groups the channel modes by kind, and says which take a value', () => {
    const table = foldIsupport(payload());
    expect(channelModes(table).find((row) => row.letter === 'k')?.kind).toBe('b');
    expect(takesArgument(table, 'k')).toBe(true);
    expect(takesArgument(table, 'l')).toBe(true);
    expect(takesArgument(table, 'i')).toBe(false);
  });

  it('offers no letter at all before the network has spoken', () => {
    // An empty table is the honest answer: a dialog of guessed letters would
    // send modes the ircd refuses.
    expect(channelModes(null)).toEqual([]);
    expect(takesArgument(null, 'i')).toBe(false);
  });
});
