/**
 * Theme identity: six palettes, two axes.
 *
 * `scheme` decides light or dark; `skin` decides the grammar — `classic` is the
 * flat Telegram one, `macos` the vibrant one with materials and glass. The id is
 * the only thing persisted, and the three attributes derived from it are what the
 * stylesheets read, so no rule has to guess a palette from a hex.
 *
 * Pure by design: no `document` here, so the mapping is testable without a DOM
 * and the only place that writes to the document is `applyTheme`, which takes the
 * root as an argument.
 *
 * This catalogue stays in the webview, unlike the token vocabulary a *server* theme
 * carries (that one is `crates/tazzina-doors/src/theme_model.rs`). The six ids are
 * the keys of the palette blocks in `tokens.css` and `theme.css` — what a browser
 * knows, which stylesheets it ships — and `initialTheme` reads them before the first
 * paint, out of `localStorage` and `prefers-color-scheme`. A value that had to come
 * from a door answer would arrive after the first frame, and the palette would flash.
 */

import type { Key } from './i18n';

export type Scheme = 'dark' | 'light';
export type Skin = 'classic' | 'macos' | 'irssi';
export type Theme =
  | 'dark'
  | 'light'
  | 'irssi-dark'
  | 'irssi-light'
  | 'macos-dark'
  | 'macos-light';

export interface ThemeMeta {
  id: Theme;
  scheme: Scheme;
  skin: Skin;
}

export const THEME_KEY = 'tazzina.theme';

/** Ordered as the picker shows them: the flat pair, the terminal pair, the vibrant pair. */
export const THEMES: readonly ThemeMeta[] = [
  { id: 'dark', scheme: 'dark', skin: 'classic' },
  { id: 'light', scheme: 'light', skin: 'classic' },
  { id: 'irssi-dark', scheme: 'dark', skin: 'irssi' },
  { id: 'irssi-light', scheme: 'light', skin: 'irssi' },
  { id: 'macos-dark', scheme: 'dark', skin: 'macos' },
  { id: 'macos-light', scheme: 'light', skin: 'macos' },
];

/**
 * The two words the picker prints per palette, as catalog keys rather than
 * text: a theme has one name in every language, and `THEMES` stays a pure
 * description of the palette.
 */
export const THEME_COPY: Record<Theme, { label: Key; hint: Key }> = {
  dark: { label: 'shell.theme.dark.label', hint: 'shell.theme.dark.hint' },
  light: { label: 'shell.theme.light.label', hint: 'shell.theme.light.hint' },
  'irssi-dark': { label: 'shell.theme.irssiDark.label', hint: 'shell.theme.irssiDark.hint' },
  'irssi-light': { label: 'shell.theme.irssiLight.label', hint: 'shell.theme.irssiLight.hint' },
  'macos-dark': { label: 'shell.theme.macosDark.label', hint: 'shell.theme.macosDark.hint' },
  'macos-light': { label: 'shell.theme.macosLight.label', hint: 'shell.theme.macosLight.hint' },
};

const BY_ID = new Map<Theme, ThemeMeta>(THEMES.map((theme) => [theme.id, theme]));

export function isTheme(value: unknown): value is Theme {
  return typeof value === 'string' && BY_ID.has(value as Theme);
}

export function themeMeta(id: Theme): ThemeMeta {
  return BY_ID.get(id) ?? THEMES[0];
}

/**
 * The order is deliberate: an explicit `?theme=` in the URL is a dev affordance
 * and outranks everything, a stored choice is what a human picked last time, and
 * the system preference only decides the very first run.
 */
export function initialTheme(input: {
  fromUrl?: string | null;
  stored?: string | null;
  prefersDark?: boolean;
}): Theme {
  const { fromUrl, stored, prefersDark = true } = input;
  if (isTheme(fromUrl)) return fromUrl;
  if (isTheme(stored)) return stored;
  return prefersDark ? 'dark' : 'light';
}

export interface ThemeAttributes {
  'data-theme': Theme;
  'data-scheme': Scheme;
  'data-skin': Skin;
}

export function themeAttributes(id: Theme): ThemeAttributes {
  const meta = themeMeta(id);
  return { 'data-theme': id, 'data-scheme': meta.scheme, 'data-skin': meta.skin };
}

/** The slice of an element `applyTheme` needs, so a stub can stand in a test. */
export interface ThemeRoot {
  setAttribute(name: string, value: string): void;
  style: { colorScheme: string };
}

export function applyTheme(root: ThemeRoot, id: Theme): void {
  const attributes = themeAttributes(id);
  for (const name of Object.keys(attributes) as (keyof ThemeAttributes)[]) {
    root.setAttribute(name, attributes[name]);
  }
  // Native widgets — scrollbars, form controls, the caret — follow this, not our
  // tokens. Without it a dark theme still gets a white `<input>` on Linux.
  root.style.colorScheme = themeMeta(id).scheme;
}
