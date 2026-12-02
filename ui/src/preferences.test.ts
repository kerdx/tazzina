import { describe, expect, it } from 'vitest';
import {
  awayKey,
  filterPreferences,
  INLINE_LIMIT,
  PREFERENCES,
  PREFERENCE_KEYS,
  usesMenu,
} from './preferences';
import type { Capabilities } from './preferences';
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
    // look 4, list 3, alerts 2, watch 2, ignore 2, servers 2, connection 7 —
    // one group each, in order. Connection gained `credentials`: the second
    // factor, the client tokens and the share link are about what the account is.
    expect(sections.flatMap((section) => section.preferences)).toHaveLength(
      4 + 3 + 2 + 2 + 2 + 2 + 7,
    );
  });

  it('matches the words of a row, of its note and of its choices', () => {
    const theme = filterPreferences('macOS', label).flatMap((section) => section.preferences);
    expect(theme.map((preference) => preference.id)).toEqual(['theme']);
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
