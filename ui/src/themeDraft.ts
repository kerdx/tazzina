/**
 * The theme editor's model, pure: a draft in, the server's canonical payload out.
 *
 * The hard part is not painting, it is that `POST /themes` and `PATCH /themes/:id`
 * take the **whole** token model or nothing. `Grappa.Themes.TokenModel.sanitize/1`
 * collects-or-bails over the frozen 27 colour keys, refuses a family outside the
 * eight-family allowlist, and reads `background` for an always-required `opacity`
 * plus at most one of `image_id`/`builtin` and a `size` of `cover`/`repeat`. A
 * payload missing one hex is a `422 validation_failed` with no hint about which
 * key, so the client is the one that has to know all 27 — and saying which one is
 * missing here is the difference between a bug report and a click.
 */

/** The 27 colour tokens, in the server's own order (`TokenModel.color_keys/0`). */
export const COLOR_KEYS = [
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
  'nick_0',
  'nick_1',
  'nick_2',
  'nick_3',
  'nick_4',
  'nick_5',
  'nick_6',
  'nick_7',
  'nick_8',
  'nick_9',
  'nick_10',
  'nick_11',
  'nick_12',
  'nick_13',
  'nick_14',
  'nick_15',
] as const;

export type ColorKey = (typeof COLOR_KEYS)[number];

/** The closed font-family allowlist (`TokenModel.font_families/0`). */
export const FONT_FAMILIES = [
  'mono-default',
  'jetbrains-mono',
  'fira-code',
  'iosevka',
  'hack',
  'cascadia-code',
  'source-code-pro',
  'ibm-plex-mono',
] as const;

export type FontFamily = (typeof FONT_FAMILIES)[number];

/** `cover`/`repeat` — the two sizing modes the server stores. */
export const SIZE_MODES = ['cover', 'repeat'] as const;

/** The irssi-dark palette the server itself defaults to, so a new theme starts valid. */
export const DEFAULT_COLORS: Record<ColorKey, string> = {
  bg: '#0a0a0a',
  bg_alt: '#111111',
  fg: '#e0e0e0',
  accent: '#5fafd7',
  muted: '#707070',
  border: '#1f1f1f',
  mention: '#2a1f00',
  mode_op: '#d77070',
  mode_halfop: '#d7af5f',
  mode_voiced: '#70d770',
  mode_plain: '#e0e0e0',
  nick_0: '#ff8c8c',
  nick_1: '#ffb060',
  nick_2: '#ffd060',
  nick_3: '#d8e060',
  nick_4: '#90d870',
  nick_5: '#60d8a8',
  nick_6: '#60d8d8',
  nick_7: '#60b8e8',
  nick_8: '#88a8ff',
  nick_9: '#b890ff',
  nick_10: '#e088e0',
  nick_11: '#ff90c0',
  nick_12: '#e0a888',
  nick_13: '#c0c0c0',
  nick_14: '#a0e8b8',
  nick_15: '#f0d090',
};

export interface ThemeBackgroundDraft {
  /** 0…1, the one field the server always requires. */
  opacity: number;
  size: (typeof SIZE_MODES)[number];
  /** A slug from `POST /themes/background`, or null. */
  imageId: string | null;
  /** A key from `GET /themes/backgrounds`, or null. Never both, never neither's pair. */
  builtin: string | null;
}

export interface ThemeDraft {
  /** The id of an owned theme when this is an edit, null when it is a new one. */
  id: number | null;
  name: string;
  colors: Record<ColorKey, string>;
  fontFamily: FontFamily;
  background: ThemeBackgroundDraft;
}

/** A new theme: the server's own palette, so the first save cannot be refused. */
export function emptyDraft(): ThemeDraft {
  return {
    id: null,
    name: '',
    colors: { ...DEFAULT_COLORS },
    fontFamily: 'mono-default',
    background: { opacity: 0.5, size: 'cover', imageId: null, builtin: null },
  };
}

/**
 * An owned theme, back into a draft.
 *
 * The wire payload is `unknown` by design (the UI carries what the server sent), so
 * every field is read defensively: a key the server grows is carried in `payloadOf`
 * round-trip only if it is one of the 27, and anything unreadable falls back to the
 * default palette rather than blanking the form.
 */
