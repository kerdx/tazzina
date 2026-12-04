/**
 * A theme from grappa's gallery, written onto this shell's tokens.
 *
 * grappa stores a theme as a **closed vocabulary** (`Grappa.Themes.TokenModel`):
 * `colors` with exactly 27 bare hexes — 11 roles and 16 nick slots — plus a
 * `font_family` and a `background`. The vocabulary is the defence (a theme is CSS,
 * and CSS is code), and the **projection** from those 27 onto our own tokens
 * (`bg` → `--surface`/`--canvas`, `bg_alt` → `--surface-raised`/`--bubble-in`/`--popover`,
 * `nick_0…15` → `--nick-N`) is `crates/tazzina-doors/src/theme_model.rs`, because it
 * is a fact about the wire's vocabulary and not about a browser.
 *
 * What is left here is what only the webview can do: the write itself. A theme row
 * arrives with its `variables` already resolved (`with_theme_model`), so applying one
 * is a `setProperty` per entry on `<html>` — which outranks the palette blocks in
 * `tokens.css`, so clearing them is enough to go back to a local palette, with no
 * rule to undo.
 *
 * The door projects the colours; the ink that rides them is not part of the wire's
 * vocabulary, so `--text-on-accent` and the two hover fills are derived here from
 * the accent, by measurement (see `projected`).
 */

/** The slice of a document element this module touches, so a stub can stand in. */
export interface StyleRoot {
  style: {
    setProperty(name: string, value: string): void;
    removeProperty(name: string): void;
  };
}

/**
 * The custom properties the applied theme wrote, kept as one module value.
 *
 * `authorColor` is called for every bubble in the thread, and a name's ink is not a
 * prop: reading the live stylesheet per row would be a layout query per frame. So the
 * projection writes the store once, here, and the render reads it — exactly like
 * `i18n.currentLocale()`.
 */
let active: Record<string, string> | null = null;

/**
 * The property names the last projection wrote, so the next one can take them off.
 *
 * The two callers only ever hand in the new theme: the old one's names are this module's
 * to remember, and a caller that had to thread them was a caller that forgot.
 */
let applied: string[] = [];

/**
 * The projection a theme row carries, as the door resolved it, or null when the row
 * carries none («nessuna», or a row that was not decorated).
 */
export function variablesOf(slot: unknown): Record<string, string> | null {
  const variables = (slot as { variables?: unknown } | null | undefined)?.variables;
  if (typeof variables !== 'object' || variables === null) return null;
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(variables as Record<string, unknown>)) {
    if (typeof value === 'string') out[name] = value;
  }
  return Object.keys(out).length === 0 ? null : out;
}

/** The floor every ink of a projected accent has to clear. */
export const MIN_TEXT_RATIO = 4.5;

/** The two inks a projected accent can carry, as the palettes here write them. */
const INK_ON_DARK = '#ffffff';
const INK_ON_LIGHT = '#0b0b0b';

/** How far a hover fill moves away from the accent, as a share of the distance. */
const HOVER_STEP = 0.12;

/** A `#rgb`/`#rrggbb` as three channels, or `null` for anything else. */
function channels(hex: string): [number, number, number] | null {
  const digits = hex.trim().replace('#', '');
  const full =
    digits.length === 3
      ? digits
          .split('')
          .map((digit) => digit + digit)
          .join('')
      : digits;
  if (!/^[0-9a-f]{6}$/i.test(full)) return null;
  return [
    parseInt(full.slice(0, 2), 16),
    parseInt(full.slice(2, 4), 16),
    parseInt(full.slice(4, 6), 16),
  ];
}

