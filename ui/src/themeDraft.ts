/**
 * The theme editor's state, and the reads of what the door decorates onto an answer.
 *
 * The model itself — the 27 colour keys with the default under each, the eight
 * families, the two sizes, and the three checks `Grappa.Themes.TokenModel.sanitize/1`
 * makes — is `crates/tazzina-doors/src/theme_model.rs`. Nothing here knows a palette,
 * a default or a hex: it knows the *shape* of the three things that module sends.
 *
 * They arrive the way a row's runs do (`with_mirc`): the answer a theme screen opens
 * on carries `model` — the closed vocabulary — and every owned row carries `draft`
 * (the form's starting state, so opening a theme is a read and not a parsing job) and
 * `variables` (the projection onto this shell's tokens, which `serverTheme.ts` writes
 * onto the root). A row that is not decorated is not guessed at: the reader answers
 * null and the screen says so, because a form opened on the wrong palette would save
 * it back.
 *
 * What is left in the webview is the form's own state, the DOM writes, and the
 * turning of a refusal *code* into a sentence in the reader's language.
 */

/** One colour token: the key the server stores it under, and the default hex. */
export interface ThemeColorToken {
  key: string;
  /** A bare `#rrggbb`, the server's own spelling. */
  default: string;
}

/** The closed vocabulary, as the door hands it over. */
export interface ThemeModel {
  /** The 27 keys, in the server's own order. */
  colors: ThemeColorToken[];
  /** The eight-family allowlist. */
  families: string[];
  /** `cover` and `repeat`. */
  sizes: string[];
  /** The draft a new theme opens on: the server's palette, so the first save is valid. */
  emptyDraft: ThemeDraft;
}

export interface ThemeBackgroundDraft {
  /** 0…1, the one field the server always requires. */
  opacity: number;
  /** One of the model's `sizes`. */
  size: string;
  /** A slug from `POST /themes/background`, or null. */
  imageId: string | null;
  /** A key from `GET /themes/backgrounds`, or null. Never both. */
  builtin: string | null;
}

export interface ThemeDraft {
  /** The id of an owned theme when this is an edit, null when it is a new one. */
  id: number | null;
  name: string;
  /** All 27 keys, in the server's spelling, as the model sent them. */
  colors: Record<string, string>;
  fontFamily: string;
  background: ThemeBackgroundDraft;
}

/**
 * What a refused write meant, read from the code the door answers with.
 *
 * The server's own refusal is a `422 validation_failed` with no field in it, so the
 * door names the field (`theme_model::Problem::code`) and this is the translation
 * table: the reason stays Rust's, the words stay the catalogue's.
 */
export type Refusal =
  | { kind: 'name' }
  | { kind: 'color'; key: string }
  | { kind: 'family' }
  | { kind: 'refused' }
  | { kind: 'failed'; detail: string };

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null;
}

function stringsOf(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is string => typeof entry === 'string');
}

function stringsOnly(value: unknown): Record<string, string> {
  const source = record(value);
  if (source === null) return {};
  const out: Record<string, string> = {};
  for (const [key, entry] of Object.entries(source)) {
    if (typeof entry === 'string') out[key] = entry;
  }
  return out;
}

function draftOfRecord(value: unknown): ThemeDraft | null {
  const source = record(value);
  if (source === null) return null;
  const colors = stringsOnly(source.colors);
  const background = record(source.background);
  if (background === null || Object.keys(colors).length === 0) return null;
  if (typeof source.fontFamily !== 'string') return null;
  return {
    id: typeof source.id === 'number' ? source.id : null,
    name: typeof source.name === 'string' ? source.name : '',
    colors,
    fontFamily: source.fontFamily,
    background: {
      opacity: typeof background.opacity === 'number' ? background.opacity : 1,
      size: typeof background.size === 'string' ? background.size : 'cover',
      imageId: typeof background.imageId === 'string' ? background.imageId : null,
      builtin: typeof background.builtin === 'string' ? background.builtin : null,
    },
  };
}

/**
 * The vocabulary, or null for an answer the door did not decorate.
 *
 * A partial model counts as none: half a palette on screen is worse than a sentence
 * saying the model did not arrive.
 */
export function modelOf(answer: unknown): ThemeModel | null {
  const model = record(record(answer)?.model);
  if (model === null) return null;
  const colors: ThemeColorToken[] = [];
  for (const entry of Array.isArray(model.colors) ? model.colors : []) {
    const token = record(entry);
    if (typeof token?.key === 'string' && typeof token.default === 'string') {
      colors.push({ key: token.key, default: token.default });
    }
  }
  const families = stringsOf(model.families);
  const sizes = stringsOf(model.sizes);
  const emptyDraft = draftOfRecord(model.emptyDraft);
  if (colors.length === 0 || families.length === 0 || sizes.length === 0) return null;
  if (emptyDraft === null) return null;
  return { colors, families, sizes, emptyDraft };
}

/**
 * The form's starting state for an owned row, or null when the row carries none.
 *
 * Null is not «an empty theme»: a row the door did not decorate must not open on the
 * default palette, or saving it would overwrite colours nobody chose.
 */
export function draftOf(slot: unknown): ThemeDraft | null {
  return draftOfRecord(record(slot)?.draft);
}

/** The catalogue's keys, as the door read them off `GET /themes/backgrounds`. */
export function builtinKeysOf(answer: unknown): string[] {
  return stringsOf(record(answer)?.builtinKeys);
}

/**
 * The reason a write was refused, from the sentence the transport carried.
 *
 * The door answers a bare code (`name_missing`, `invalid_color:bg`,
 * `invalid_font_family`) where it refused before asking; the server's own answer is
 * a `422 validation_failed`, which is about a field but does not say which.
 */
export function refusalOf(cause: unknown): Refusal {
  const code = cause instanceof Error ? cause.message : String(cause);
  if (code.includes('name_missing')) return { kind: 'name' };
  const color = /invalid_color:([a-z0-9_]+)/.exec(code);
  if (color !== null) return { kind: 'color', key: color[1] };
  if (code.includes('invalid_font_family')) return { kind: 'family' };
  if (code.includes('validation_failed')) return { kind: 'refused' };
  return { kind: 'failed', detail: code };
}
