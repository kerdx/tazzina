import { describe, expect, it } from 'vitest';
import { channelTarget, channelsIn, sameChannel, splitChannels } from './channels';
import type { GrappaWindow } from './types';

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

describe('channelTarget', () => {
  const window_ = (over: Partial<GrappaWindow>): GrappaWindow => ({
    id: 'id',
    name: '#canale',
    network: 'azzurra',
    kind: 'channel',
    unread: 0,
    mention: false,
    muted: false,
    e2e: false,
    lastActivity: '',
    members: [],
    ...over,
  });

  it('treats a name as the same channel whatever the case', () => {
    expect(sameChannel('#Prova', '#prova')).toBe(true);
    expect(sameChannel('#prova', '#prova2')).toBe(false);
  });

  it('prefers the window on the network you are looking at', () => {
    const mine = window_({ id: 'a', network: 'azzurra' });
    const other = window_({ id: 'b', network: 'libera' });
    const active = window_({ id: 'c', name: '#altrove', network: 'azzurra' });
    expect(channelTarget([other, mine], active, '#Canale').known?.id).toBe('a');
  });

  it('has a window to travel from even in a DM, so the row is never silent', () => {
    const dm = window_({ id: 'd', name: 'pippo', kind: 'dm' });
    const target = channelTarget([dm], dm, '#nuovo');
    expect(target.known).toBeUndefined();
    expect(target.from?.id).toBe('d');
  });

  it('has no target when there is no window at all', () => {
    expect(channelTarget([], undefined, '#nuovo')).toEqual({});
  });
});
