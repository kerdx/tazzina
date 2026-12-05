import type { Key } from './i18n';
import type { Display } from './settings';
import { THEMES, THEME_COPY } from './theme';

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
export type PreferenceId =
  | 'theme'
  | 'locale'
  | 'order'
  | 'layout'
  | 'density'
  | 'type'
  | 'notify'
  | 'startup'
  | 'servers'
  | 'watchlist'
  | 'highlight'
  | 'ignores'
  | 'dccAutoAccept'
  | 'pushDevices'
  | 'e2eDevices'
  | 'network'
  | 'perform'
  | 'vhost'
  | 'aliases'
  | 'prefs'
  | 'format'
  | 'style'
  | 'credentials';
export type PreferenceGroupId =
  | 'look'
  | 'list'
  | 'alerts'
  | 'watch'
  | 'ignore'
  | 'servers'
  | 'connection';

/** The icon set a settings row can ask for, as ids: this file holds no JSX. */
export type PreferenceIcon =
  | 'palette'
  | 'globe'
  | 'sort'
  | 'layout'
  | 'thread'
  | 'density'
  | 'text'
  | 'bell'
  | 'list'
  | 'server'
  | 'presence'
  | 'ignore'
  | 'key'
  | 'signal';

export interface PreferenceGroup {
  id: PreferenceGroupId;
  label: Key;
  icon: PreferenceIcon;
}

