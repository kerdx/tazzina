import { describe, expect, it } from 'vitest';
import { WIDE_CHANTYPES, foldBy, isChannelName, sameName } from './isupport';

describe('folding a name the way the network folds it', () => {
  it('folds brackets on the two rfc1459 spellings, and the tilde only on one', () => {
    // The value a 005 publishes is `strict-rfc1459`. Read backwards — `rfc1459-strict` —
    // it fell through to the ASCII fold and `anna[` stopped being `anna{` on a network
    // that says they are one person.
    expect(sameName('anna[', 'anna{', 'strict-rfc1459')).toBe(true);
    expect(sameName('anna~', 'anna^', 'strict-rfc1459')).toBe(false);
    expect(sameName('anna~', 'anna^', 'rfc1459')).toBe(true);
    expect(sameName('anna[', 'anna{', 'ascii')).toBe(false);
    expect(foldBy('Anna', undefined)).toBe('anna');
  });
});

describe('is this a channel', () => {
  it('asks the network, and guesses the wide set when it has not said', () => {
    expect(isChannelName('#tazzina', ['#'])).toBe(true);
    expect(isChannelName('&altro', ['#', '&'])).toBe(true);
    // A network that publishes `+`: a `#&` guess made this a conversation with a nick.
    expect(isChannelName('+prova', ['#', '+'])).toBe(true);
    expect(isChannelName('+prova', ['#'])).toBe(false);
    // Nothing published at all: the RFC 2812 wide set, which is what a network that
    // said nothing has.
    expect(isChannelName('!gruppo', undefined)).toBe(true);
    expect(WIDE_CHANTYPES).toEqual(['#', '&', '+', '!']);
    expect(isChannelName('pippo', ['#'])).toBe(false);
    expect(isChannelName('', ['#'])).toBe(false);
  });
});
