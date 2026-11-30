import { afterEach, describe, expect, it } from 'vitest';
import { LOCALES, initialLocale, isLocale, setLocale, t, tc, translateFor } from './i18n';
import { common } from './locales/common';
import { door } from './locales/door';
import { shell } from './locales/shell';
import { list } from './locales/list';
import { rail } from './locales/rail';
import { commands } from './locales/commands';

const AREAS = [common, door, shell, list, rail, commands];

const placeholders = (text: string) => (text.match(/\{\w+\}/g) ?? []).sort();

afterEach(() => setLocale('it'));

describe('catalogs', () => {
  it('gives every Italian key an English one, and nothing else', () => {
    for (const area of AREAS) {
      expect(Object.keys(area.en).sort()).toEqual(Object.keys(area.it).sort());
    }
  });

  it('never claims the same key in two areas', () => {
    const seen = new Set<string>();
    for (const area of AREAS) {
      for (const key of Object.keys(area.it)) {
        expect(seen.has(key), `${key} is declared twice`).toBe(false);
        seen.add(key);
      }
    }
  });

  it('keeps the placeholders in both languages, or a value goes missing', () => {
    for (const area of AREAS) {
      for (const [key, italian] of Object.entries(area.it)) {
        const english = (area.en as Record<string, string>)[key];
        expect(placeholders(english), `${key} placeholders`).toEqual(placeholders(italian));
      }
    }
  });

  it('leaves no Italian sentence in the English catalogue of the door', () => {
    // `tazzina`, `Token`, `Password` are the same word in both languages; any
    // other identical value is a translation that never happened — which is how
    // the password field once said «la tua password» in English. A placeholder
    // that is a URL shape says the same thing in both, because neither language
    // translates `#`.
    const sameWord = new Set([
      'door.wordmark',
      'door.tokenLabel',
      'door.passwordLabel',
      'door.sharePlaceholder',
    ]);
    for (const [key, italian] of Object.entries(door.it)) {
      if (sameWord.has(key)) continue;
      expect((door.en as Record<string, string>)[key], `${key} is still Italian`).not.toBe(italian);
    }
  });

  it('has no empty text, so no row can render blank', () => {
    for (const area of AREAS) {
      for (const [key, text] of Object.entries(area.it)) {
        expect(text.length, key).toBeGreaterThan(0);
        expect((area.en as Record<string, string>)[key].length, key).toBeGreaterThan(0);
      }
    }
  });
});

describe('initialLocale', () => {
  it('lets an explicit ?lang= win over the stored choice', () => {
    expect(initialLocale({ fromUrl: 'en', stored: 'it', fromBrowser: 'it-IT' })).toBe('en');
  });

  it('then the stored choice', () => {
    expect(initialLocale({ stored: 'en', fromBrowser: 'it-IT' })).toBe('en');
  });

  it('then the browser, by its language part alone', () => {
    expect(initialLocale({ fromBrowser: 'en-GB' })).toBe('en');
    expect(initialLocale({ fromBrowser: 'it-CH' })).toBe('it');
  });

  it('falls back on Italian, the language the app was written in', () => {
    expect(initialLocale({})).toBe('it');
    expect(initialLocale({ fromUrl: 'klingon', stored: 'pirate', fromBrowser: 'fr-FR' })).toBe('it');
  });

  it('only accepts the two languages it has', () => {
    expect(LOCALES.map((locale) => locale.id)).toEqual(['it', 'en']);
    expect(isLocale('en')).toBe(true);
    expect(isLocale('EN')).toBe(false);
  });
});

describe('t', () => {
  it('speaks Italian until told otherwise, then English', () => {
    expect(t('shell.footer')).toBe('Le scelte valgono solo sul tuo dispositivo.');
    setLocale('en');
    expect(t('shell.footer')).toBe('These choices live on your device only.');
  });

  it('fills the values it was given and leaves the others alone', () => {
    expect(t('shell.protocol', { n: 68 })).toBe('protocollo 68');
    expect(t('shell.protocol', {})).toBe('protocollo {n}');
  });

  it('falls back on Italian for a key the chosen language lacks', () => {
    expect(translateFor('en', 'a.key.nobody.wrote')).toBe('a.key.nobody.wrote');
  });

  it('picks the singular and the plural of a count', () => {
    expect(tc('door.noteWindows', 1)).toBe('1 conversazione');
    expect(tc('door.noteWindows', 3)).toBe('3 conversazioni');
    setLocale('en');
    expect(tc('door.noteWindows', 1)).toBe('1 conversation');
    expect(tc('door.noteWindows', 0)).toBe('0 conversations');
  });
});