export const GROUPS: PreferenceGroup[] = [
  { id: 'look', label: 'shell.group.look', icon: 'palette' },
  { id: 'list', label: 'shell.group.list', icon: 'list' },
  { id: 'alerts', label: 'shell.group.alerts', icon: 'bell' },
  { id: 'watch', label: 'shell.group.watch', icon: 'presence' },
  { id: 'ignore', label: 'shell.group.ignore', icon: 'ignore' },
  { id: 'servers', label: 'shell.group.servers', icon: 'server' },
  { id: 'connection', label: 'shell.group.connection', icon: 'signal' },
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
  kind:
    | 'choice'
    | 'switch'
    | 'servers'
    | 'watch'
    | 'highlight'
    | 'ignores'
    | 'dccAutoAccept'
    | 'pushDevices'
    | 'e2eDevices'
    | 'network'
    | 'perform'
    | 'vhost'
    | 'aliases'
    | 'prefs'
    | 'credentials';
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
    // Read off the theme module: a stored value is a theme id, and spelling one
    // by hand here is how `macosDark` used to get selected and silently land on
    // the dark palette.
    choices: THEMES.map((theme) => ({ value: theme.id, label: THEME_COPY[theme.id].label })),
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
    id: 'type',
    group: 'look',
    kind: 'choice',
    label: 'shell.type.title',
    note: 'shell.type.note',
    icon: 'text',
    choices: [
      { value: 'normal', label: 'shell.type.normal.label', hint: 'shell.type.normal.hint' },
      { value: 'large', label: 'shell.type.large.label', hint: 'shell.type.large.hint' },
      { value: 'xlarge', label: 'shell.type.xlarge.label', hint: 'shell.type.xlarge.hint' },
    ],
  },
  {
    // Beside the type size, because both are about what a body looks like.
    id: 'format',
    group: 'look',
    kind: 'choice',
    label: 'shell.format.title',
    note: 'shell.format.note',
    icon: 'text',
    choices: [
      { value: 'render', label: 'shell.format.render.label', hint: 'shell.format.render.hint' },
      { value: 'strip', label: 'shell.format.strip.label', hint: 'shell.format.strip.hint' },
    ],
  },
  {
    // The grammar of a window, beside the palette and not inside it: the two are
    // independent (`theme.ts`), which is the whole reason this row exists.
    id: 'style',
    group: 'look',
    kind: 'choice',
    label: 'shell.pref.style',
    note: 'shell.pref.style.note',
    icon: 'thread',
    choices: [
      { value: 'bubbles', label: 'shell.style.bubbles.label', hint: 'shell.style.bubbles.hint' },
      { value: 'irc', label: 'shell.style.irc.label', hint: 'shell.style.irc.hint' },
      { value: 'macos', label: 'shell.style.macos.label', hint: 'shell.style.macos.hint' },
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
    id: 'density',
    group: 'list',
    kind: 'choice',
    label: 'shell.density.title',
    note: 'shell.density.note',
    icon: 'density',
    choices: [
      { value: 'compact', label: 'shell.density.compact.label', hint: 'shell.density.compact.hint' },
      { value: 'normal', label: 'shell.density.normal.label', hint: 'shell.density.normal.hint' },
      { value: 'roomy', label: 'shell.density.roomy.label', hint: 'shell.density.roomy.hint' },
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
  {
    id: 'highlight',
    group: 'watch',
    kind: 'highlight',
    label: 'shell.pref.highlight',
    note: 'shell.pref.highlight.note',
    icon: 'bell',
  },
  {
    id: 'watchlist',
    group: 'watch',
    kind: 'watch',
    label: 'shell.pref.watchlist',
    note: 'shell.pref.watchlist.note',
    icon: 'presence',
  },
  {
    id: 'ignores',
    group: 'ignore',
    kind: 'ignores',
    label: 'shell.pref.ignores',
    note: 'shell.pref.ignores.note',
    icon: 'ignore',
  },
  {
    // Beside the ignore list, and for the same reason: both are the network's
    // own rules about who gets through. The switch is half a gate — the server
    // owns the other half — so its copy names the peers it applies to.
    id: 'dccAutoAccept',
    group: 'ignore',
    kind: 'dccAutoAccept',
    label: 'shell.pref.dccAutoAccept',
    note: 'shell.pref.dccAutoAccept.note',
    icon: 'ignore',
  },
  {
    // The account's E2E identity: one per network, and read-only here because this
    // shell cannot seal or open a message yet.
    id: 'e2eDevices',
    group: 'connection',
    kind: 'e2eDevices',
    label: 'shell.pref.e2eDevices',
    note: 'shell.pref.e2eDevices.note',
    icon: 'server',
  },
  {
    // The network's own row, and the first one in the group: state and identity
    // come before what an entry runs or which address it binds from.
    id: 'network',
    group: 'connection',
    kind: 'network',
    label: 'shell.pref.network',
    note: 'shell.pref.network.note',
    icon: 'server',
  },
  {
    // One network at a time, like the ignore list: the list belongs to the
    // network, and `/perform` belongs to the network's server.
    id: 'perform',
    group: 'connection',
    kind: 'perform',
    label: 'shell.pref.perform',
    note: 'shell.pref.perform.note',
    icon: 'server',
  },
  {
    // The whole account, not one network: the vhost is the identity's.
    id: 'vhost',
    group: 'connection',
    kind: 'vhost',
    label: 'shell.pref.vhost',
    note: 'shell.pref.vhost.note',
    icon: 'globe',
  },
  {
    // Also the whole account: aliases are dispatch, and dispatch is the client's.
    id: 'aliases',
    group: 'connection',
    kind: 'aliases',
    label: 'shell.pref.aliases',
    note: 'shell.pref.aliases.note',
    icon: 'list',
  },
  {
    // The account's own credentials: the second factor, the tokens a client runs
    // with, and the link that hands this session elsewhere. The first row here
    // that is about the identity rather than what it shows.
    id: 'credentials',
    group: 'connection',
    kind: 'credentials',
    label: 'shell.pref.credentials',
    note: 'shell.pref.credentials.note',
    icon: 'key',
  },
  {
    // The account's own switches on the server — where they outlive this tab and
    // follow the identity to another device.
    id: 'prefs',
    group: 'connection',
    kind: 'prefs',
    label: 'shell.pref.prefs',
    note: 'shell.pref.prefs.note',
    icon: 'server',
  },
  {
    id: 'servers',
    group: 'servers',
    kind: 'servers',
    label: 'shell.pref.servers',
    note: 'shell.pref.servers.note',
    icon: 'server',
  },
  {
    // The account's push devices. Not a switch: what registers a subscription is
    // a browser with a `PushManager`, and this screen manages the rows it left.
    id: 'pushDevices',
    group: 'alerts',
    kind: 'pushDevices',
    label: 'shell.pref.pushDevices',
    note: 'shell.pref.pushDevices.note',
    icon: 'bell',
  },
  {
    id: 'startup',
    group: 'servers',
    kind: 'choice',
    label: 'shell.startup.title',
    note: 'shell.startup.note',
    icon: 'server',
    choices: [
      { value: 'default', label: 'shell.startup.default.label', hint: 'shell.startup.default.hint' },
      { value: 'last', label: 'shell.startup.last.label', hint: 'shell.startup.last.hint' },
    ],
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

/**
 * What the screen can reach right now.
 *
 * The door opens the settings with no session, and three of the four sources a
 * pane needs arrive later: `/boot`'s networks, and the two lists that come over
 * the socket rather than over REST. Named once, so the row that decides and the
 * sentence that explains cannot drift apart.
 */
export interface Capabilities {
  session: boolean;
  networks: boolean;
  aliases: boolean;
  highlights: boolean;
  watch: boolean;
}

/**
 * The line a block shows instead of its control, or `null` when it can draw one.
 *
 * This mirrors the guards in `SettingsDialog` — the dialog still owns which pane
 * is rendered, because only it holds the props — and it exists so the screen can
 * tell when *every* block of a pane is waiting for the same reason: then the
 * sentence is said once at the top of the pane, instead of under seven headings
 * where it read as seven features that were broken.
 */
export function awayKey(preference: Preference, caps: Capabilities): Key | null {
  switch (preference.kind) {
    case 'network':
      return caps.session && caps.networks ? null : 'shell.pref.network.away';
    case 'credentials':
      // The account's own second factor and client tokens: refused for a
      // per-client token (`403 client_token_scope`), absent with no session.
      return caps.session ? null : 'shell.pref.ignores.away';
    case 'prefs':
      return caps.session ? null : 'shell.pref.prefs.away';
    case 'vhost':
      return caps.session ? null : 'shell.pref.vhost.away';
    case 'pushDevices':
      return caps.session ? null : 'shell.push.away';
    case 'ignores':
    case 'e2eDevices':
    case 'dccAutoAccept':
      return caps.session && caps.networks ? null : 'shell.pref.ignores.away';
    case 'perform':
      return caps.session && caps.networks ? null : 'shell.pref.perform.away';
    case 'aliases':
      return caps.session && caps.aliases ? null : 'shell.pref.aliases.away';
    case 'highlight':
      return caps.highlights ? null : 'shell.pref.highlight.away';
    case 'watch':
      return caps.watch ? null : 'shell.pref.watchlist.away';
    default:
      // A choice, a switch or the address book needs nothing from the server.
      return null;
  }
}

/** What each preference is set to right now. A `servers` row holds no value. */
export type Values = Partial<Record<PreferenceId, string | boolean>>;

/**
 * The rows whose value is a field of the reader's own `display`.
 *
 * One list, because both directions are driven by it: what the screen is handed
 * (`displayValues`) and what a click becomes (`withDisplayField`). A display
 * choice that is in `PREFERENCES` and not here is a row drawn with nothing
 * selected that cannot be set — the `format` row was exactly that.
 */
export type DisplayField =
  | 'order'
  | 'layout'
  | 'density'
  | 'type'
  | 'format'
  | 'style'
  | 'notify'
  | 'startup';

export const DISPLAY_FIELDS: readonly DisplayField[] = [
  'order',
  'layout',
  'density',
  'type',
  'format',
  'style',
  'notify',
  'startup',
];

/** The value each of those rows draws, as the screen reads it. */
export function displayValues(display: Display): Record<DisplayField, string | boolean> {
  return {
    order: display.order,
    layout: display.layout,
    density: display.density,
    type: display.type,
    format: display.format,
    style: display.style,
    notify: display.notify,
    startup: display.startup,
  };
}

/**
 * The `display` a click on one of those rows asks for, or `null` when the row is
 * not the display's to change (the theme, the language, everything that is not a
 * local choice) or the value is not one the row offers.
 *
 * `null` is the whole point: the screen passes every click through here, so a row
 * that is not wired says so instead of falling through a chain of `else if` and
 * doing nothing at all.
 */
export function withDisplayField(
  display: Display,
  id: PreferenceId,
  value: string | boolean,
): Display | null {
  const row = PREFERENCES.find((preference) => preference.id === id);
  if (row === undefined) return null;
  if (id === 'notify') {
    return typeof value === 'boolean' ? { ...display, notify: value } : null;
  }
  if (typeof value !== 'string') return null;
  // The value has to be one the row itself offers: a stored token this build
  // does not know is not a choice, and writing it would leave the row unselected.
  if (!(row.choices ?? []).some((choice) => choice.value === value)) return null;
  switch (id) {
    case 'order':
      return { ...display, order: value as Display['order'] };
    case 'layout':
      return { ...display, layout: value as Display['layout'] };
    case 'density':
      return { ...display, density: value as Display['density'] };
    case 'type':
      return { ...display, type: value as Display['type'] };
    case 'format':
      return { ...display, format: value as Display['format'] };
    case 'style':
      return { ...display, style: value as Display['style'] };
    case 'startup':
      return { ...display, startup: value as Display['startup'] };
    default:
      return null;
  }
}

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
