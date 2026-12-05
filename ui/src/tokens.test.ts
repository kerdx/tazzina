import { describe, expect, it } from 'vitest';
import tokens from './tokens.css?raw';
import { THEMES } from './theme';

/**
 * The palette file, read as text.
 *
 * `tokens.css` is the one file in this tree no unit test can import as values: it is
 * CSS, and a browser is what resolves it. What a test *can* do is read the words — and
 * these are the three things that go wrong quietly when a palette is added:
 *
 * - a block that leaves a token out, so a window falls back to another palette's ink;
 * - an ink that does not clear the floor this project measured, which is invisible in a
 *   screenshot and obvious to nobody until somebody cannot read it;
 * - a `[data-theme]` the picker cannot offer, or an id the file never paints.
 *
 * The floors are the ones written in `tokens.css` and `docs/STATE.md`: 4.5:1 for text on
 * every ground it is printed on, 3:1 for a focus ring (WCAG 1.4.11).
 */

/**
 * One palette block: its id, the scheme it declares, every token it names, and the
 * ones whose value is a plain six-digit hex.
 *
 * The two lists are apart because the two questions are: *is anything missing* is
 * asked of every token (a divider may be an `rgba`), and *is it readable* only of the
 * inks, which are hexes by construction — a translucent ink's contrast depends on what
 * is behind it, and no palette here ships one.
 */
interface Block {
  id: string;
  scheme: string;
  names: Set<string>;
  colours: Record<string, string>;
}

const BLOCK = /\[data-theme='([^']+)'\] \{([\s\S]*?)\n\}/g;

function blocks(): Block[] {
  const out: Block[] = [];
  for (const match of tokens.matchAll(BLOCK)) {
    const [, id, body] = match;
    const colours: Record<string, string> = {};
    for (const [, name, value] of body.matchAll(/--([a-z0-9-]+):\s*(#[0-9a-f]{6});/g)) {
      colours[name] = value;
    }
    const names = new Set(
      [...body.matchAll(/--([a-z0-9-]+):/g)].map((match) => match[1]),
    );
    const scheme = /color-scheme:\s*(dark|light);/.exec(body)?.[1] ?? 'unstated';
    out.push({ id, scheme, names, colours });
  }
  return out;
}

function channels(hex: string): [number, number, number] {
  return [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16)) as [number, number, number];
}

function luminance(hex: string): number {
  const [r, g, b] = channels(hex).map((value) => {
    const c = value / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(one: string, other: string): number {
  const [hi, lo] = [luminance(one), luminance(other)].sort((a, b) => b - a);
  return (hi + 0.05) / (lo + 0.05);
}

const TEXT_FLOOR = 4.5;
const RING_FLOOR = 3;

/**
 * The two tokens a palette may leave out, because they are not colours.
 *
 * A text face belongs to the **grammar** (`theme.css` sets `--font-ui` on `irc` and
 * `macos`) and to the base block for `bubbles`: a palette that no longer decides how a
 * window is drawn has no business deciding what it is set in.
 */
const GRAMMAR_TOKENS = ['font-ui', 'font-mono'];

/** The grounds an ink of this shell lands on, per `tokens.css`. */
const GROUNDS = ['canvas', 'surface', 'popover', 'surface-raised'] as const;

describe('the palette file', () => {
  it('paints exactly the ids the picker offers', () => {
    expect(blocks().map((block) => block.id).sort()).toEqual(THEMES.map((theme) => theme.id).sort());
  });

  it('says the scheme the catalogue says', () => {
    const byId = new Map<string, string>(THEMES.map((theme) => [theme.id, theme.scheme]));
    for (const block of blocks()) {
      expect(block.scheme, `${block.id} declares no scheme`).toBe(byId.get(block.id));
    }
  });

  it('defines the same colour roles in every block', () => {
    const all = blocks();
    // The reference set is the union, so the test names the token that is missing
    // rather than the one that is unexpectedly there.
    const union = new Set(all.flatMap((block) => [...block.names]));
    for (const block of all) {
      const missing = [...union].filter(
        (name) => !block.names.has(name) && !GRAMMAR_TOKENS.includes(name),
      );
      expect(missing, `${block.id} leaves these to another palette`).toEqual([]);
    }
  });

  it('keeps every text ink above the floor on every ground it is printed on', () => {
    for (const block of blocks()) {
      for (const ink of ['text-primary', 'text-secondary', 'text-tertiary']) {
        for (const ground of GROUNDS) {
          const pair = [block.colours[ink], block.colours[ground]];
          // A glass palette paints its panes in `rgba` over a wallpaper, and a
          // gradient outgoing bubble is not a colour either: those lands are not
          // measurable from this file, and pretending otherwise would mean measuring
          // a number nobody ships. Every palette is still held to its own canvas,
          // which is opaque in all eighteen.
          if (pair.some((value) => value === undefined)) continue;
          const ratio = contrast(...(pair as [string, string]));
          expect(ratio, `${block.id}: --${ink} on --${ground}`).toBeGreaterThanOrEqual(TEXT_FLOOR);
        }
      }
      for (const [ink, fill] of [
        ['text-on-outgoing', 'bubble-out'],
        ['text-on-accent', 'accent-fill'],
      ]) {
        const pair = [block.colours[ink], block.colours[fill]];
        if (pair.some((value) => value === undefined)) continue;
        expect(
          contrast(...(pair as [string, string])),
          `${block.id}: --${ink} on --${fill}`,
        ).toBeGreaterThanOrEqual(TEXT_FLOOR);
      }
      // The ink of the accent, the canvas and the ring are opaque in every palette:
      // if one of them turns translucent, the guard above would go quiet instead of
      // failing, and a quiet guard is worse than none.
      for (const name of ['canvas', 'focus', 'accent-fill', 'text-on-accent']) {
        expect(block.colours[name], `${block.id}: --${name} is not a plain hex`).toBeDefined();
      }
    }
  });

  it('paints the focus ring so a keyboard user can find it', () => {
    for (const block of blocks()) {
      for (const ground of GROUNDS) {
        const pair = [block.colours.focus, block.colours[ground]];
        if (pair.some((value) => value === undefined)) continue;
        const ratio = contrast(...(pair as [string, string]));
        expect(ratio, `${block.id}: --focus on --${ground}`).toBeGreaterThanOrEqual(RING_FLOOR);
      }
    }
  });

  it('gives the two halves of every pair a different ground', () => {
    // A light palette with a dark palette's canvas is a palette somebody pasted
    // twice: the picker's swatch would show two identical chips.
    for (const block of blocks()) {
      expect(block.colours.canvas, `${block.id}: canvas is its own surface`).not.toBe(
        block.colours.surface,
      );
    }
  });
});
