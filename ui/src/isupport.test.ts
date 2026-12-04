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

  it('folds ASCII and nothing else, as the Rust twin does', () => {
    // A name goes on the wire as bytes and the network's `CASEMAPPING` is `ascii`:
    // `isupport::fold_by` calls `to_ascii_lowercase`, so `É` stays `É`. JavaScript's
    // `toLowerCase()` folded the Unicode way, and `/msg #café` then matched a window
    // the server considers another one.
    expect(foldBy('#CAFÉ', 'ascii')).toBe('#cafÉ');
    expect(foldBy('#café', 'ascii')).toBe('#café');
    // What folds is the ASCII letters, and only them: two spellings that differ in an
    // accent are two windows on the wire, and must be two here.
    expect(sameName('#CAFÉ', '#cafÉ', 'ascii')).toBe(true);
    expect(sameName('#café', '#cafÉ', 'ascii')).toBe(false);
    expect(sameName('#café', '#CAFÉ', 'ascii')).toBe(false);
    // A lowercase `é` and an uppercase `É` are not one name either way round.
    expect(sameName('pippé', 'PIPPÉ', 'strict-rfc1459')).toBe(false);
    expect(foldBy('ÀNNÀ', 'rfc1459')).toBe('ÀnnÀ');
    // The bracket fold is unaffected by the case fold it rides on.
    expect(foldBy('Anna[', 'rfc1459')).toBe('anna{');
    expect(foldBy('Anna~', 'rfc1459')).toBe('anna^');
    expect(foldBy('Anna~', 'strict-rfc1459')).toBe('anna~');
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
