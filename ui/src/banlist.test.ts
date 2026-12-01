import { describe, expect, it } from 'vitest';
import { BAN_LETTER, lettersFor, removalOf, rowOf } from './banlist';
import type { Isupport } from './isupport';

/**
 * What is left in the webview: the line a click sends, and the two reads that take
 * the session's answer off the frame it arrived on. Which letters a network will
 * answer a list query for, and what a `banlist` entry's row is, are
 * `numerics::letters_of` and `numerics::ban_row`, tested in the crate.
 */
describe('the reads', () => {
  it('takes the row the session wrote on the entry', () => {
    expect(
      rowOf({
        channel: '#prova',
        mode: 'b',
        entry: {
          mask: '*!*@evil.example',
          set_ts: '1795864159',
          ban: { mask: '*!*@evil.example', setter: 'tazzina', at: '1795864159' },
        },
      }),
    ).toEqual({ mask: '*!*@evil.example', setter: 'tazzina', at: '1795864159' });
  });

  it('answers null for a card the session did not read, and for no entry at all', () => {
    // The «empty list» card is a sentence with no entry; an entry that never went
    // through the seam is one no row is known about. Neither draws a button.
    expect(rowOf({ channel: '#prova', mode: 'b', empty: true })).toBeNull();
    expect(rowOf({ channel: '#prova', entry: { ban: null } })).toBeNull();
    expect(rowOf({ channel: '#prova', entry: { mask: '*!*@x' } })).toBeNull();
    expect(rowOf(undefined)).toBeNull();
  });

  it('reads the letters the session narrowed, and none from a table it never saw', () => {
    expect(lettersFor({ listLetters: ['b', 'e', 'I'] } as unknown as Isupport)).toEqual([
      'b',
      'e',
      'I',
    ]);
    expect(lettersFor(null)).toEqual([]);
    expect(lettersFor(undefined)).toEqual([]);
  });
});

describe('removalOf', () => {
  it('sends a ban through the verb that exists for it', () => {
    expect(removalOf('#prova', BAN_LETTER, '*!*@evil.example')).toBe(
      '/unban *!*@evil.example',
    );
  });

  it('writes any other list out as the mode it is', () => {
    // `unban` is a ban removal, not a list removal: `-e` and `-I` have no verb.
    expect(removalOf('#prova', 'e', '*!*@evil.example')).toBe(
      '/mode #prova -e *!*@evil.example',
    );
    expect(removalOf('#prova', 'I', '$a:trusted')).toBe('/mode #prova -I $a:trusted');
  });

  it('defaults to a ban when the card carries no letter, which is what a pre-#1251 server sends', () => {
    expect(removalOf('#prova', '', '*!*@evil.example')).toBe('/unban *!*@evil.example');
  });

  it('answers null rather than composing a line that cannot work', () => {
    expect(removalOf('', 'b', '*!*@x')).toBeNull();
    expect(removalOf('#prova', 'b', '  ')).toBeNull();
    // Not a letter: the mode dialog would take it, the removal would not.
    expect(removalOf('#prova', 'be', '*!*@x')).toBeNull();
    expect(removalOf('#prova', '+b', '*!*@x')).toBeNull();
  });
});
