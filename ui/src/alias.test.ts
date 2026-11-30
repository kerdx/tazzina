import { describe, expect, it } from 'vitest';
import { MAX_ALIAS_DEPTH, expandAlias, expandLine, substituteAlias } from './alias';

// The grammar is cicchetto's (`slashCommands.ts`), so the cases are the ones that
// distinguish its three rules from each other: append, positional, raw.
describe('substituteAlias', () => {
  it('appends the rest when the template holds no placeholder', () => {
    expect(substituteAlias('whois', 'pippo')).toBe('whois pippo');
    // No rest, no trailing space: `/w` on its own stays one word.
    expect(substituteAlias('whois', '')).toBe('whois');
  });

  it('substitutes positionals, a tail, and the raw rest', () => {
    // `$1 $1` is the reason the placeholder form must NOT append.
    expect(substituteAlias('whois $1 $1', 'pippo pluto')).toBe('whois pippo pippo');
    // `$N-` is the collapsed tail: the Nth argument and every one after it.
    expect(substituteAlias('msg $2-', 'a b c  d')).toBe('msg b c d');
    expect(substituteAlias('kick $2 $1-', 'a b c  d')).toBe('kick b a b c d');
    // `$*` keeps the reader's own spacing; `$1-` collapses it.
    expect(substituteAlias('msg $*', 'pippo   ciao  a tutti')).toBe('msg pippo   ciao  a tutti');
    // A missing argument is empty, not the literal `$2`.
    expect(substituteAlias('mode $2', 'solo')).toBe('mode ');
  });
});

describe('expandAlias', () => {
  it('walks a chain and stops at the first verb that is not an alias', () => {
    const aliases = { w: 'whois', wi: 'w', wii: 'wi' };
    expect(expandAlias('wii', 'pippo', aliases)).toEqual({ verb: 'whois', rest: 'pippo' });
  });

  it('is case-insensitive on the head verb, and tolerates a leading slash', () => {
    expect(expandAlias('W', 'pippo', { w: '/whois' })).toEqual({ verb: 'whois', rest: 'pippo' });
  });

  it('names the chain when an alias expands into itself', () => {
    const loop = expandAlias('a', '', { a: 'a' });
    expect(loop.error).toContain('too deep');
    expect(loop.error).toContain('a →');
  });

  it('gives up at the depth cap rather than looping', () => {
    // A chain one longer than the cap: each definition is legal on its own.
    const chain: Record<string, string> = {};
    for (let index = 0; index <= MAX_ALIAS_DEPTH; index += 1) chain[`a${index}`] = `a${index + 1}`;
    const expanded = expandAlias('a0', '', chain);
    expect(expanded.error).toBeTruthy();
  });

  it('leaves an unknown verb exactly as it was', () => {
    expect(expandAlias('whois', 'pippo', {})).toEqual({ verb: 'whois', rest: 'pippo' });
  });
});

describe('expandLine', () => {
  const aliases = { w: 'whois', ciao: 'msg $1 buongiorno' };

  it('expands a command and leaves text alone', () => {
    expect(expandLine('/w pippo', aliases)).toEqual({ line: '/whois pippo' });
    expect(expandLine('/ciao pippo', aliases)).toEqual({ line: '/msg pippo buongiorno' });
    // A message that happens to start with a word is a message.
    expect(expandLine('w pippo', aliases)).toEqual({ line: 'w pippo' });
  });

  it('keeps a line that expands to itself, spacing and all', () => {
    expect(expandLine('/whois', {})).toEqual({ line: '/whois' });
    expect(expandLine('/whois  pippo ', {})).toEqual({ line: '/whois  pippo ' });
  });

  it('reports a cycle instead of sending something', () => {
    const loop = expandLine('/a', { a: 'a' });
    expect(loop.error).toContain('too deep');
    // The line is handed back untouched, so the caller can say what happened.
    expect(loop.line).toBe('/a');
  });
});
