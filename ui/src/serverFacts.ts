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
 * The narrowing itself is `tazzina_core::digest::facts_of`'s: the session reads
 * the same block for the push it relays, and a second reading in the browser is
 * how two answers about one server start to disagree. A REST answer arrives with
 * the reading under `facts` (`numerics::with_server_facts`); the push arrives
 * already in that shape.
 *
 * Every field is optional on the wire, so every field is optional here: an
 * absent key is a fact the server did not give, never a zero. The two formatters
 * below are copy — `10 MB`, `2 min` — and stay where the words are.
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

/** The answer of `GET /api/server-settings`, as the seam dresses it. */
interface DeliveredFacts {
  facts?: ServerFacts | null;
}

const NOTHING: ServerFacts = { autoAwayDefault: null, upload: null, hosts: [] };

/**
 * The operator's block, whatever arrived — a REST read or a push payload.
 *
 * A delivery that carries no reading is an empty answer, not a reason to read the
 * wire block a second time: «the server did not say» is a legitimate state and a
 * guessed ceiling is not.
 */
export function factsOf(value: unknown): ServerFacts {
  if (value === null || typeof value !== 'object') return { ...NOTHING };
  const delivered = (value as DeliveredFacts).facts;
  if (delivered === null || typeof delivered !== 'object') return { ...NOTHING };
  return delivered;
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
