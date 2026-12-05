import { currentLocale } from './i18n';

/**
 * The server's display preferences, as far as this client can honour them.
 *
 * `GET /me/settings/display-prefs` answers eight keys (§8a). Three of them are
 * pure render flags and are wired here; the other five are **carried**, not
 * ignored: they travel back exactly as they came, because the write is a
 * full-map `PUT` and a client that dropped what it did not understand would be
 * erasing another device's configuration.
 *
 * What is honoured here, and how:
 *
 * - `time_format` (`hms`/`hm`) and `date_format` (`auto`/`dmy`/`mdy`/`ymd`) are
 *   two closed sets the server spells, and they are applied to the clock and the
 *   day label of every row — `formatClock` and `formatDay` below read the live
 *   copy, and `Message.at` carries the row's raw `server_time` so the string is
 *   built at render time rather than frozen into the row.
 * - `show_event_badge` decides whether the lowest tier of unread (`severity:
 *   "event"` — join/part churn) earns a badge at all.
 * - `strip_formatting` is one decision with two keepers: it **seeds** the local
 *   `display.format` when a session opens and the pane writes both, so the two
 *   never drift (`stripsFormatting`).
 *
 * The two that stay carried, and why:
 *
 * - `presence_filter` — the **server** filters presence rows with it; a client
 *   only has to not clobber it.
 * - `show_bottom_bar` — this shell has no mobile window bar to hide.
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

/**
 * The live copy: what the session is drawing with, right now.
 *
 * A module singleton for the same reason `i18n.currentLocale()` is one: the
 * clock of a row is read deep inside the thread, and threading a prop through
 * five components to change a colon would put a preference on every row's own
 * signature. The caller that changes it holds state too, so the tree re-renders
 * and every `formatClock` runs again.
 */
let live: DisplayPrefs = DEFAULT_DISPLAY_PREFS;

export function setLivePrefs(prefs: DisplayPrefs): void {
  live = prefs;
}

export function livePrefs(): DisplayPrefs {
  return live;
}

/** The closed set `time_format` is (`UserSettings.@display_time_formats`). */
export type TimeFormat = 'hms' | 'hm';

/** The closed set `date_format` is (issue 2270). `auto` is a real choice. */
export type DateFormat = 'auto' | 'dmy' | 'mdy' | 'ymd';

export function timeFormatOf(raw: unknown): TimeFormat {
  return raw === 'hms' || raw === 'hm' ? raw : DEFAULT_DISPLAY_PREFS.time_format as TimeFormat;
}

export function dateFormatOf(raw: unknown): DateFormat {
  return raw === 'auto' || raw === 'dmy' || raw === 'mdy' || raw === 'ymd'
    ? raw
    : (DEFAULT_DISPLAY_PREFS.date_format as DateFormat);
}

/** Unix seconds today; some deployments stamp milliseconds. Both work. */
export function clockOf(serverTime: number): string {
  if (!Number.isFinite(serverTime) || serverTime <= 0) return '';
  const millis = instantOf(serverTime);
  // Both languages read the clock as 24 hours here: `en-GB` keeps `09:05`
  // rather than the American `9:05 AM`, which would not fit the row.
  const tag = currentLocale() === 'en' ? 'en-GB' : 'it-IT';
  return new Date(millis).toLocaleTimeString(tag, {
    hour: '2-digit',
    minute: '2-digit',
  });
}

/** The row's instant in milliseconds: `server_time` is seconds, and both come. */
export function instantOf(serverTime: number): number {
  if (!Number.isFinite(serverTime) || serverTime <= 0) return 0;
  return serverTime > 1e12 ? serverTime : serverTime * 1000;
}

function pad(value: number): string {
  return value < 10 ? `0${value}` : String(value);
}

/**
 * A row's clock, in the format the server stores.
 *
 * 24 hours on both languages, always: a 12-hour clock is not in the closed set,
 * and `hms` means `HH:MM:SS` (§8a).
 */
