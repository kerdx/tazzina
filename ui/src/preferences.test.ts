import { describe, expect, it } from 'vitest';
import {
  awayKey,
  DISPLAY_FIELDS,
  displayValues,
  filterPreferences,
  INLINE_LIMIT,
  PREFERENCES,
  PREFERENCE_KEYS,
  usesMenu,
  withDisplayField,
} from './preferences';
import type { Capabilities, DisplayField } from './preferences';
import { DEFAULT_DISPLAY } from './settings';
import { GROUPS } from './preferences';
import { SETTING_ICONS } from './components/settingIcons';
import { it as catalogIt, en as catalogEn } from './locales/shell';
import { isTheme, THEMES } from './theme';
import type { Key } from './i18n';

// The screen's words live across six catalogs; the shell's are the ones this
// screen reads, and the test below pins them.
const italian: Record<string, string> = catalogIt;
const english: Record<string, string> = catalogEn;
const label = (key: Key) => italian[key] ?? key;

describe('filterPreferences', () => {
  it('shows everything for an empty query, one section per group', () => {
    const sections = filterPreferences('', label);
    expect(sections.map((section) => section.group.id)).toEqual(GROUPS.map((group) => group.id));
    // look 5, list 3, alerts 2, watch 2, ignore 2, servers 2, connection 7 —
    // one group each, in order. Look gained `style`: the grammar of a window is a
    // look choice, and it is not the palette's to make. Connection gained
    // `credentials`: the second factor, the client tokens and the share link are
    // about what the account is.
    expect(sections.flatMap((section) => section.preferences)).toHaveLength(
      5 + 3 + 2 + 2 + 2 + 2 + 7,
    );
  });

  it('matches the words of a row, of its note and of its choices', () => {
    // «macOS» is a palette and a grammar, and it is the one word that names both:
    // the search must not hide one of the two rows it is looking for.
    const theme = filterPreferences('macOS', label).flatMap((section) => section.preferences);
    expect(theme.map((preference) => preference.id)).toEqual(['theme', 'style']);
    const notify = filterPreferences('menzioni', label).flatMap((section) => section.preferences);
    expect(notify.map((preference) => preference.id)).toEqual(['notify']);
  });

  it('keeps a row when only its group matches, and drops an empty group', () => {
    const sections = filterPreferences('conversazioni', label);
    expect(sections).toHaveLength(1);
    expect(sections[0].group.id).toBe('list');
  });

  it('answers with nothing for a query nothing says', () => {
    expect(filterPreferences('zzzz', label)).toEqual([]);
  });
});

/** Nothing is reachable: the door before a login. */
const nothing: Capabilities = {
  session: false,
  networks: false,
  aliases: false,
  highlights: false,
  watch: false,
};

describe('awayKey', () => {
  const preference = (id: string) => {
    const found = PREFERENCES.find((candidate) => candidate.id === id);
    if (!found) throw new Error(`no preference ${id}`);
    return found;
  };

  it('sends every REST row to a sentence with no session, and the local ones nowhere', () => {
    // The door draws this screen with no session at all: the panes that talk to
    // the server have to say so, and the ones that only touch the device must
    // not — a switch that works behind an apology is worse than no apology.
    expect(awayKey(preference('network'), nothing)).toBe('shell.pref.network.away');
    expect(awayKey(preference('ignores'), nothing)).toBe('shell.pref.ignores.away');
    expect(awayKey(preference('e2eDevices'), nothing)).toBe('shell.pref.ignores.away');
    expect(awayKey(preference('perform'), nothing)).toBe('shell.pref.perform.away');
    expect(awayKey(preference('vhost'), nothing)).toBe('shell.pref.vhost.away');
    expect(awayKey(preference('aliases'), nothing)).toBe('shell.pref.aliases.away');
    expect(awayKey(preference('watchlist'), nothing)).toBe('shell.pref.watchlist.away');
    expect(awayKey(preference('highlight'), nothing)).toBe('shell.pref.highlight.away');
    expect(awayKey(preference('theme'), nothing)).toBeNull();
    expect(awayKey(preference('servers'), nothing)).toBeNull();
    expect(awayKey(preference('notify'), nothing)).toBeNull();
  });

  it('lets a session draw the panes that need nothing else', () => {
    const session: Capabilities = { ...nothing, session: true };
    expect(awayKey(preference('vhost'), session)).toBeNull();
    expect(awayKey(preference('prefs'), session)).toBeNull();
    expect(awayKey(preference('credentials'), session)).toBeNull();
    // A network is a thing `/boot` answers with, not a thing a token implies.
    expect(awayKey(preference('ignores'), session)).toBe('shell.pref.ignores.away');
    const booted: Capabilities = { ...session, networks: true };
    expect(awayKey(preference('ignores'), booted)).toBeNull();
    expect(awayKey(preference('dccAutoAccept'), booted)).toBeNull();
    expect(awayKey(preference('network'), booted)).toBeNull();
  });

  it('keeps the two socket lists separate from the REST ones', () => {
    const booted: Capabilities = {
      session: true,
      networks: true,
      aliases: true,
      highlights: false,
      watch: false,
    };
    expect(awayKey(preference('aliases'), booted)).toBeNull();
    expect(awayKey(preference('watchlist'), booted)).toBe('shell.pref.watchlist.away');
    expect(awayKey(preference('highlight'), booted)).toBe('shell.pref.highlight.away');
  });
});

