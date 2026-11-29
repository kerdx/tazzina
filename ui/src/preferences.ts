import type { Key } from './i18n';

/**
 * The settings, as data.
 *
 * Adding a setting means one entry in `PREFERENCES` plus one line in the values
 * map the dialog is given — not another block of hand-written markup. The screen
 * is a shell that walks this list, which is what makes it ready for many more
 * rows than it has today.
 *
 * Copy is catalog keys, never words: the screen is drawn in whatever language
 * the reader chose, and a stored value stays language-free.
 */
export type PreferenceId = 'theme' | 'locale' | 'order' | 'layout' | 'notify';
export type PreferenceGroupId = 'look' | 'list' | 'alerts';

/** The icon set a settings row can ask for, as ids: this file holds no JSX. */
export type PreferenceIcon = 'palette' | 'globe' | 'sort' | 'layout' | 'bell' | 'list';

export interface PreferenceGroup {
  id: PreferenceGroupId;
  label: Key;
  icon: PreferenceIcon;
}

export const GROUPS: PreferenceGroup[] = [
  { id: 'look', label: 'shell.group.look', icon: 'palette' },
  { id: 'list', label: 'shell.group.list', icon: 'list' },
  { id: 'alerts', label: 'shell.group.alerts', icon: 'bell' },
];

export interface PreferenceChoice {
  value: string;
  label: Key;
  hint?: Key;
  /** A label that names itself: `Italiano` in Italian, `English` in English. */
  selfNamed?: boolean;
}

export interface Preference {
  id: PreferenceId;
  group: PreferenceGroupId;
  kind: 'choice' | 'switch';
  label: Key;
  note?: Key;
  icon: PreferenceIcon;
  /** For `choice` only: every value the row offers. */
  choices?: PreferenceChoice[];
}

export const PREFERENCES: Preference[] = [
  {
    id: 'theme',
    group: 'look',
    kind: 'choice',
    label: 'shell.pref.theme',
    note: 'shell.pref.theme.note',
    icon: 'palette',
    choices: [
      { value: 'dark', label: 'shell.theme.dark.label' },
      { value: 'light', label: 'shell.theme.light.label' },
      { value: 'macosDark', label: 'shell.theme.macosDark.label' },
      { value: 'macosLight', label: 'shell.theme.macosLight.label' },
      { value: 'irssiDark', label: 'shell.theme.irssiDark.label' },
      { value: 'irssiLight', label: 'shell.theme.irssiLight.label' },
    ],
  },
  {
    id: 'locale',
    group: 'look',
    kind: 'choice',
    label: 'shell.pref.language',
    icon: 'globe',
    choices: [
      { value: 'it', label: 'shell.pref.language.it', selfNamed: true },
      { value: 'en', label: 'shell.pref.language.en', selfNamed: true },
    ],
  },
  {
    id: 'order',
    group: 'list',
    kind: 'choice',
    label: 'shell.order.title',
    note: 'shell.order.note',
    icon: 'sort',
    choices: [
      { value: 'activity', label: 'shell.order.activity.label', hint: 'shell.order.activity.hint' },
      { value: 'alpha', label: 'shell.order.alpha.label', hint: 'shell.order.alpha.hint' },
    ],
  },
  {
    id: 'layout',
    group: 'list',
    kind: 'choice',
    label: 'shell.layout.title',
    note: 'shell.layout.note',
    icon: 'layout',
    choices: [
      { value: 'tabs', label: 'shell.layout.tabs.label', hint: 'shell.layout.tabs.hint' },
      { value: 'grouped', label: 'shell.layout.grouped.label', hint: 'shell.layout.grouped.hint' },
    ],
  },
  {
    id: 'notify',
    group: 'alerts',
    kind: 'switch',
    label: 'shell.pref.notify',
    note: 'shell.pref.notify.note',
    icon: 'bell',
  },
];

/**
 * How many choices still fit as pills in a row.
 *
 * Three is the point where the row stops being scannable and starts being a
 * paragraph: past it the values go behind a dropdown, which keeps its one line
 * no matter how many there are — six themes today, ten tomorrow.
 */
export const INLINE_LIMIT = 3;

export function usesMenu(preference: Preference): boolean {
  return (preference.choices?.length ?? 0) > INLINE_LIMIT;
}

/** What each preference is set to right now. */
export type Values = Record<PreferenceId, string | boolean>;

/**
 * The rows that match a search, in their groups.
 *
 * A query is matched against the row's own words — label, note, and the labels
 * of its choices — and against the group it lives in, because "tema" is what a
 * reader types when they want the theme row and the group is also called that.
 * An empty query matches everything, so the screen never opens empty.
 */
export function filterPreferences(
  query: string,
  label: (key: Key) => string,
): Array<{ group: PreferenceGroup; preferences: Preference[] }> {
  const needle = query.trim().toLowerCase();
  const words = (preference: Preference): string => {
    const parts = [label(preference.label)];
    if (preference.note) parts.push(label(preference.note));
    for (const choice of preference.choices ?? []) {
      parts.push(label(choice.label));
      if (choice.hint) parts.push(label(choice.hint));
    }
    const group = GROUPS.find((candidate) => candidate.id === preference.group);
    if (group) parts.push(label(group.label));
    return parts.join(' ').toLowerCase();
  };
  const matching = PREFERENCES.filter(
    (preference) => needle === '' || words(preference).includes(needle),
  );
  return GROUPS.map((group) => ({
    group,
    preferences: matching.filter((preference) => preference.group === group.id),
  })).filter((section) => section.preferences.length > 0);
}

/**
 * Every key a screen of settings reads.
 *
 * Exported so a test can prove each one exists in both catalogs: a missing
 * translation is a blank row, which is the one thing a settings screen must not
 * have.
 */
export const PREFERENCE_KEYS: Key[] = [
  ...GROUPS.map((group) => group.label),
  ...PREFERENCES.flatMap((preference) => [
    preference.label,
    ...(preference.note ? [preference.note] : []),
    ...(preference.choices ?? []).flatMap((choice) => [
      choice.label,
      ...(choice.hint ? [choice.hint] : []),
    ]),
  ]),
];
