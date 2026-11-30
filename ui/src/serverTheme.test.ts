import { describe, expect, it } from 'vitest';
import {
  applyServerTheme,
  backgroundOf,
  isHex,
  nickColor,
  setThemeColors,
  themeColors,
  themeNick,
  themeVariables,
} from './serverTheme';

/** The 27-key vocabulary, filled with distinct bare hexes. */
function colors(over: Record<string, unknown> = {}): Record<string, unknown> {
  const base: Record<string, unknown> = {
    bg: '#0a0a0a',
    bg_alt: '#111111',
    fg: '#e0e0e0',
    accent: '#5fafd7',
    muted: '#707070',
    border: '#1f1f1f',
    mention: '#2a1f00',
    mode_op: '#d77070',
    mode_halfop: '#d7af5f',
    mode_voiced: '#70d770',
    mode_plain: '#e0e0e0',
  };
  for (let slot = 0; slot < 16; slot += 1) base[`nick_${slot}`] = '#abcde0';
  return { ...base, ...over };
}

function root(): { written: Record<string, string>; style: { setProperty: (n: string, v: string) => void; removeProperty: (n: string) => void } } {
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

describe('isHex', () => {
  it('takes the two bare forms and refuses everything else', () => {
    expect(isHex('#abc')).toBe(true);
    expect(isHex('#AABBCC')).toBe(true);
    // The closed vocabulary is the defence: a colour slot carrying CSS syntax is
    // how a theme becomes a script.
    expect(isHex('red; }body{')).toBe(false);
    expect(isHex('url(https://evil.example/x.png)')).toBe(false);
    expect(isHex('#abcd')).toBe(false);
    expect(isHex(123)).toBe(false);
  });
});

describe('themeVariables', () => {
  it('projects the roles this shell has, and nothing it does not', () => {
    const vars = themeVariables(colors());
    expect(vars['--surface']).toBe('#0a0a0a');
    expect(vars['--canvas']).toBe('#0a0a0a');
    expect(vars['--surface-raised']).toBe('#111111');
    expect(vars['--bubble-in']).toBe('#111111');
    expect(vars['--text-primary']).toBe('#e0e0e0');
    expect(vars['--accent']).toBe('#5fafd7');
    expect(vars['--divider']).toBe('#1f1f1f');
    // Sixteen nick inks, one per slot, are variables here (`Avatar` reads them).
    expect(vars['--nick-0']).toBe('#abcde0');
    expect(vars['--nick-15']).toBe('#abcde0');
    // The sigil inks have no home in this shell, and are not invented into one.
    expect(Object.values(vars)).not.toContain('#d77070');
    // `mention` is a mix over the accent here, never a colour of its own.
    expect(Object.values(vars)).not.toContain('#2a1f00');
  });

  it('drops a value that is not a bare hex instead of writing it', () => {
    const vars = themeVariables(colors({ accent: 'red; }body{}' }));
    expect(vars['--accent']).toBeUndefined();
    // The rest of the theme still applies: one bad slot is not a bad theme.
    expect(vars['--surface']).toBe('#0a0a0a');
  });
});

describe('applyServerTheme', () => {
  it('clears what the previous theme wrote before writing the next', () => {
    const element = root();
    const first = applyServerTheme(element, colors());
    expect(element.written['--accent']).toBe('#5fafd7');
    const second = applyServerTheme(element, colors({ accent: '#ff0000' }), first);
    expect(element.written['--accent']).toBe('#ff0000');
    // Nothing of the first palette is left behind for a role the second lacks.
    const thin = applyServerTheme(element, { bg: '#000000' }, second);
    expect(element.written['--accent']).toBeUndefined();
    expect(element.written['--surface']).toBe('#000000');
    expect(thin).toEqual(['--surface', '--canvas']);
  });

  it('clears everything for «no server theme»', () => {
    const element = root();
    const written = applyServerTheme(element, colors());
    expect(applyServerTheme(element, null, written)).toEqual([]);
    expect(element.written).toEqual({});
  });
});

describe('nickColor', () => {
  it('answers the slot the theme carries, and null otherwise', () => {
    expect(nickColor(3, colors())).toBe('#abcde0');
    expect(nickColor(3, null)).toBeNull();
    expect(nickColor(3, colors({ nick_3: 'not-a-colour' }))).toBeNull();
  });
});

describe('backgroundOf', () => {
  it('reads an uploads slug, with its size and opacity', () => {
    expect(
      backgroundOf({ background: { image_id: 'abcdefghijklmnopqrstuvwxyz', size: 'repeat', opacity: 0.4 } }),
    ).toEqual({ image: 'abcdefghijklmnopqrstuvwxyz', size: 'repeat', opacity: 0.4 });
  });

  it('defaults an absent size to cover and an absent opacity to one', () => {
    expect(backgroundOf({ background: { image_id: 'abc' } })).toEqual({
      image: 'abc',
      size: 'cover',
      opacity: 1,
    });
  });

  it('says nothing for a theme with no background at all', () => {
    expect(backgroundOf({})).toBeNull();
    expect(backgroundOf({ background: { size: 'cover', opacity: 1 } })).toBeNull();
  });
});

describe('the live store', () => {
  // A theme from the server carries the sixteen nick inks; `authorColor` reads
  // this store instead of a prop, because it runs once per bubble.
  const palette = { nick_0: '#111111', nick_1: '#222222' };

  it('picks a slot per nick, and the same slot for the same nick', () => {
    setThemeColors(colors());
    const first = themeNick('vjt');
    expect(first).toBe('#abcde0');
    expect(themeNick('vjt')).toBe(first);
    setThemeColors(null);
  });

  it('answers null for a theme that does not carry the slot', () => {
    setThemeColors(palette);
    // Only two slots are set: a nick that lands anywhere else falls back.
    const inks = new Set(['#111111', '#222222', null]);
    for (const nick of ['vjt', 'anna', 'x', '#tazzina', '']) {
      expect(inks.has(themeNick(nick))).toBe(true);
    }
    setThemeColors(null);
    expect(themeColors()).toBeNull();
  });
});
