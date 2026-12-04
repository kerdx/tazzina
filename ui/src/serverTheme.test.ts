import { describe, expect, it } from 'vitest';
import {
  MIN_TEXT_RATIO,
  accentHover,
  accentInk,
  applyServerTheme,
  contrast,
  projected,
  themeNick,
  variablesOf,
} from './serverTheme';

/**
 * What is left of a server theme in the webview: writing the custom properties the
 * door projected, and picking a nick's ink out of them.
 *
 * The projection itself — which of grappa's roles feeds which of our tokens, and why
 * `mode_*` and `mention` have no home here — is `theme_model::theme_variables`, and
 * its tests are the ones that pin it.
 */
function root(): {
  written: Record<string, string>;
  style: { setProperty: (n: string, v: string) => void; removeProperty: (n: string) => void };
} {
  const written: Record<string, string> = {};
  return {
    written,
    style: {
      setProperty(name, value) {
        written[name] = value;
      },
      removeProperty(name) {
        delete written[name];
      },
    },
  };
}

/** The two variables a theme that carries one role writes. */
const projection = {
  '--surface': '#0a0a0a',
  '--canvas': '#0a0a0a',
  '--accent': '#5fafd7',
};

/**
 * What the same row becomes once this module has added the ink that rides the
 * accent: `#5fafd7` is pale, so the ink is near-black and the hover darkens.
 */
const withInk = {
  '--surface': '#0a0a0a',
  '--canvas': '#0a0a0a',
  '--accent': '#5fafd7',
  '--text-on-accent': '#0b0b0b',
  '--accent-hover': '#72b9dc',
  '--accent-fill-hover': '#72b9dc',
};

describe('applyServerTheme', () => {
  it('writes what the projection says, and remembers it for the thread', () => {
    const element = root();
    const written = applyServerTheme(element, projection);
    expect(element.written).toEqual(withInk);
    expect(written).toEqual([
      '--surface',
      '--canvas',
      '--accent',
      '--text-on-accent',
      '--accent-hover',
      '--accent-fill-hover',
    ]);
    // The nick inks are read per bubble, from the store and not from the stylesheet.
    expect(themeNick('vjt')).toBeNull();
  });

  it('clears what the previous theme wrote before writing the next', () => {
    const element = root();
    const first = applyServerTheme(element, projection);
    const second = applyServerTheme(element, { '--surface': '#000000' }, first);
    expect(element.written).toEqual({ '--surface': '#000000' });
    expect(second).toEqual(['--surface']);
  });

  it('derives the ink of the accent on write, and takes it off with the theme', () => {
    const element = root();
    const written = applyServerTheme(element, projection);
    expect(element.written['--text-on-accent']).toBe('#0b0b0b');
    expect(element.written['--accent-hover']).toBe('#72b9dc');
    // «Nessuna» clears the derived three as well: they were part of the projection.
    expect(applyServerTheme(element, null, written)).toEqual([]);
    expect(element.written).toEqual({});
  });

  it('takes off what it wrote itself, without being told which names those were', () => {
    // Both callers passed no `previous`, so the removal loop never ran and «Nessuna» left
    // the theme on `<html>` while saying there was none. The module keeps the list now.
    const element = root();
    applyServerTheme(element, projection);
    applyServerTheme(element, { '--surface': '#000000' });
    expect(element.written).toEqual({ '--surface': '#000000' });
    expect(applyServerTheme(element, null)).toEqual([]);
    expect(element.written).toEqual({});
  });

  it('clears everything for «no server theme», store included', () => {
    const element = root();
    const written = applyServerTheme(element, { '--nick-4': '#abcde0', ...projection });
    expect(themeNick('vjt')).toBe('#abcde0');
    expect(applyServerTheme(element, null, written)).toEqual([]);
    expect(element.written).toEqual({});
    expect(themeNick('vjt')).toBeNull();
  });
});

describe('projected', () => {
  it('gives a pale accent a dark ink and a dark accent a white one', () => {
    expect(accentInk('#5fafd7')).toBe('#0b0b0b');
    expect(accentInk('#0a0a0a')).toBe('#ffffff');
    // The server's own default palette is the case that was broken: white on it is
    // 2.44:1, which is under every floor this app measures against.
    expect(contrast('#ffffff', '#5fafd7')).toBeCloseTo(2.44, 2);
    const ink = accentInk('#5fafd7') as string;
    expect(contrast(ink, '#5fafd7')).toBeGreaterThanOrEqual(MIN_TEXT_RATIO);
  });

  it('picks the better of the two inks, never the worse one', () => {
    for (const accent of ['#5fafd7', '#0a0a0a', '#ff453a', '#2f9e44', '#ffffff', '#808080']) {
      const ink = accentInk(accent) as string;
      const other = ink === '#ffffff' ? '#0b0b0b' : '#ffffff';
      const picked = contrast(ink, accent) as number;
      expect(picked).toBeGreaterThanOrEqual(contrast(other, accent) as number);
      // …and the pair it picks is one a label can be read in.
      expect(picked).toBeGreaterThanOrEqual(MIN_TEXT_RATIO);
    }
  });

  it('writes the ink and the two hover fills, and lets a sent value win', () => {
    const out = projected(projection);
    expect(out['--text-on-accent']).toBe('#0b0b0b');
    expect(out['--accent-hover']).toBe('#72b9dc');
    expect(out['--accent-fill-hover']).toBe('#72b9dc');
    // A row that already carries an ink keeps it: the door is allowed to take over.
    const sent = projected({ '--accent': '#5fafd7', '--text-on-accent': '#123456' });
    expect(sent['--text-on-accent']).toBe('#123456');
    // Nothing to derive from a row with no accent, and nothing invented for a value
    // the vocabulary should have refused.
    expect(projected({ '--surface': '#000000' })).toEqual({ '--surface': '#000000' });
    expect(projected({ '--accent': 'rebeccapurple' })).toEqual({
      '--accent': 'rebeccapurple',
    });
  });

  it('moves the hover away from the ink, so hovering never costs contrast', () => {
    for (const accent of ['#5fafd7', '#0a0a0a', '#2f9e44']) {
      const ink = accentInk(accent) as string;
      const hover = accentHover(accent, ink) as string;
      expect(hover).not.toBe(accent);
      expect(contrast(ink, hover) as number).toBeGreaterThanOrEqual(
        contrast(ink, accent) as number,
      );
    }
    // Down for a white ink, up for a dark one: the accent walks away from its label.
    expect(accentHover('#0a0a0a', '#ffffff')).toBe('#090909');
    expect(accentHover('#5fafd7', '#0b0b0b')).toBe('#72b9dc');
  });
});

describe('variablesOf', () => {
  it('reads the projection off a row, and nothing off a row without one', () => {
    expect(variablesOf({ id: 1, variables: projection })).toEqual(projection);
    expect(variablesOf({ id: 1, payload: { colors: {} } })).toBeNull();
    expect(variablesOf({ id: 1, variables: {} })).toBeNull();
    expect(variablesOf(null)).toBeNull();
  });
});

describe('themeNick', () => {
  it('picks one of the sixteen slots, and the same slot for the same nick', () => {
    // `theme_model::nick_slot` pins these two: the same name must land in the same
    // slot on both sides of the wire, or one person is two colours.
    applyServerTheme(root(), { '--nick-4': '#111111', '--nick-14': '#222222' });
    expect(themeNick('vjt')).toBe('#111111');
    expect(themeNick('anna')).toBe('#222222');
    expect(themeNick('x')).toBeNull();
  });
});
