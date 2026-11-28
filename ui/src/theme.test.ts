import { describe, expect, it } from 'vitest';
import {
  THEME_COPY,
  THEMES,
  applyTheme,
  initialTheme,
  isTheme,
  nextTheme,
  themeAttributes,
  themeMeta,
} from './theme';
import type { Theme, ThemeRoot } from './theme';
import { t } from './i18n';

function stubRoot(): ThemeRoot & { attributes: Record<string, string> } {
  const attributes: Record<string, string> = {};
  return {
    attributes,
    style: { colorScheme: '' },
    setAttribute(name, value) {
      attributes[name] = value;
    },
  };
}

describe('the six themes', () => {
  it('offers every id the stylesheets define, and no others', () => {
    expect(THEMES.map((theme) => theme.id)).toEqual([
      'dark',
      'light',
      'irssi-dark',
      'irssi-light',
      'macos-dark',
      'macos-light',
    ]);
  });

  it('accepts only those ids, case and partial names included', () => {
    for (const theme of THEMES) expect(isTheme(theme.id)).toBe(true);
    for (const junk of ['', 'Dark', 'macos', 'macos-dark ', null, 42, undefined]) {
      expect(isTheme(junk)).toBe(false);
    }
  });

  it('never repeats a scheme/skin pair, so a skin is skin-deep not a rename', () => {
    const pairs = THEMES.map((theme) => `${theme.scheme}/${theme.skin}`);
    expect(new Set(pairs).size).toBe(THEMES.length);
  });

  it('splits every theme into a scheme and a skin', () => {
    expect(themeAttributes('dark')).toEqual({
      'data-theme': 'dark',
      'data-scheme': 'dark',
      'data-skin': 'classic',
    });
    expect(themeAttributes('macos-light')).toEqual({
      'data-theme': 'macos-light',
      'data-scheme': 'light',
      'data-skin': 'macos',
    });
  });

  it('keeps a label and a hint for every entry, so the picker never renders a blank', () => {
    for (const theme of THEMES) {
      const copy = THEME_COPY[theme.id];
      expect(t(copy.label).length).toBeGreaterThan(0);
      expect(t(copy.hint).length).toBeGreaterThan(0);
      // A key that resolved to itself would print `shell.theme.…` in the menu.
      expect(t(copy.label)).not.toBe(copy.label);
    }
  });
});

describe('initialTheme', () => {
  it('lets an explicit ?theme= win over the stored choice', () => {
    expect(initialTheme({ fromUrl: 'light', stored: 'dark', prefersDark: true })).toBe('light');
  });

  it('falls back to what was stored when the URL says nothing useful', () => {
    expect(initialTheme({ fromUrl: null, stored: 'macos-dark', prefersDark: false })).toBe(
      'macos-dark',
    );
    expect(initialTheme({ fromUrl: 'boh', stored: 'macos-dark' })).toBe('macos-dark');
  });

  it('uses the system preference on a first run, and dark when it is unknown', () => {
    expect(initialTheme({ prefersDark: false })).toBe('light');
    expect(initialTheme({ prefersDark: true })).toBe('dark');
    expect(initialTheme({})).toBe('dark');
  });

  it('ignores a stored value from a future or renamed theme', () => {
    expect(initialTheme({ stored: 'solarized', prefersDark: false })).toBe('light');
  });
});

describe('applyTheme', () => {
  it('writes all three attributes and the native colour scheme', () => {
    const root = stubRoot();
    applyTheme(root, 'macos-light');
    expect(root.attributes).toEqual({
      'data-theme': 'macos-light',
      'data-scheme': 'light',
      'data-skin': 'macos',
    });
    expect(root.style.colorScheme).toBe('light');
  });

  it('leaves no stale attribute behind when the skin changes back', () => {
    const root = stubRoot();
    applyTheme(root, 'macos-dark');
    applyTheme(root, 'light');
    expect(root.attributes['data-skin']).toBe('classic');
    expect(root.style.colorScheme).toBe('light');
  });
});

describe('nextTheme', () => {
  it('cycles through all six and comes back to the first', () => {
    const seen: Theme[] = [];
    let current: Theme = 'dark';
    for (let step = 0; step < THEMES.length; step += 1) {
      seen.push(current);
      current = nextTheme(current);
    }
    expect(seen).toEqual(['dark', 'light', 'irssi-dark', 'irssi-light', 'macos-dark', 'macos-light']);
    expect(current).toBe('dark');
  });
});

describe('themeMeta', () => {
  it('never throws on an id that is no longer a theme', () => {
    expect(t(THEME_COPY[themeMeta('dark').id].label)).toBe('Notte');
    expect(themeMeta('gone' as Theme).id).toBe('dark');
  });
});