export function renderClock(at: number, format: TimeFormat): string {
  if (!Number.isFinite(at) || at <= 0) return '';
  const when = new Date(at);
  const base = `${pad(when.getHours())}:${pad(when.getMinutes())}`;
  return format === 'hms' ? `${base}:${pad(when.getSeconds())}` : base;
}

/** A row's date label, in the notation the server stores. */
export function renderDay(at: number, format: DateFormat, locale: string): string {
  if (!Number.isFinite(at) || at <= 0) return '';
  const when = new Date(at);
  const day = pad(when.getDate());
  const month = pad(when.getMonth() + 1);
  const year = String(when.getFullYear());
  switch (format) {
    case 'dmy':
      return `${day}/${month}/${year}`;
    case 'mdy':
      return `${month}/${day}/${year}`;
    case 'ymd':
      return `${year}-${month}-${day}`;
    case 'auto':
      // The viewer's own locale decides the order — and `en-GB`, not `en-US`, is
      // what this client hands `Intl` for English, so a day-first viewer is never
      // answered month-first (issue 2270's bug).
      return new Intl.DateTimeFormat(locale, {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(when);
  }
}

/**
 * The clock a row draws, from its raw instant when it has one.
 *
 * `fallback` is what the row was built with: rows that predate the instant (a
 * folded mention digest, a local system line) keep their own string rather than
 * losing it.
 */
export function formatClock(at: number | undefined, fallback: string): string {
  if (at === undefined) return fallback;
  const rendered = renderClock(at, timeFormatOf(live.time_format));
  return rendered === '' ? fallback : rendered;
}

/**
 * The day label a separator draws, from a row's raw instant.
 *
 * `date_format` is honoured here and not frozen into a row for the same reason the clock
 * is: it is a preference, and a reader who changes it expects the thread already on screen
 * to follow. `auto` asks the viewer's own locale, and `en-GB` is what this client hands
 * `Intl` for English, so a day-first viewer is never answered month-first.
 */
export function formatDay(at: number | undefined): string {
  if (at === undefined) return '';
  const locale = currentLocale() === 'en' ? 'en-GB' : 'it-IT';
  return renderDay(at, dateFormatOf(live.date_format), locale);
}

/**
 * The key a separator groups by: one day, in the reader's own time zone.
 *
 * Two rows in different days are two days even when the printed clock is the same, and a
 * row whose instant is missing has no day at all.
 */
export function dayKey(at: number | undefined): string {
  if (at === undefined || !Number.isFinite(at) || at <= 0) return '';
  const when = new Date(at);
  return `${when.getFullYear()}-${when.getMonth()}-${when.getDate()}`;
}

/**
 * Whether a row's day is today or yesterday, for a separator that can say so.
 *
 * A date is a number; «Oggi» is what a reader calls it. The words themselves are the
 * catalogue's — this answers which of the three cases the day is in, so the copy never
 * leaks into the arithmetic. `now` is a parameter because a day boundary is a fact about
 * the reader's clock, not about the build.
 *
 * The comparison is on the local calendar day, not on a subtraction of 86 400 000 ms:
 * the day the clocks move, «yesterday» is 23 or 25 hours back, and a client that
 * subtracted would call a row of yesterday «today» for one hour a year.
 */
export function dayStamp(
  at: number | undefined,
  now: number = Date.now(),
): 'today' | 'yesterday' | '' {
  if (at === undefined || !Number.isFinite(at) || at <= 0) return '';
  const when = new Date(at);
  if (sameDay(when, new Date(now))) return 'today';
  const before = new Date(now);
  before.setDate(before.getDate() - 1);
  return sameDay(when, before) ? 'yesterday' : '';
}

function sameDay(left: Date, right: Date): boolean {
  return (
    left.getFullYear() === right.getFullYear() &&
    left.getMonth() === right.getMonth() &&
    left.getDate() === right.getDate()
  );
}

/**
 * Whether the lowest tier of unread earns a badge.
 *
 * `false` is the server's own default (`show_event_badge`), and it is what makes
 * a channel's join/part churn stop shouting: the counters still exist, the badge
 * just does not draw for `event`.
 */
export function showsEventBadge(): boolean {
  return live.show_event_badge;
}
