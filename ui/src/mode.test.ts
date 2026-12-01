import { describe, expect, it } from 'vitest';
import { modeCommand, modeRows, sigilOf } from './mode';
import type { ModeState } from './mode';
import type { Isupport } from './isupport';

// The table the fold would have handed over (`crates/tazzina-core/src/isupport.rs`
// does the folding now), written out here because this file is about the mode
// dialog, not about reading a frame.
const table: Isupport = {
  chanmodes: { a: ['b', 'e', 'I'], b: ['k'], c: ['l'], d: ['i', 'm', 'n', 's', 't'] },
  prefix: { o: '@', h: '%', v: '+' },
  prefixOrder: ['o', 'h', 'v'],
  chantypes: ['#'],
  listModesQueryable: ['b', 'e', 'I'],
  maxlist: {},
  nicklen: null,
  channellen: null,
  topiclen: null,
  casemapping: 'ascii',
  network: null,
  frameBudgetBase: 400,
};

const state = (letters: string[], params: Record<string, string | null> = {}): ModeState => ({
  letters,
  params,
});

describe('modeRows', () => {
  it('lists every letter the network has, with what the channel holds now', () => {
    const rows = modeRows(table, state(['n', 't', 'k'], { k: 'segreta' }));
    expect(rows.map((row) => `${row.letter}${row.on ? '+' : '-'}`)).toEqual([
      'b-',
      'e-',
      'I-',
      'k+',
      'l-',
      'i-',
      'm-',
      'n+',
      's-',
      't+',
    ]);
    expect(rows.find((row) => row.letter === 'k')?.value).toBe('segreta');
    expect(rows.find((row) => row.letter === 'n')?.value).toBeNull();
  });

  it('offers nothing before the network has spoken', () => {
    // A dialog of guessed letters would send modes the ircd refuses.
    expect(modeRows(null, state([]))).toEqual([]);
  });

  it('reads an empty snapshot as a modeless channel, not as unknown', () => {
    expect(modeRows(table, state([])).every((row) => !row.on)).toBe(true);
    expect(modeRows(table, null).every((row) => !row.on)).toBe(true);
  });
});

describe('modeCommand', () => {
  it('sends nothing when the toggles say what the channel already is', () => {
    expect(modeCommand(table, state(['n', 't']), { n: true, t: true })).toBeNull();
    expect(modeCommand(table, state([]), {})).toBeNull();
  });

  it('adds and removes in the network’s own order, adds first', () => {
    // The table order is b e I k l i m n s t: `+i` comes before `+t`, and the
    // two groups in one line are `+…-…`, never interleaved.
    expect(modeCommand(table, state(['n']), { i: true, t: true })).toEqual({
      modes: '+it',
      params: [],
    });
    expect(modeCommand(table, state(['n', 't']), { t: false, n: false })).toEqual({
      modes: '-nt',
      params: [],
    });
    expect(modeCommand(table, state(['n']), { n: true, t: true, i: false })).toEqual({
      modes: '+t',
      params: [],
    });
  });

  it('carries the value the mode takes, and only then', () => {
    // `+k` and `+l` take a parameter; `+i` does not.
    expect(modeCommand(table, state([]), { k: 'segreta', i: true })).toEqual({
      modes: '+ki',
      params: ['segreta'],
    });
    expect(modeCommand(table, state([]), { l: '40' })).toEqual({ modes: '+l', params: ['40'] });
    // A key being replaced is the new value, not the old one.
    expect(modeCommand(table, state(['k'], { k: 'vecchia' }), { k: 'nuova' })).toEqual({
      modes: '+k',
      params: ['nuova'],
    });
  });

  it('drops the limit when removing it, and keeps the key when removing that', () => {
    // `-l` never carries the limit it clears; `-k` carries the key it removes.
    expect(modeCommand(table, state(['l'], { l: '40' }), { l: false })).toEqual({
      modes: '-l',
      params: [],
    });
    expect(modeCommand(table, state(['k'], { k: 'segreta' }), { k: false })).toEqual({
      modes: '-k',
      params: ['segreta'],
    });
  });

  it('never sends a list mask as a mode removal', () => {
    // A ban is cleared by removing its entry, not by `-b`: the mode is a list,
    // and a `-b` with a mask would add a second rule about the same mask id.
    expect(modeCommand(table, state(['b']), { b: false })).toEqual({
      modes: '-b',
      params: [],
    });
  });

  it('ignores a value typed for a mode that does not take one', () => {
    expect(modeCommand(table, state([]), { i: 'ciao' })).toBeNull();
  });
});

describe('sigilOf', () => {
  it('turns a membership letter into its sigil, and a channel mode into nothing', () => {
    expect(sigilOf(table, 'o')).toBe('@');
    expect(sigilOf(table, 'i')).toBeNull();
    expect(sigilOf(null, 'o')).toBeNull();
  });
});
