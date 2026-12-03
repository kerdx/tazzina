import { describe, expect, it } from 'vitest';
import { complete } from './complete';

// The words Rust hands over (`tazzina_doors::slash::commands()`), trimmed to the
// ones these cases exercise: Tab has no list of its own any more.
const world = {
  nicks: ['tazzina', 'tazzinaro', 'anna', 'vjt'],
  channels: ['#prova', '#provanuova9', '#tazzina'],
  commands: ['join', 'part', 'topic', 'kick', 'ban', 'info'],
};

const at = (draft: string, caret: number | null = null) => complete(draft, caret, world);

describe('complete', () => {
  it('addresses a nick completed at the head of the line', () => {
    // IRC habit: the first word of a line is who you are talking to.
    expect(at('ann')).toEqual({ draft: 'anna: ', caret: 6, matches: 1 });
  });

  it('finishes the word the caret is in, not the half of it to the left', () => {
    // The caret inside a word: `ann|a` is the word `anna`, and Tab must replace the whole
    // word. Appending to the left half produced `ciao anna na`.
    expect(complete('ciao anna', 7, world)?.draft).toBe('ciao anna ');
    expect(complete('ciao anna e poi', 7, world)?.draft).toBe('ciao anna  e poi');
  });

  it('completes a nick mid-sentence without addressing it, and keeps the rest', () => {
    // The caret sits right after `vj`: what follows the caret is not a space,
    // it is a comma, and no space is invented before it.
    const done = at('ciao vj, come va', 7);
    expect(done?.draft).toBe('ciao vjt, come va');
    // Right after the completed name: `ciao vjt|, come va`.
    expect(done?.caret).toBe(8);
  });

  it('finishes the word the caret is in, not the last word of the line', () => {
    const done = at('ciao an, e poi vjt', 7);
    expect(done?.draft).toBe('ciao anna, e poi vjt');
    expect(done?.caret).toBe(9);
  });

  it('matches without case and inserts the spelling the server gave', () => {
    expect(at('VJ')?.draft).toBe('vjt: ');
  });

  it('completes a channel name after the #', () => {
    expect(at('#tazz')?.draft).toBe('#tazzina ');
  });

  it('completes a command only at the head of the line', () => {
    expect(at('/jo')?.draft).toBe('/join ');
    // The same three letters inside a sentence are a word, not a command.
    expect(at('e /jo')).toBeNull();
  });

  it('gives the shared prefix when several names still fit', () => {
    // `tazzina` and `tazzinaro` agree up to `tazzina`; nothing is guessed past it.
    const nicks = at('tazz');
    expect(nicks?.draft).toBe('tazzina');
    expect(nicks?.matches).toBe(2);

    const channels = at('#prov');
    expect(channels?.draft).toBe('#prova');
    expect(channels?.matches).toBe(2);
  });

  it('answers null when the prefix is already everything they share', () => {
    // Tab must keep its own meaning (leave the field) instead of eating the key.
    expect(at('#prova')).toBeNull();
    expect(at('tazzina')).toBeNull();
  });

  it('answers null for a word nobody matches, and for an empty one', () => {
    expect(at('zuzzurellone')).toBeNull();
    expect(at('')).toBeNull();
    expect(at('ciao ')).toBeNull();
  });

  it('treats a caret out of range as the end of the draft', () => {
    expect(at('vj', 999)?.draft).toBe('vjt: ');
    expect(at('vj', -3)?.draft).toBe('vjt: ');
  });

  it('keeps one spelling per name, so case-twins do not double the guess', () => {
    const twins = complete('taz', null, { nicks: ['Tazzina', 'tazzina'], channels: [], commands: [] });
    expect(twins?.matches).toBe(1);
    expect(twins?.draft).toBe('Tazzina: ');
  });
});