export function draftFromSlot(slot: {
  id: number;
  name: string;
  payload?: unknown;
}): ThemeDraft {
  const draft = emptyDraft();
  draft.id = slot.id;
  draft.name = slot.name;
  const payload = (slot.payload ?? {}) as {
    colors?: Record<string, unknown>;
    font_family?: string;
    background?: { opacity?: unknown; size?: unknown; image_id?: unknown; builtin?: unknown };
  };
  for (const key of COLOR_KEYS) {
    const value = payload.colors?.[key];
    if (typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value)) {
      draft.colors[key] = value.toLowerCase();
    }
  }
  if (FONT_FAMILIES.includes(payload.font_family as FontFamily)) {
    draft.fontFamily = payload.font_family as FontFamily;
  }
  const background = payload.background ?? {};
  if (typeof background.opacity === 'number') {
    draft.background.opacity = Math.min(1, Math.max(0, background.opacity));
  }
  if (SIZE_MODES.includes(background.size as (typeof SIZE_MODES)[number])) {
    draft.background.size = background.size as (typeof SIZE_MODES)[number];
  }
  if (typeof background.image_id === 'string') draft.background.imageId = background.image_id;
  if (typeof background.builtin === 'string') draft.background.builtin = background.builtin;
  return draft;
}

/** `#abc` → `#aabbcc`, lowercased: what the server stores, so what the form shows. */
export function expandHex(value: string): string | null {
  const short = /^#([0-9a-fA-F])([0-9a-fA-F])([0-9a-fA-F])$/.exec(value.trim());
  if (short !== null) {
    const [, r, g, b] = short;
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  const long = /^#[0-9a-fA-F]{6}$/.test(value.trim());
  return long ? value.trim().toLowerCase() : null;
}

/**
 * The keys whose colour is not a usable hex, in the server's order.
 *
 * Returned rather than boolean because «unaPalette non valida» is not an answer a
 * reader can act on: the form marks the fields and names the first one.
 */
export function invalidColors(draft: ThemeDraft): ColorKey[] {
  return COLOR_KEYS.filter((key) => expandHex(draft.colors[key]) === null);
}

/** The name is required by the changeset and is not trimmed by the server. */
export function nameProblem(draft: ThemeDraft): boolean {
  return draft.name.trim().length === 0;
}

/**
 * The canonical payload: the three keys the server's `sanitize/1` demands, with
 * nothing else — an unknown key would be dropped there anyway, and sending it
 * would suggest it travelled.
 *
 * `image_id` and `builtin` are mutually exclusive: a background is either an
 * upload or a catalogue entry, and sending both is `invalid_theme`.
 */
export function payloadOf(draft: ThemeDraft): {
  colors: Record<string, string>;
  font_family: string;
  background: { opacity: number; size: string; image_id?: string; builtin?: string };
} {
  const colors: Record<string, string> = {};
  for (const key of COLOR_KEYS) {
    colors[key] = expandHex(draft.colors[key]) ?? draft.colors[key];
  }
  const background: { opacity: number; size: string; image_id?: string; builtin?: string } = {
    opacity: Math.min(1, Math.max(0, draft.background.opacity)),
    size: draft.background.size,
  };
  if (draft.background.imageId !== null) background.image_id = draft.background.imageId;
  else if (draft.background.builtin !== null) background.builtin = draft.background.builtin;
  return { colors, font_family: draft.fontFamily, background };
}

/**
 * What `GET /themes/backgrounds` answers, read for its keys.
 *
 * The images themselves live behind whatever fronts grappa and this client does
 * not resolve them; the key is what `background.builtin` stores, so the picker can
 * offer the catalogue without pretending to draw it.
 */
export function builtinKeysOf(answer: unknown): string[] {
  const list = (answer as { backgrounds?: unknown })?.backgrounds;
  if (!Array.isArray(list)) return [];
  return list
    .map((entry) => (entry as { key?: unknown; id?: unknown }))
    .map((entry) => (typeof entry.key === 'string' ? entry.key : entry.id))
    .filter((key): key is string => typeof key === 'string');
}
