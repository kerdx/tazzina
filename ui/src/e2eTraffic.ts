/**
 * The E2E traffic that arrives **before** a message does (or instead of it):
 * `e2e_incoming`, `e2e_incoming_lost`, and `e2e_send_dropped`.
 *
 * None of the three carries a message — that is the whole point of them, and it
 * is why they are handled here rather than in the crypto engine:
 *
 * - `e2e_incoming {network, from, from_did, to, msgid}` is announced on the
 *   first line of a `pkmsg`/`msg` that spans more than one, and says nothing
 *   about what the message is: «grappa has queued nothing yet»
 *   (`CLIENT_PROTOCOL.md` §4l). It is not replayed, and it is closed by the
 *   `e2e_message` carrying the same `from_did` + `msgid`, or by a `_lost`.
 * - `e2e_incoming_lost {network, from_did, to, msgid}` says that message will
 *   not arrive: it never came whole, or the queue refused it, or no listed
 *   device could read it. There is no `from`: grappa no longer holds the nick's
 *   spelling once the message is gone.
 * - `e2e_send_dropped {network, target, msgid, reason}` is the only signal that
 *   a `202`-accepted message of ours then fell — `late`, `send_failed`,
 *   `session_ended` — and it correlates by the `msgid` the send answered with.
 *
 * Tracked as state, not as rows: a message on its way is a fact about the
 * network, and a thread that grew a line per announcement would be a thread
 * narrating its own plumbing. A **drop** is the exception, because it is the
 * only word the reader will ever get about that message.
 */

/** One announcement, narrowed. */
export interface Arriving {
  network: string;
  /** The peer's nick, as the wire spelled it — a routing hint, not an identity. */
  from: string;
  fromDid: string;
  /** The device this copy is for: our `did`, or `*` for every listed one. */
  to: string;
  msgid: string;
}

export function arrivingOf(payload: Record<string, unknown> | null): Arriving | null {
  if (payload === null) return null;
  const text = (key: string) => (typeof payload[key] === 'string' ? (payload[key] as string) : '');
  const network = text('network');
  const msgid = text('msgid');
  const fromDid = text('from_did');
  if (network === '' || msgid === '' || fromDid === '') return null;
  return { network, from: text('from'), fromDid, to: text('to'), msgid };
}

/** The key an announcement and a loss share: a msgid is unique per sender. */
export function arrivalKey(arriving: { fromDid: string; msgid: string }): string {
  return `${arriving.fromDid}/${arriving.msgid}`;
}

/** A loss, narrowed. It has no nick and needs none. */
export interface Lost {
  network: string;
  fromDid: string;
  to: string;
  msgid: string;
}

export function lostOf(payload: Record<string, unknown> | null): Lost | null {
  if (payload === null) return null;
  const text = (key: string) => (typeof payload[key] === 'string' ? (payload[key] as string) : '');
  const network = text('network');
  const msgid = text('msgid');
  const fromDid = text('from_did');
  if (network === '' || msgid === '' || fromDid === '') return null;
  return { network, fromDid, to: text('to'), msgid };
}

/**
 * The three reasons a send can be dropped, in a sentence.
 *
 * A token this build does not know is printed as itself: the reasons are a
 * closed set, and hiding one behind «failed» would lose the only difference the
 * server bothered to make.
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

/** What a drop names: who it was for, and which message it was. */
export interface Dropped {
  network: string;
  target: string;
  msgid: string;
  reason: string;
}

export function droppedOf(payload: Record<string, unknown> | null): Dropped | null {
  if (payload === null) return null;
  const text = (key: string) => (typeof payload[key] === 'string' ? (payload[key] as string) : '');
  const network = text('network');
  const msgid = text('msgid');
  if (network === '' || msgid === '') return null;
  return { network, target: text('target'), msgid, reason: dropReason(payload.reason) };
}

/**
 * The announcements still open, folded one frame at a time.
 *
 * Keyed `network → arrivalKey`, so two networks cannot confuse two `msgid`s and
 * a repeated announcement (delivery is at-least-once) is one entry. A message
 * that arrives closes its own announcement; a loss closes it too — that is the
 * rule §4l states, and keeping a lost message «on its way» for ever is the one
 * thing a client must not do.
 */
export type Arrivals = Record<string, Record<string, Arriving>>;

export function announce(state: Arrivals, arriving: Arriving): Arrivals {
  const mine = state[arriving.network] ?? {};
  const key = arrivalKey(arriving);
  if (mine[key] !== undefined) return state;
  return { ...state, [arriving.network]: { ...mine, [key]: arriving } };
}

export function resolve(state: Arrivals, key: { network: string; fromDid: string; msgid: string }): Arrivals {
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
