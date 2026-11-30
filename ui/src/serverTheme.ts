/**
 * A theme from grappa's gallery, projected onto this shell's tokens.
 *
 * grappa stores a theme as a **closed vocabulary** (`Grappa.Themes.TokenModel`):
 * `colors` with exactly 27 bare hexes — 11 roles and 16 nick slots — plus
 * `font_family` from a curated self-hosted set, plus a `background` that is at
 * most one of an uploads slug and a built-in id, with a `size` and an `opacity`.
 * The vocabulary is the defence (a theme is CSS, and CSS is code), so nothing
 * here parses CSS: it reads 27 strings and writes our own variables.
 *
 * It is a **projection**, not a translation. Our tokens are semantic roles
 * (`--surface`, `--bubble-in`, `--text-secondary`) and grappa's are a palette, so
 * one grappa colour can feed two roles and three of grappa's tokens have no
 * home here at all:
 *
 * - `mode_op` / `mode_halfop` / `mode_voiced` / `mode_plain` are the sigil inks of
 *   a member list this shell draws with `--text-*`; carried, not invented.
 * - `font_family` names a set of self-hosted faces we do not ship; a family we
 *   cannot load would silently fall back, which is worse than not asking.
 * - `mention` is a background tint in grappa and a `color-mix` here, so it rides
 *   `--accent` through the mix rather than a colour of its own.
 *
 * The result is written as inline custom properties on `<html>`, which outrank
 * the palette blocks in `tokens.css` — so clearing them is enough to go back to
 * a local palette, with no rule to undo.
 */

/** The eleven base roles, in the order grappa's token model lists them. */
export const BASE_ROLES = [
  'bg',
  'bg_alt',
  'fg',
  'accent',
  'muted',
  'border',
  'mention',
  'mode_op',
  'mode_halfop',
  'mode_voiced',
  'mode_plain',
] as const;

/** `nick_0` … `nick_15`: how a peer's name is picked out. */
export const NICK_ROLES = Array.from({ length: 16 }, (_, index) => `nick_${index}`);

/** A bare `#rgb` or `#rrggbb`, case-insensitive — and nothing else, ever. */
const HEX = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

export function isHex(value: unknown): value is string {
  return typeof value === 'string' && HEX.test(value);
}

/**
 * The CSS custom properties one theme turns into.
 *
 * Every role that has a home maps to one or two of ours; a value that is not a
 * bare hex is dropped rather than written, because the sanitizer is the server's
 * job and a client that trusted a `url(...)` in a colour slot would be the hole.
 */
export function themeVariables(colors: Record<string, unknown>): Record<string, string> {
  const read = (role: string): string | undefined => {
    const value = colors[role];
    return isHex(value) ? value : undefined;
  };
  const vars: Record<string, string> = {};
  const put = (name: string, role: string) => {
    const value = read(role);
    if (value !== undefined) vars[name] = value;
  };

  // The canvas and the two surfaces it holds: grappa's `bg` is the page, its
  // `bg_alt` the raised one, and our sunken canvas is the page again.
  put('--surface', 'bg');
  put('--canvas', 'bg');
  put('--surface-raised', 'bg_alt');
  put('--bubble-in', 'bg_alt');
  put('--popover', 'bg_alt');

  put('--text-primary', 'fg');
  put('--text-secondary', 'muted');
  put('--text-tertiary', 'muted');

  put('--accent', 'accent');
  put('--accent-ink', 'accent');
  put('--accent-fill', 'accent');

  put('--divider', 'border');

  for (let slot = 0; slot < 16; slot += 1) {
    put(`--nick-${slot}`, `nick_${slot}`);
  }
  return vars;
}

/** What a theme's `background` says, or nothing when it carries none. */
export interface Background {
  /** An uploads slug, re-hosted by grappa: `/uploads/<slug>`. */
  image?: string;
  /** A built-in catalogue key, which this shell cannot resolve. */
  builtin?: string;
  size: 'cover' | 'repeat';
  opacity: number;
}

export function backgroundOf(payload: Record<string, unknown>): Background | null {
  const raw = payload.background;
  if (raw === null || typeof raw !== 'object') return null;
  const map = raw as Record<string, unknown>;
  const image = typeof map.image_id === 'string' && map.image_id !== '' ? map.image_id : undefined;
  const builtin =
    typeof map.builtin === 'string' && map.builtin !== '' ? (map.builtin as string) : undefined;
  if (image === undefined && builtin === undefined) return null;
  const size = map.size === 'repeat' ? 'repeat' : 'cover';
  const opacity = typeof map.opacity === 'number' && Number.isFinite(map.opacity)
    ? Math.min(1, Math.max(0, map.opacity))
    : 1;
  return {
    ...(image === undefined ? {} : { image }),
    ...(builtin === undefined ? {} : { builtin }),
    size,
    opacity,
  };
}

/** The slice of a document element this module touches, so a stub can stand in. */
export interface StyleRoot {
  style: {
    setProperty(name: string, value: string): void;
    removeProperty(name: string): void;
  };
}

/**
 * Write a theme's projection onto the root, clearing what a previous one wrote.
 *
 * `previous` is the list of property names the last projection set: without it a
 * theme that sets twelve of our variables and a second that sets eight would
 * leave the first one's leftovers behind, which is a mix of two palettes nobody
 * chose.
 */
export function applyServerTheme(
  root: StyleRoot,
  colors: Record<string, unknown> | null,
  previous: string[] = [],
): string[] {
  for (const name of previous) root.style.removeProperty(name);
  if (colors === null) return [];
  const vars = themeVariables(colors);
  for (const [name, value] of Object.entries(vars)) root.style.setProperty(name, value);
  return Object.keys(vars);
}

/**
 * The nick ink for a slot, from the server theme when it has one.
 *
 * `authorColor` in `Avatar.tsx` hashes a nick onto its own pairs; a theme with
 * `nick_N` colours is the account saying «these are the sixteen», so the theme
 * wins while it is applied. A missing slot falls back to the local pair.
 */
export function nickColor(slot: number, colors: Record<string, unknown> | null): string | null {
  if (colors === null) return null;
  const value = colors[`nick_${slot}`];
  return isHex(value) ? value : null;
}

/**
 * The colours of the theme currently applied, kept as one module value.
 *
 * `authorColor` is called for every bubble in the thread, and a name's ink is not
 * a prop: reading the live stylesheet per row would be a layout query per frame.
 * So the projection writes the store once and the render reads it, exactly like
 * `i18n.currentLocale()`.
 */
let active: Record<string, unknown> | null = null;

export function setThemeColors(colors: Record<string, unknown> | null): void {
  active = colors;
}

export function themeColors(): Record<string, unknown> | null {
  return active;
}

/**
 * The nick ink a server theme picks for a name, or `null` for the local pairs.
 *
 * The hash is the same shape `Avatar.tsx` uses (a 33-multiplier over the code
 * units), narrowed to sixteen slots — the vocabulary's `nick_0`…`nick_15`. Two
 * renderers must agree on which slot a nick lands in, or the same person would be
 * two colours on one screen.
 */
export function themeNick(nick: string): string | null {
  if (active === null) return null;
  let hash = 0;
  for (const char of nick) hash = (hash * 33 + char.charCodeAt(0)) >>> 0;
  return nickColor(hash % 16, active);
}
