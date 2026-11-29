import { describe, expect, it } from 'vitest';
import { channelsIn, splitChannels } from './channels';

describe('channelsIn', () => {
  it('finds a channel in the middle of a sentence', () => {
    expect(channelsIn('ci vediamo in #tazzina dopo')).toEqual(['#tazzina']);
    expect(channelsIn('#prova')).toEqual(['#prova']);
    expect(channelsIn('(#prova)')).toEqual(['#prova']);
    expect(channelsIn('&locale')).toEqual(['&locale']);
  });

  it('leaves the punctuation of the sentence alone', () => {
    expect(channelsIn('vai in #tazzina, poi #prova.')).toEqual(['#tazzina', '#prova']);
    expect(channelsIn('che dice #tazzina?')).toEqual(['#tazzina']);
  });

  it('does not mistake a fragment of a URL for a channel', () => {
    expect(channelsIn('https://example.test/page#sezione')).toEqual([]);
    expect(channelsIn('vedi#canale')).toEqual([]);
    expect(channelsIn('irc://server/#canale')).toEqual([]);
  });

  it('ignores a bare sigil, and repeats only once', () => {
    expect(channelsIn('un # da solo')).toEqual([]);
    expect(channelsIn('#tazzina e ancora #tazzina')).toEqual(['#tazzina']);
  });
});

describe('splitChannels', () => {
  it('cuts a body into plain and channel pieces that rebuild it', () => {
    const text = 'ci vediamo in #tazzina, ok?';
    const pieces = splitChannels(text);
    expect(pieces).toEqual([
      { kind: 'text', value: 'ci vediamo in ' },
      { kind: 'channel', value: '#tazzina' },
      { kind: 'text', value: ', ok?' },
    ]);
    expect(pieces.map((piece) => piece.value).join('')).toBe(text);
  });

  it('returns one plain piece for a body with nothing to recognise', () => {
    expect(splitChannels('ciao a tutti')).toEqual([{ kind: 'text', value: 'ciao a tutti' }]);
  });
});
