import { describe, expect, it } from 'vitest';
import { styleOf } from './components/RichText';
import type { Run } from './types';

const run = (over: Partial<Run> = {}): Run => ({
  text: 'ciao',
  bold: false,
  italic: false,
  underline: false,
  strikethrough: false,
  monospace: false,
  reverse: false,
  ...over,
});

describe('the style a run asks for', () => {
  it('draws nothing for a run that asks for nothing', () => {
    expect(styleOf(run())).toBeUndefined();
  });

  it('keeps the colours the sender gave, as they were given', () => {
    expect(styleOf(run({ fg: '#ff0000' }))).toEqual({ color: '#ff0000' });
    expect(styleOf(run({ fg: '#ff0000', bg: '#00ff00' }))).toEqual({
      color: '#ff0000',
      backgroundColor: '#00ff00',
    });
  });

  it('swaps the pair the sender gave when the run is reverse', () => {
    expect(styleOf(run({ reverse: true, fg: '#ff0000', bg: '#00ff00' }))).toEqual({
      color: '#00ff00',
      backgroundColor: '#ff0000',
    });
  });

  it('paints the palette’s own pair, backwards, when reverse has no colours', () => {
    // `\x16` is a toggle of its own (`mirc.rs`): the inverse of «primary ink on the
    // surface» is «surface ink on the primary ink», which is legible by construction.
    expect(styleOf(run({ reverse: true }))).toEqual({
      color: 'var(--surface)',
      backgroundColor: 'var(--text-primary)',
    });
  });

  it('takes the missing half of a reverse pair from the palette', () => {
    // Ink given, ground default: the ground of the inverse is the palette's ink.
    expect(styleOf(run({ reverse: true, fg: '#ff0000' }))).toEqual({
      color: 'var(--surface)',
      backgroundColor: '#ff0000',
    });
    // Ground given, ink default: the ink of the inverse is the sender's ground, and the
    // ground behind it is the palette's ink rather than whatever the bubble was.
    expect(styleOf(run({ reverse: true, bg: '#0000ff' }))).toEqual({
      color: '#0000ff',
      backgroundColor: 'var(--text-primary)',
    });
  });

  it('carries the attributes, including monospace, on the palette’s own font token', () => {
    expect(styleOf(run({ bold: true, italic: true, underline: true, monospace: true }))).toEqual({
      fontWeight: 600,
      fontStyle: 'italic',
      textDecoration: 'underline',
      fontFamily: 'var(--font-mono)',
    });
    expect(styleOf(run({ underline: true, strikethrough: true }))).toEqual({
      textDecoration: 'underline line-through',
    });
  });
});

describe('the tokens this module names', () => {
  it('are palette roles, and every one of them is spelled the way the palette spells it', () => {
    // The declarations above are the whole list `styleOf` can emit; a token that does not
    // exist (`--mono`, `--bubble`) drops at computed-value time and paints nothing. These
    // are the names `ui/src/tokens.css` defines — `--text-primary`, `--surface`,
    // `--font-mono` — and a rename here without one there fails this test.
    const emitted = [
      styleOf(run({ reverse: true })),
      styleOf(run({ reverse: true, fg: '#ff0000' })),
      styleOf(run({ reverse: true, bg: '#0000ff' })),
      styleOf(run({ monospace: true })),
    ].flatMap((style) => Object.values(style ?? {}));
    const named = new Set(
      emitted
        .filter((value): value is string => typeof value === 'string')
        .map((value) => /var\((--[a-z0-9-]+)\)/.exec(value)?.[1])
        .filter((token): token is string => token !== undefined),
    );
    expect([...named].sort()).toEqual(['--font-mono', '--surface', '--text-primary']);
  });
});
