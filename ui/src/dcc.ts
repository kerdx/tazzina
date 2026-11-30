import type { DccOffer } from './api';

/**
 * The offers a session is **holding**, as the wire says them.
 *
 * `CLIENT_PROTOCOL.md` §4b is unusually explicit about this one, and each
 * sentence below is one of its warnings turned into code:
 *
 * * an offer is **not** window state — it sits *in* a window, so this map is
 *   keyed by the window the payload names and never mints a window of its own;
 * * `channel` says where to draw the prompt and nothing more, and it is very
 *   often `$server`, because a CTCP from a stranger mints no window;
 * * a resolution is the only signal on every device — a decision taken on a
 *   phone has to take the laptop's banner down — so the removal is driven by
 *   `dcc_offer_resolved` and not by what this client just clicked;
 * * the handle, `offer_id`, is the only field both answers need, so an offer
 *   without one is dropped rather than drawn as a button that cannot work.
 */

/** The window id an offer belongs to: `slug/name`, like every window (§5l). */
export function dccWindowOf(payload: Record<string, unknown>): string | null {
  const network = typeof payload.network === 'string' ? payload.network : '';
  const channel = typeof payload.channel === 'string' ? payload.channel : '';
  if (network === '' || channel === '') return null;
  return `${network}/${channel}`;
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

/** One offer, with every field beyond the handle left as it came. */
export function dccOfferOf(payload: Record<string, unknown>): DccOffer | null {
  const id = text(payload.offer_id);
  if (id === null) return null;
  return {
    offer_id: id,
    from: text(payload.from),
    filename: text(payload.filename),
    size: typeof payload.size === 'number' ? payload.size : null,
    channel: text(payload.channel),
    network: text(payload.network),
  };
}

/** Pending offers, keyed by the window they are drawn in. */
export type DccState = Record<string, DccOffer[]>;

export const NO_OFFERS: DccState = {};

/**
 * One `dcc_offer` or `dcc_offer_resolved` into the map.
 *
 * A resolution removes by handle whatever the reason was (`accepted`,
 * `refused`, `expired`): the banner is not durable UI, and a client that kept
 * one on screen after the hold lapsed would offer a button whose answer is a
 * `404 not_held`.
 */
export function foldDcc(state: DccState, payload: Record<string, unknown>): DccState {
  const window = dccWindowOf(payload);
  if (window === null) return state;
  const kind = payload.kind;

  if (kind === 'dcc_offer') {
    const offer = dccOfferOf(payload);
    if (offer === null) return state;
    // A repeat of the same offer (the after-join snapshot re-pushes every held
    // one, §4b) replaces rather than duplicates: one banner per handle.
    const kept = (state[window] ?? []).filter((row) => row.offer_id !== offer.offer_id);
    return { ...state, [window]: [...kept, offer] };
  }

  if (kind === 'dcc_offer_resolved') {
    const id = text(payload.offer_id);
    if (id === null) return state;
    // A resolution for a window (or a handle) this client never held is not news:
    // answering with a fresh map would re-render every banner for nothing.
    if (state[window] === undefined) return state;
    const kept = (state[window] ?? []).filter((row) => row.offer_id !== id);
    if (kept.length === 0) {
      const { [window]: _dropped, ...rest } = state;
      return rest;
    }
    return { ...state, [window]: kept };
  }

  return state;
}

/**
 * The cold read and the live list, one banner per handle.
 *
 * The live one wins on a tie: it is the same shape, and the cold answer may be
 * a moment older than the push that arrived while the request was in flight.
 */
export function mergeOffers(live: DccOffer[], cold: DccOffer[]): DccOffer[] {
  const seen = new Set<string>();
  const out: DccOffer[] = [];
  for (const offer of [...live, ...cold]) {
    if (seen.has(offer.offer_id)) continue;
    seen.add(offer.offer_id);
    out.push(offer);
  }
  return out;
}
