/**
 * What the server says about itself, folded into the few facts this shell can
 * honestly draw.
 *
 * Two sources, one shape. `GET /api/server-settings` answers the operator's own
 * block (`{http_host_aliases, upload: {…nine caps}, auto_away:
 * {default_debounce_seconds}}`, measured on the local grappa) and
 * `server_settings_changed` pushes the same block when it moves, so a pane that
 * shows them reads once and then follows the push. `bundle_hash` is the other
 * half: `{hash, version}` — the front-end bundle the server currently serves,
 * which is **not** this shell's version and is not compared to it: a native
 * client does not load it, and a number nobody can act on is a number to show
 * and nothing more.
 *
 * Every field is optional on the wire, so every field is optional here: an
 * absent key is a fact the server did not give, never a zero.
 */

export interface UploadCaps {
  image: number | null;
  document: number | null;
  audio: number | null;
  video: number | null;
  /** `video_max_duration_seconds`: a ceiling in time, beside the one in bytes. */
  videoSeconds: number | null;
  /** The whole-storage ceiling, and one account's share of it. */
  global: number | null;
  perUser: number | null;
}

export interface ServerFacts {
  /** `auto_away.default_debounce_seconds` — the number behind «come decide il server». */
  autoAwayDefault: number | null;
  upload: UploadCaps | null;
  hosts: string[];
}

/** The front-end bundle the server serves, and its version. */
export interface Bundle {
  hash: string;
  version: string;
}

function countOf(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function objectOf(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : null;
}

/** The operator's block, whatever arrived — a REST read or a push payload. */
export function factsOf(value: unknown): ServerFacts {
  const block = objectOf(value);
  if (block === null) return { autoAwayDefault: null, upload: null, hosts: [] };
  const away = objectOf(block.auto_away);
  const upload = objectOf(block.upload);
  return {
    autoAwayDefault: countOf(away?.default_debounce_seconds),
    upload:
      upload === null
        ? null
        : {
            image: countOf(upload.image_per_file_cap_bytes),
            document: countOf(upload.document_per_file_cap_bytes),
            audio: countOf(upload.audio_per_file_cap_bytes),
            video: countOf(upload.video_per_file_cap_bytes),
            videoSeconds: countOf(upload.video_max_duration_seconds),
            global: countOf(upload.global_cap_bytes),
            perUser: countOf(upload.per_user_cap_bytes),
          },
    hosts: Array.isArray(block.http_host_aliases)
      ? block.http_host_aliases.filter((host): host is string => typeof host === 'string')
      : [],
  };
}

/** `bundle_hash`, or null when the frame names no hash and no version. */
export function bundleOf(value: unknown): Bundle | null {
  const block = objectOf(value);
  if (block === null) return null;
  const hash = typeof block.hash === 'string' ? block.hash : '';
  const version = typeof block.version === 'string' ? block.version : '';
  if (hash === '' && version === '') return null;
  return { hash, version };
}

/**
 * Bytes as a reader says them: `10 MB`, `1 GB`, `512 B`.
 *
 * The decimal ladder and whole numbers, because that is how the limits were
 * written: the server's 10 485 760 is an operator's `10 MB`, and answering
 * `10.5 MB` (or `10 MiB`) would be this shell correcting the server about its own
 * setting. A cap is a round number by nature; a fraction here would be noise.
 */
export function sizeOf(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '';
  const units = ['B', 'kB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000;
    unit += 1;
  }
  return `${Math.round(value)} ${units[unit]}`;
}

/**
 * The time a cap grants, in words: `2 min`, `1 h 30 min`, `45 s`.
 *
 * A video ceiling is a number of seconds, and 「120」 says nothing a reader can
 * weigh against a file.
 */
export function spanOf(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '';
  const whole = Math.round(seconds);
  if (whole < 60) return `${whole} s`;
  const minutes = Math.floor(whole / 60);
  const rest = whole % 60;
  if (minutes < 60) return rest === 0 ? `${minutes} min` : `${minutes} min ${rest} s`;
  const hours = Math.floor(minutes / 60);
  const left = minutes % 60;
  return left === 0 ? `${hours} h` : `${hours} h ${left} min`;
}
