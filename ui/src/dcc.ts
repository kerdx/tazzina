import type { DccOffer } from './api';

/**
 * The offers a session is **holding**, keyed by the window they are drawn in.
 *
 * Where a banner goes is the session's answer, not this file's: an offer is not
 * window state, and `CLIENT_PROTOCOL.md` §4b is emphatic that `channel` says where to
 * draw the prompt and nothing more, that the handle is the only field both answers
 * need, and that a resolution is the only signal on every device — so a decision
 * taken on a phone has to take the laptop's banner down.
 *
 * All of that is `tazzina_doors::compose`: `dccFold` for one `dcc_offer` or
 * `dcc_offer_resolved` (it replaces a repeated handle instead of drawing it twice and
 * takes a resolved one down whatever the reason was), `dccMerge` for the cold read and
 * the live list. What stays here is the shape of the map this app keeps in React
 * state, and the empty one it starts from.
 */
export type DccState = Record<string, DccOffer[]>;

export const NO_OFFERS: DccState = {};
