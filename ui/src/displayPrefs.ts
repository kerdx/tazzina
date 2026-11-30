/**
 * The server's display preferences, as far as this client can honour them.
 *
 * `GET /me/settings/display-prefs` answers eight keys (§8a). Three of them are
 * pure render flags and are wired here; the other five are **carried**, not
 * ignored: they travel back exactly as they came, because the write is a
 * full-map `PUT` and a client that dropped what it did not understand would be
 * erasing another device's configuration.
 *
 * The five that stay carried, and why:
 *
 * - `time_format` (`hms`/`hm`) and `date_format` — a row's clock is a string the
 *   row was built with, so honouring these means storing every row's raw
 *   `server_time`; until that exists, the setting is grappa's and other clients'
 *   to read.
 * - `presence_filter` — the **server** filters presence rows with it; a client
 *   only has to not clobber it.
 * - `show_bottom_bar` and `show_event_badge` — this shell has neither a mobile
 *   window bar nor an event badge to hide.
 */
export interface DisplayPrefs {
  time_format: string;
  colored_nicklist: boolean;
  /** Channel → `show`/`hide`; an absent key is the third state, not a default. */
  presence_filter: Record<string, string>;
  show_bottom_bar: boolean;
  strip_formatting: boolean;
  show_event_badge: boolean;
  bold_mentions: boolean;
  date_format: string;
}

/**
 * The server's own defaults (`UserSettings.default_display_prefs/0`).
 *
 * Kept identical on purpose: a client that opened a form on zeros would write
 * down a configuration nobody chose, and the server's `persisted` flag exists
 * precisely to tell «never written» from «written and equal to this».
 */
export const DEFAULT_DISPLAY_PREFS: DisplayPrefs = {
  time_format: 'hms',
  colored_nicklist: false,
  presence_filter: {},
  show_bottom_bar: true,
  strip_formatting: false,
  show_event_badge: false,
  bold_mentions: true,
  date_format: 'auto',
};

export interface PrefRoot {
  setAttribute(name: string, value: string): void;
}

/**
 * The two render flags the document can carry as attributes.
 *
 * Attributes and not props: a mention row is drawn deep inside the thread and a
 * nick's colour inside that, and a preference that is the same for every row
 * does not belong on every row's props. The stylesheet reads
 * `[data-nicks='mono']` and `[data-mentions='plain']`.
 */
export function prefAttributes(prefs: DisplayPrefs): Record<string, string> {
  return {
    'data-nicks': prefs.colored_nicklist ? 'colored' : 'mono',
    'data-mentions': prefs.bold_mentions ? 'bold' : 'plain',
  };
}

export function applyDisplayPrefs(root: PrefRoot, prefs: DisplayPrefs): void {
  const attributes = prefAttributes(prefs);
  for (const name of Object.keys(attributes)) {
    root.setAttribute(name, attributes[name]);
  }
}

/**
 * Whether the thread draws mIRC codes as styles or as text, from the two homes.
 *
 * The server's `strip_formatting` and the local `display.format` are one
 * decision with two keepers: the server value **seeds** the local one when a
 * session opens, and the pane's toggle writes both, so the two never drift. The
 * local value wins in between, because it is the one the reader just moved —
 * an `or` of the two would make «mostra i colori» impossible to turn off on this
 * device until the next boot.
 */
export function stripsFormatting(local: string): boolean {
  return local === 'strip';
}
