import type { E2eRequest } from './api';

/**
 * The consent table, read for a reader.
 *
 * `CLIENT_PROTOCOL.md` §4i gives five states and one of them is a fiction the
 * server tells on purpose: `expired` is **derived, never stored**. No timer fires
 * for it to be right, and an `incoming` request past its deadline is not listed at
 * all — so a client holding one from a moment ago must apply the same rule the
 * server does, or it shows a banner that no longer exists.
 *
 * The other rule is what each state asks of the reader: `incoming` waits for an
 * answer, `outgoing`/`expired` for nothing but a dismissal, `accepted`/`refused`
 * are news that stay until dismissed.
 */

/** A request is past its deadline. An answer has no deadline and is never lapsed. */
export function lapsed(request: E2eRequest, nowMs: number): boolean {
  if (request.expires_at === null || request.expires_at === undefined) return false;
  const deadline = Date.parse(request.expires_at);
  // An unparsable date is not a deadline: showing the row is the safer error.
  if (Number.isNaN(deadline)) return false;
  return deadline <= nowMs;
}

/**
 * What the row is, from the reader's side — `expired` being the one word the wire
 * derives rather than stores.
 */
export function stateOf(request: E2eRequest, nowMs: number): string {
  if (request.state === 'outgoing' && lapsed(request, nowMs)) return 'expired';
  if (request.state === 'incoming' && lapsed(request, nowMs)) return 'expired';
  return request.state;
}

/** Rows worth drawing: an `incoming` past its deadline is not one of them. */
export function visible(requests: E2eRequest[], nowMs: number): E2eRequest[] {
  return requests.filter(
    (request) => !(request.state === 'incoming' && lapsed(request, nowMs)),
  );
}

/**
 * The order a reader needs, not the order the table has: what waits for an answer
 * first, then what waits for a dismissal, then the news. Oldest first inside each
 * group, because the wire's table is oldest first and a reorder inside a group
 * would move a row under a finger.
 */
export function ordered(requests: E2eRequest[], nowMs: number): E2eRequest[] {
  const rank = (request: E2eRequest): number => {
    const state = stateOf(request, nowMs);
    if (state === 'incoming') return 0;
    if (state === 'outgoing' || state === 'expired') return 1;
    return 2;
  };
  return visible(requests, nowMs)
    .map((request, index) => ({ request, index, rank: rank(request) }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map((entry) => entry.request);
}

/**
 * What the reader can do with a row.
 *
 * `accept` needs a **listed device** (it starts a key exchange); `refuse` and
 * `dismiss` do not, and a live `outgoing` one needs the body too because a
 * dismissal of it is a CANCEL — a line to the peer.
 */
export interface Actions {
  accept: boolean;
  refuse: boolean;
  dismiss: boolean;
  cancel: boolean;
}

export function actionsOf(request: E2eRequest, nowMs: number): Actions {
  const state = stateOf(request, nowMs);
  switch (state) {
    case 'incoming':
      return { accept: true, refuse: true, dismiss: false, cancel: false };
    case 'outgoing':
      return { accept: false, refuse: false, dismiss: false, cancel: true };
    // A lapsed asking, an answer: it just goes. No line travels for it.
    default:
      return { accept: false, refuse: false, dismiss: true, cancel: false };
  }
}

/**
 * The i18n key for a state, as a closed map rather than a template string: the
 * catalogue is typed by its keys, and a `\`state.${string}\`` would typecheck only
 * by cast — the one place a missing translation could hide.
 */
export const STATE_KEYS = {
  incoming: 'shell.e2e.request.state.incoming',
  outgoing: 'shell.e2e.request.state.outgoing',
  accepted: 'shell.e2e.request.state.accepted',
  refused: 'shell.e2e.request.state.refused',
  expired: 'shell.e2e.request.state.expired',
} as const;

/**
 * The key for a state, or null when the wire said something this client does not
 * know.
 *
 * Null rather than a fallback: a state a later grappa grows must render as its own
 * word, not as `expired` — a row mislabelled «scaduta» would be dismissed by
 * somebody who meant to answer it.
 */
export function stateKeyOf(
  state: string,
): (typeof STATE_KEYS)[keyof typeof STATE_KEYS] | null {
  return state in STATE_KEYS
    ? STATE_KEYS[state as keyof typeof STATE_KEYS]
    : null;
}

/** The payload a consent line carries: a hint, never a proof. */
export const CONSENT_PAYLOAD = '{"v":2}';

/**
 * Why a nick cannot be asked, or null.
 *
 * Grappa answers `400 invalid_line` for a CR, LF or NUL in the target — the line
 * would be forged — and `400 bad_request` for something that is not a nick. The
 * check here is the half a keystroke can catch; the rest is the server's answer.
 */
export function targetProblem(nick: string): 'empty' | 'line' | null {
  const value = nick.trim();
  if (value.length === 0) return 'empty';
  if (/[\r\n\0]/.test(value)) return 'line';
  return null;
}
