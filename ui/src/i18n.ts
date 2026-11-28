import { useMemo, useSyncExternalStore } from 'react';
import { common } from './locales/common';
import { door } from './locales/door';
import { shell } from './locales/shell';
import { list } from './locales/list';
import { rail } from './locales/rail';
import { commands } from './locales/commands';

/**
 * The words the app says, in more than one language.
 *
 * Every string lives in a catalog under `locales/`, one file per area, and each
 * catalog exports the Italian text together with an English object typed as
 * `Record<keyof typeof it, string>` — so a key added in one language and
 * forgotten in the other is a compile error, not an Italian word in an English
 * window. Keys are namespaced by area, which is also what keeps two catalogs
 * from claiming the same key; `i18n.test.ts` holds that line.
 *
 * `t()` reads the language at call time, so no component has to thread a locale
 * through props. A component that must re-render when the language changes asks
 * for `useT()`, which subscribes once and hands back the same function shape.
 *
 * Values are interpolated as `{name}`. Counts go through `tc()`, which picks the
 * `.one` or `.other` spelling: Italian and English agree on that split, so the
 * rule is one line rather than a plural-rule engine nobody can test.
 */

export type Locale = 'it' | 'en';

export const LOCALE_KEY = 'tazzina.locale';

/** The picker's rows: a language names itself in its own language. */
export const LOCALES: readonly { id: Locale; label: string }[] = [
  { id: 'it', label: 'Italiano' },
  { id: 'en', label: 'English' },
];

const AREAS = [common, door, shell, list, rail, commands] as const;

type Catalog = { it: Record<string, string>; en: Record<string, string> };

function merge(field: 'it' | 'en'): Record<string, string> {
  const out: Record<string, string> = {};
  for (const area of AREAS) Object.assign(out, (area as Catalog)[field]);
  return out;
}

const MESSAGES: Record<Locale, Record<string, string>> = { it: merge('it'), en: merge('en') };

export type Key =
  | keyof typeof common.it
  | keyof typeof door.it
  | keyof typeof shell.it
  | keyof typeof list.it
  | keyof typeof rail.it
  | keyof typeof commands.it;

export type Values = Record<string, string | number>;

export function isLocale(value: unknown): value is Locale {
  return value === 'it' || value === 'en';
}

/**
 * Which language to open in: an explicit `?lang=` (a dev affordance, like the
 * theme), then the stored choice, then the browser's own preference, then
 * Italian — the language the app was written in.
 */
export function initialLocale(input: {
  fromUrl?: string | null;
  stored?: string | null;
  fromBrowser?: string | null;
}): Locale {
  const { fromUrl, stored, fromBrowser } = input;
  if (isLocale(fromUrl)) return fromUrl;
  if (isLocale(stored)) return stored;
  const first = (fromBrowser ?? '').toLowerCase().split('-')[0];
  if (isLocale(first)) return first;
  return 'it';
}

let current: Locale = 'it';
const listeners = new Set<() => void>();

export function currentLocale(): Locale {
  return current;
}

export function subscribeLocale(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function setLocale(next: Locale): void {
  if (next === current) return;
  current = next;
  for (const listener of listeners) listener();
}

/** The current language, re-rendering the caller when it changes. */
export function useLocale(): Locale {
  return useSyncExternalStore(subscribeLocale, currentLocale, currentLocale);
}

function interpolate(template: string, values: Values | undefined): string {
  if (values === undefined) return template;
  return template.replace(/\{(\w+)\}/g, (whole, name: string) =>
    name in values ? String(values[name]) : whole,
  );
}

/**
 * One message. A key missing from the chosen language falls back on Italian,
 * and a key missing everywhere is returned as itself: a visible `list.foo` in a
 * screenshot is a bug report, where an empty string is a mystery.
 */
export function translateFor(locale: Locale, key: string, values?: Values): string {
  const template = MESSAGES[locale][key] ?? MESSAGES.it[key];
  return template === undefined ? key : interpolate(template, values);
}

export function t(key: Key, values?: Values): string {
  return translateFor(current, key, values);
}

/** A count: `.one` for exactly one, `.other` for everything else. */
export function tc(base: string, n: number, values?: Values): string {
  const key = `${base}${n === 1 ? '.one' : '.other'}`;
  return translateFor(current, key, { n, ...values });
}

/** The same two, bound to the language of the current render. */
export function useT(): (key: Key, values?: Values) => string {
  const locale = useLocale();
  return useMemo(() => (key: Key, values?: Values) => translateFor(locale, key, values), [locale]);
}
