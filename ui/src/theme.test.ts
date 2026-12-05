import { describe, expect, it } from 'vitest';
import {
  STYLES,
  THEME_COPY,
  THEMES,
  applyStyle,
  applyTheme,
  initialTheme,
  isStyle,
  isTheme,
  styleOfTheme,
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

describe('the eighteen palettes', () => {
  it('offers every id the stylesheets define, and no others', () => {
    expect(THEMES.map((theme) => theme.id)).toEqual([
      'dark',
      'light',
      'irssi-dark',
      'irssi-light',
      'macos-dark',
      'macos-light',
      'solarized-dark',
      'solarized-light',
      'gruvbox-dark',
      'gruvbox-light',
      'sux',
      'mirc-light',
      'nord',
      'dracula',
      'monokai',
      'tokyo-night',
      'catppuccin-mocha',
      'one-dark',
    ]);
  });

  it('accepts only those ids, case and partial names included', () => {
    for (const theme of THEMES) expect(isTheme(theme.id)).toBe(true);
    for (const junk of ['', 'Dark', 'macos', 'macos-dark ', null, 42, undefined]) {
      expect(isTheme(junk)).toBe(false);
    }
  });

  it('never repeats an id, and names the scheme of each', () => {
    expect(new Set(THEMES.map((theme) => theme.id)).size).toBe(THEMES.length);
    // The palette names the light or the dark half of its own family, and that is
    // the only thing it says: the grammar is `display.style` (`applyStyle`).
    for (const theme of THEMES) {
      expect(theme.scheme).toBe(theme.id.endsWith('-light') || theme.id === 'light' ? 'light' : 'dark');
    }
  });

  it('writes two attributes and no grammar', () => {
    expect(themeAttributes('dark')).toEqual({ 'data-theme': 'dark', 'data-scheme': 'dark' });
    expect(themeAttributes('macos-light')).toEqual({
      'data-theme': 'macos-light',
      'data-scheme': 'light',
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

  it('accepts the imported gallery by its own id', () => {
    expect(initialTheme({ stored: 'catppuccin-mocha' })).toBe('catppuccin-mocha');
    expect(initialTheme({ fromUrl: 'one-dark', stored: 'light' })).toBe('one-dark');
  });
});

describe('applyTheme and applyStyle', () => {
  it('writes the palette, the scheme and the native colour scheme', () => {
    const root = stubRoot();
    applyTheme(root, 'macos-light');
    expect(root.attributes).toEqual({ 'data-theme': 'macos-light', 'data-scheme': 'light' });
    expect(root.style.colorScheme).toBe('light');
  });

  it('lets a palette change and leave the grammar alone, in both directions', () => {
    const root = stubRoot();
    applyStyle(root, 'macos');
    applyTheme(root, 'nord');
    expect(root.attributes['data-skin']).toBe('macos');
    expect(root.attributes['data-theme']).toBe('nord');
    // The pair that used to be welded together: Apple's grammar on a palette that
    // has nothing to do with Apple, and a terminal on it too.
    applyStyle(root, 'irc');
    expect(root.attributes['data-skin']).toBe('irc');
    expect(root.style.colorScheme).toBe('dark');
    applyTheme(root, 'mirc-light');
    expect(root.attributes['data-skin']).toBe('irc');
    expect(root.style.colorScheme).toBe('light');
  });

  it('accepts the three grammars and nothing else', () => {
    for (const style of STYLES) expect(isStyle(style)).toBe(true);
    for (const junk of ['', 'Classic', 'irssi', 'mac', null, 3, undefined]) {
      expect(isStyle(junk)).toBe(false);
    }
  });

  it('reads an old palette as the grammar it used to buy', () => {
    expect(styleOfTheme('macos-dark')).toBe('macos');
    expect(styleOfTheme('macos-light')).toBe('macos');
    expect(styleOfTheme('irssi-dark')).toBe('irc');
    expect(styleOfTheme('irssi-light')).toBe('irc');
    // A palette that never carried a grammar, including the imported ones.
    expect(styleOfTheme('dark')).toBe('bubbles');
    expect(styleOfTheme('nord')).toBe('bubbles');
    expect(styleOfTheme('sux')).toBe('bubbles');
  });
});

describe('themeMeta', () => {
  it('never throws on an id that is no longer a theme', () => {
    expect(t(THEME_COPY[themeMeta('dark').id].label)).toBe('Notte');
    expect(themeMeta('gone' as Theme).id).toBe('dark');
  });
});
