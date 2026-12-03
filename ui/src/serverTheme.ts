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
  active = variables;
  applied = [];
  if (variables === null) return applied;
  applied = Object.keys(variables);
  for (const [name, value] of Object.entries(variables)) root.style.setProperty(name, value);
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