/** WCAG relative luminance of a bare hex, or `null` when it is not one. */
export function luminance(hex: string): number | null {
  const rgb = channels(hex);
  if (rgb === null) return null;
  const linear = rgb.map((channel) => {
    const value = channel / 255;
    return value <= 0.03928 ? value / 12.92 : Math.pow((value + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
}

/** The WCAG ratio between two colours, or `null` when either is not a bare hex. */
export function contrast(one: string, other: string): number | null {
  const a = luminance(one);
  const b = luminance(other);
  if (a === null || b === null) return null;
  const [high, low] = a > b ? [a, b] : [b, a];
  return (high + 0.05) / (low + 0.05);
}

/**
 * The ink a server theme's accent carries: whichever of white and near-black
 * measures the better ratio on it.
 *
 * A theme is a *closed vocabulary of colours*, not a pair, so the ink is the
 * client's to pick — and picking it by measurement is the difference between the
 * pastel default (`#5fafd7`, where white is 2.44:1) and a label that reads. Ties
 * go to white, which is what a reader expects on a blue.
 */
export function accentInk(accent: string): string | null {
  const white = contrast(INK_ON_DARK, accent);
  const black = contrast(INK_ON_LIGHT, accent);
  if (white === null || black === null) return null;
  return white >= black ? INK_ON_DARK : INK_ON_LIGHT;
}

/**
 * A hover fill for an accent: the accent moved *away* from its own ink, so the
 * pointer landing on a control never costs it contrast.
 *
 * Without this the hover came from the local palette (`--accent-hover` is ours,
 * not the theme's), so a pink gallery theme turned Telegram blue under the
 * pointer.
 */
export function accentHover(accent: string, ink: string): string | null {
  const rgb = channels(accent);
  if (rgb === null) return null;
  const away = ink === INK_ON_DARK ? 0 : 255;
  const moved = rgb.map((channel) => Math.round(channel + (away - channel) * HOVER_STEP));
  return `#${moved.map((channel) => channel.toString(16).padStart(2, '0')).join('')}`;
}

/**
 * The projection the door resolved, plus the three tokens that are a fact about
 * the accent rather than about our palette.
 *
 * `theme_model` maps grappa's roles onto our tokens but stops at the colours
 * themselves: `accent` lands on `--accent`, `--accent-ink` and `--accent-fill`,
 * while `--text-on-accent` and the two hover fills keep *this* skin's values. A
 * theme with a pale accent then drew white on pale blue (2.44:1 for the server's
 * own default palette), and one with a dark accent drew near-black on black in
 * `irssi-dark`. A value the door sends always wins, so a future projection can
 * take these over.
 */
export function projected(variables: Record<string, string>): Record<string, string> {
  const out = { ...variables };
  const accent = variables['--accent'];
  if (accent === undefined) return out;
  const ink = accentInk(accent);
  if (ink === null) return out;
  if (out['--text-on-accent'] === undefined) out['--text-on-accent'] = ink;
  const hover = accentHover(accent, out['--text-on-accent']);
  if (hover === null) return out;
  if (out['--accent-hover'] === undefined) out['--accent-hover'] = hover;
  if (out['--accent-fill-hover'] === undefined) out['--accent-fill-hover'] = hover;
  return out;
}

/**
 * Write a theme's projection onto the root, clearing what a previous one wrote.
 *
 * `previous` is the list of property names the last projection set: without it a
 * theme that sets twelve of our variables and a second that sets eight would leave
 * the first one's leftovers behind, which is a mix of two palettes nobody chose.
 *
 * It also fills the store the render reads, because every caller had to do both and
 * the second caller is where they drift apart.
 */
export function applyServerTheme(
  root: StyleRoot,
  variables: Record<string, string> | null,
  previous: string[] = applied,
): string[] {
  // The default is what *this module* wrote last time: both callers passed nothing, so the
  // removal loop never ran and «Nessuna» left the theme's properties on `<html>` — the
  // gallery said «no theme» while the page still wore the last one, and the local palette
  // could not come back without a reload.
  for (const name of previous) root.style.removeProperty(name);
  active = variables === null ? null : projected(variables);
  applied = active === null ? [] : Object.keys(active);
  if (active === null) return applied;
  for (const [name, value] of Object.entries(active)) root.style.setProperty(name, value);
  return applied;
}

/**
 * The nick ink a server theme picks for a name, or `null` for the local pairs.
 *
 * The hash is the same shape `Avatar.tsx` uses (a 33-multiplier over the code units),
 * narrowed to sixteen slots — the vocabulary's `nick_N`, whose colours the theme
 * brought. Two renderers must agree on which slot a nick lands in, or the same person
 * would be two colours on one screen; `theme_model::nick_slot` is the same function in
 * Rust, and its tests pin the slots these two must share.
 *
 * The inks themselves are not read here: `--nick-N` was already resolved by the
 * projection, and a theme that does not carry a slot leaves the variable unwritten, so
 * a missing one falls back to the local pair.
 */
export function themeNick(nick: string): string | null {
  if (active === null) return null;
  let hash = 0;
  for (const char of nick) hash = (hash * 33 + char.charCodeAt(0)) >>> 0;
  return active[`--nick-${hash % 16}`] ?? null;
}
