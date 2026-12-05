/**
 * Appearance identity: eighteen palettes, one axis each — and the grammar, which is
 * a choice of its own.
 *
 * Two things the reader picks, and they do not constrain each other:
 *
 * - the **palette** (`Theme`), eighteen blocks in `tokens.css`: this shell's six
 *   (Notte, Giorno, the two irssi pairs, the two macOS pairs) and grappa's own
 *   curated gallery, imported from `cicchetto`'s `Grappa.Themes.Builtins`;
 * - the **style** (`Style`), the grammar of a window: `bubbles` is the flat, airy
 *   one the app was drawn for, `irc` is the terminal (no faces, no bubbles, one
 *   line per sentence), `macos` is the vibrant one with materials and hairlines.
 *
 * The two used to be one, because an id carried its own `skin`: picking `macos-dark`
 * bought Apple's grammar with Apple's palette, and a reader who wanted Nord in the
 * terminal had to give up one of the two. Now the id names the palette and
 * `display.style` names the grammar; the root carries `data-theme` +`data-scheme`
 * from one and `data-skin` from the other.
 *
 * Pure by design: no `document` here, so the mapping is testable without a DOM and
 * the only place that writes to the document is `applyTheme`/`applyStyle`, which take
 * the root as an argument.
 *
 * This catalogue stays in the webview, unlike the token vocabulary a *server* theme
 * carries (that one is `crates/tazzina-doors/src/theme_model.rs`). The ids are the
 * keys of the palette blocks in `tokens.css` and `theme.css` — what a browser knows,
 * which stylesheets it ships — and `initialTheme` reads them before the first paint,
 * out of `localStorage` and `prefers-color-scheme`. A value that had to come from a
 * door answer would arrive after the first frame, and the palette would flash.
 */

import type { Key } from './i18n';

export type Scheme = 'dark' | 'light';

/** The grammar a window is drawn in. */
export type Style = 'bubbles' | 'irc' | 'macos';

export type Theme =
  | 'dark'
  | 'light'
  | 'irssi-dark'
  | 'irssi-light'
  | 'macos-dark'
  | 'macos-light'
  | 'solarized-dark'
  | 'solarized-light'
  | 'gruvbox-dark'
  | 'gruvbox-light'
  | 'sux'
  | 'mirc-light'
  | 'nord'
  | 'dracula'
  | 'monokai'
  | 'tokyo-night'
  | 'catppuccin-mocha'
  | 'one-dark';

export interface ThemeMeta {
  id: Theme;
  scheme: Scheme;
}

export const THEME_KEY = 'tazzina.theme';

/**
 * Ordered as the picker shows them: this shell's own pair, then the two pairs that
 * were already here, then grappa's gallery — the two families as pairs, the rest as
 * the names they are known by.
 */
export const THEMES: readonly ThemeMeta[] = [
  { id: 'dark', scheme: 'dark' },
  { id: 'light', scheme: 'light' },
  { id: 'irssi-dark', scheme: 'dark' },
  { id: 'irssi-light', scheme: 'light' },
  { id: 'macos-dark', scheme: 'dark' },
  { id: 'macos-light', scheme: 'light' },
  { id: 'solarized-dark', scheme: 'dark' },
  { id: 'solarized-light', scheme: 'light' },
  { id: 'gruvbox-dark', scheme: 'dark' },
  { id: 'gruvbox-light', scheme: 'light' },
  { id: 'sux', scheme: 'dark' },
  { id: 'mirc-light', scheme: 'light' },
  { id: 'nord', scheme: 'dark' },
  { id: 'dracula', scheme: 'dark' },
  { id: 'monokai', scheme: 'dark' },
  { id: 'tokyo-night', scheme: 'dark' },
  { id: 'catppuccin-mocha', scheme: 'dark' },
  { id: 'one-dark', scheme: 'dark' },
];

/** Every grammar, in the order the row offers them. */
export const STYLES: readonly Style[] = ['bubbles', 'irc', 'macos'];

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
  'solarized-dark': {
    label: 'shell.theme.solarizedDark.label',
    hint: 'shell.theme.solarizedDark.hint',
  },
  'solarized-light': {
    label: 'shell.theme.solarizedLight.label',
    hint: 'shell.theme.solarizedLight.hint',
  },
  'gruvbox-dark': {
    label: 'shell.theme.gruvboxDark.label',
    hint: 'shell.theme.gruvboxDark.hint',
  },
  'gruvbox-light': {
    label: 'shell.theme.gruvboxLight.label',
    hint: 'shell.theme.gruvboxLight.hint',
  },
  sux: { label: 'shell.theme.sux.label', hint: 'shell.theme.sux.hint' },
  'mirc-light': { label: 'shell.theme.mircLight.label', hint: 'shell.theme.mircLight.hint' },
  nord: { label: 'shell.theme.nord.label', hint: 'shell.theme.nord.hint' },
  dracula: { label: 'shell.theme.dracula.label', hint: 'shell.theme.dracula.hint' },
  monokai: { label: 'shell.theme.monokai.label', hint: 'shell.theme.monokai.hint' },
  'tokyo-night': { label: 'shell.theme.tokyoNight.label', hint: 'shell.theme.tokyoNight.hint' },
  'catppuccin-mocha': {
    label: 'shell.theme.catppuccinMocha.label',
    hint: 'shell.theme.catppuccinMocha.hint',
  },
  'one-dark': { label: 'shell.theme.oneDark.label', hint: 'shell.theme.oneDark.hint' },
};

const BY_ID = new Map<Theme, ThemeMeta>(THEMES.map((theme) => [theme.id, theme]));

export function isTheme(value: unknown): value is Theme {
  return typeof value === 'string' && BY_ID.has(value as Theme);
}

export function themeMeta(id: Theme): ThemeMeta {
  return BY_ID.get(id) ?? THEMES[0];
}

export function isStyle(value: unknown): value is Style {
  return typeof value === 'string' && (STYLES as readonly string[]).includes(value);
}

/**
 * The grammar a palette used to imply.
 *
 * Before the two axes were split, an id chose both, and a reader's `display` has no
 * `style` key to migrate from: their palette is the only evidence of the look they
 * had. So a stored `macos-*` reads as the macOS grammar and an `irssi-*` as the
 * terminal — the same screen they left — and everything else stays in bubbles.
 */
export function styleOfTheme(id: Theme): Style {
  if (id.startsWith('macos-')) return 'macos';
  if (id.startsWith('irssi-')) return 'irc';
  return 'bubbles';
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
}

export function themeAttributes(id: Theme): ThemeAttributes {
  return { 'data-theme': id, 'data-scheme': themeMeta(id).scheme };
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

/**
 * Write the grammar, which is `data-skin` and nothing else.
 *
 * `bubbles` is the base rules in `styles.css` and has no block of its own; the other
 * two are sections of `theme.css` that refine the same components. Keeping this out of
 * `applyTheme` is the whole point of the split: a palette must not be able to change
 * it, and the two axes are written from two different states.
 */
export function applyStyle(root: Pick<ThemeRoot, 'setAttribute'>, style: Style): void {
  root.setAttribute('data-skin', style);
}
