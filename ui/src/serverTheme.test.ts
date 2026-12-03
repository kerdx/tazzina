import { describe, expect, it } from 'vitest';
import { applyServerTheme, themeNick, variablesOf } from './serverTheme';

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

describe('applyServerTheme', () => {
  it('writes what the projection says, and remembers it for the thread', () => {
    const element = root();
    const written = applyServerTheme(element, projection);
    expect(element.written).toEqual(projection);
    expect(written).toEqual(['--surface', '--canvas', '--accent']);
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