describe('the settings a screen draws', () => {
  it('has every word it needs in both languages', () => {
    for (const key of PREFERENCE_KEYS) {
      if (!key.startsWith('shell.')) continue;
      expect(italian[key], `it: ${key}`).toBeTruthy();
      expect(english[key], `en: ${key}`).toBeTruthy();
    }
  });

  it('asks only for glyphs the icon set really has', () => {
    // A row with a missing icon would draw nothing and say nothing about it.
    for (const group of GROUPS) expect(SETTING_ICONS[group.icon]).toBeTypeOf('function');
    for (const preference of PREFERENCES) {
      expect(SETTING_ICONS[preference.icon]).toBeTypeOf('function');
    }
  });

  it('keeps three values as pills and hides the fourth behind a menu', () => {
    // Three is the limit: a row of pills is scannable, a paragraph is not.
    const menu = (id: string) => {
      const preference = PREFERENCES.find((candidate) => candidate.id === id);
      if (!preference) throw new Error(`no preference ${id}`);
      return usesMenu(preference);
    };
    expect(INLINE_LIMIT).toBe(3);
    expect(menu('theme')).toBe(true);
    expect(menu('locale')).toBe(false);
    expect(menu('order')).toBe(false);
    expect(menu('layout')).toBe(false);
  });

  it('never offers a choice without a label, and every row belongs to a group', () => {
    for (const preference of PREFERENCES) {
      expect(GROUPS.map((group) => group.id)).toContain(preference.group);
      if (preference.kind === 'choice') expect(preference.choices?.length).toBeGreaterThan(1);
      else expect(preference.choices).toBeUndefined();
    }
  });

  it('offers exactly the palettes the theme module knows, by their stored id', () => {
    // A choice whose value is not a theme id applies the fallback palette in
    // silence: the row would look chosen and the screen would not change.
    const theme = PREFERENCES.find((preference) => preference.id === 'theme');
    const values = (theme?.choices ?? []).map((choice) => choice.value);
    expect(values).toEqual(THEMES.map((candidate) => candidate.id));
    for (const value of values) expect(isTheme(value), value).toBe(true);
  });
});

describe('the display rows', () => {
  const row = (id: string) => {
    const found = PREFERENCES.find((candidate) => candidate.id === id);
    if (!found) throw new Error(`no preference ${id}`);
    return found;
  };

  it('gives every local row a value to draw and a value it can write back', () => {
    // The screen is handed `displayValues` and every click goes through
    // `withDisplayField`: a row that is missing from one of the two draws with
    // nothing selected and cannot be set. The mIRC codes row was exactly that.
    const values = displayValues(DEFAULT_DISPLAY);
    for (const id of DISPLAY_FIELDS) {
      expect(values[id], id).toBeDefined();
      const choices = row(id).choices ?? [];
      // A switch offers no choice: its two values are the two booleans.
      if (row(id).kind === 'choice') expect(choices.length, id).toBeGreaterThan(1);
      for (const choice of choices) {
        expect(withDisplayField(DEFAULT_DISPLAY, id, choice.value), `${id}=${choice.value}`).not.toBe(
          null,
        );
      }
      expect(withDisplayField(DEFAULT_DISPLAY, id, values[id])).not.toBeNull();
    }
  });

  it('leaves no choice of the device’s own unwired', () => {
    // Every `choice`/`switch` row belongs to one of three owners: the theme hook,
    // the language hook, or the pair above. A fourth kind of row is a row nobody
    // can set, which TypeScript cannot see because `Values` is a `Partial`.
    const own = new Set<string>(['theme', 'locale']);
    const unwired = PREFERENCES.filter(
      (preference) =>
        (preference.kind === 'choice' || preference.kind === 'switch') &&
        !own.has(preference.id) &&
        !DISPLAY_FIELDS.includes(preference.id as DisplayField),
    ).map((preference) => preference.id);
    expect(unwired).toEqual([]);
  });

  it('turns the mIRC codes off, which is the click that did nothing', () => {
    expect(withDisplayField(DEFAULT_DISPLAY, 'format', 'strip')?.format).toBe('strip');
    expect(withDisplayField(DEFAULT_DISPLAY, 'format', 'render')?.format).toBe('render');
  });

  it('refuses a row that is not the display’s, and a value the row does not offer', () => {
    // `null` is «not mine»: the sheet acts on it, so a row cannot fall through a
    // chain of `else if` in silence.
    expect(withDisplayField(DEFAULT_DISPLAY, 'theme', 'dark')).toBeNull();
    expect(withDisplayField(DEFAULT_DISPLAY, 'locale', 'it')).toBeNull();
    expect(withDisplayField(DEFAULT_DISPLAY, 'servers', 'x')).toBeNull();
    expect(withDisplayField(DEFAULT_DISPLAY, 'density', 'minuscola')).toBeNull();
    expect(withDisplayField(DEFAULT_DISPLAY, 'notify', 'yes')).toBeNull();
  });

  it('keeps the switch a boolean and the choices a stored token', () => {
    expect(withDisplayField(DEFAULT_DISPLAY, 'notify', false)?.notify).toBe(false);
    expect(withDisplayField(DEFAULT_DISPLAY, 'startup', 'last')?.startup).toBe('last');
  });
});
