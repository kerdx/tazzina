import { describe, expect, it } from 'vitest';
import { BAN_LETTER, lettersFor, removalOf, rowOf } from './banlist';
import type { Isupport } from './isupport';

/**
 * The rules read off `grappa_channel.ex`: `"unban"` is `MODE #chan -b <mask>` and
 * nothing else; any other type-A list (`e`, `I`, `q`…) is removed by writing the
 * mode out — `MODE #chan -<letter> <mask>`. The tests pin the two lines, and the
 * cases where there is no line at all.
 */
describe('rowOf', () => {
  it('reads the mask, setter and timestamp the card carries', () => {
    expect(
      rowOf({
        channel: '#prova',
        mode: 'b',
        entry: { mask: '*!*@evil.example', setter: 'tazzina', set_ts: '1795864159' },
      }),
    ).toEqual({ mask: '*!*@evil.example', setter: 'tazzina', at: '1795864159' });
  });

  it('answers null for the «empty list» card, which is a sentence', () => {
    expect(rowOf({ channel: '#prova', mode: 'b', empty: true })).toBeNull();
  });

  it('answers null when there is no mask to remove', () => {
    expect(rowOf({ channel: '#prova', mode: 'b', entry: {} })).toBeNull();
    expect(rowOf({ channel: '#prova', entry: { mask: '   ' } })).toBeNull();
    expect(rowOf(undefined)).toBeNull();
  });

  it('keeps a setter the server did not send as null, not as an empty string', () => {
    const row = rowOf({ channel: '#prova', entry: { mask: '*!*@x' } });
    expect(row?.setter).toBeNull();
    expect(row?.at).toBeNull();
  });

  it('trims, because a mask with a stray space is a different mask', () => {
    expect(rowOf({ entry: { mask: '  *!*@x  ' } })?.mask).toBe('*!*@x');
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

describe('the letters a list can be asked for', () => {
  const table = (over: Partial<Isupport> = {}): Isupport => ({
    chanmodes: { a: ['b', 'e', 'I'], b: ['k'], c: ['l'], d: ['i', 'm'] },
    prefix: { o: '@', v: '+' },
    prefixOrder: ['o', 'v'],
    chantypes: ['#'],
    listModesQueryable: ['b', 'e', 'I'],
    maxlist: {},
    nicklen: null,
    channellen: null,
    topiclen: null,
    casemapping: 'rfc1459',
    frameBudgetBase: null,
    network: 'azzurra',
    ...over,
  });

  it('is the type-A letters the server says it will answer a list query for', () => {
    expect(lettersFor(table())).toEqual(['b', 'e', 'I']);
  });

  it('offers nothing a published letter cannot be queried as', () => {
    // `q` is a list the network has and does not answer `/banlist q` for: a
    // button there would earn `unsupported_list_mode`, so it is not drawn.
    const half = table({ chanmodes: { a: ['b', 'q'], b: [], c: [], d: [] } });
    expect(lettersFor(half)).toEqual(['b']);
  });

  it('draws no switcher when the 005 never arrived', () => {
    // No table is «I know nothing about this network», and a guessed set of
    // buttons is a guess with a verb behind it.
    expect(lettersFor(null)).toEqual([]);
    expect(lettersFor(undefined)).toEqual([]);
  });
});
