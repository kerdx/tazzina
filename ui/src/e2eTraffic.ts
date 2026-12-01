/**
 * The E2E traffic that arrives **before** a message does (or instead of it):
 * `e2e_incoming`, `e2e_incoming_lost`, and `e2e_send_dropped`.
 *
 * The frames themselves are read in Rust. `tazzina_core::digest` narrows all three —
 * `arriving_of`, `lost_of`, `dropped_of`, and the key the first two share — and those
 * narrowed shapes are what `applied.e2eArriving` and `applied.e2eLost` already carry, so
 * a reader in the webview was a second copy of a question the fold had answered.
 *
 * What stays here is the **state** those frames move and one sentence:
 *
 * - the set of announcements still open, which is React state — a network fact kept per
 *   `network → key` so two networks cannot confuse two `msgid`s — and the count the
 *   header chip draws;
 * - the words for a dropped send's reason, which are the reader's language and therefore
 *   belong beside the catalogue, not in Rust: `digest::Dropped` keeps the server's own
 *   token (`late`, `send_failed`, `session_ended`) on purpose.
 */

/**
 * One announcement, as `digest::Arriving` sends it: a `pkmsg`/`msg` that spans more than
 * one line is announced on its first line and says nothing about what it carries
 * (`CLIENT_PROTOCOL.md` §4l).
 */
export interface Arriving {
  network: string;
  /** The peer's nick, as the wire spelled it — a routing hint, not an identity. */
  from: string;
  fromDid: string;
  /** The device this copy is for: our `did`, or `*` for every listed one. */
  to: string;
  msgid: string;
}

/** A loss, as `digest::Lost` sends it. It has no nick and needs none. */
export interface Lost {
  network: string;
  fromDid: string;
  to: string;
  msgid: string;
}

/** The key an announcement and a loss share: a msgid is unique per sender. */
function arrivalKey(arriving: { fromDid: string; msgid: string }): string {
  return `${arriving.fromDid}/${arriving.msgid}`;
}

/**
 * The three reasons a send can be dropped, in a sentence.
 *
 * A token this build does not know is printed as itself: the reasons are a closed set,
 * and hiding one behind «failed» would lose the only difference the server bothered to
 * make.
 */
const DROP_REASON: Record<string, string> = {
  late: 'troppo tardi per la sua scadenza',
  send_failed: 'una riga non ha raggiunto il socket',
  session_ended: 'la sessione si è fermata',
};

export function dropReason(reason: unknown): string {
  const token = typeof reason === 'string' ? reason : '';
  return DROP_REASON[token] ?? token;
}

/**
 * The announcements still open, folded one frame at a time.
 *
 * Keyed `network → arrivalKey`, so two networks cannot confuse two `msgid`s and a
 * repeated announcement (delivery is at-least-once) is one entry. A message that arrives
 * closes its own announcement; a loss closes it too — that is the rule §4l states, and
 * keeping a lost message «on its way» for ever is the one thing a client must not do.
 *
 * Tracked as state, not as rows: a message on its way is a fact about the network, and a
 * thread that grew a line per announcement would be a thread narrating its own plumbing.
 */
export type Arrivals = Record<string, Record<string, Arriving>>;

export function announce(state: Arrivals, arriving: Arriving): Arrivals {
  const mine = state[arriving.network] ?? {};
  const key = arrivalKey(arriving);
  if (mine[key] !== undefined) return state;
  return { ...state, [arriving.network]: { ...mine, [key]: arriving } };
}

export function resolve(
  state: Arrivals,
  key: { network: string; fromDid: string; msgid: string },
): Arrivals {
  const mine = state[key.network];
  if (mine === undefined) return state;
  const at = arrivalKey(key);
  if (mine[at] === undefined) return state;
  const next = { ...mine };
  delete next[at];
  return { ...state, [key.network]: next };
}

/** How many announcements are open on a network — what the header chip says. */
export function arrivingCount(state: Arrivals, network: string): number {
  return Object.keys(state[network] ?? {}).length;
}
