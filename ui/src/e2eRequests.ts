import type { E2eRequest } from './api';

/**
 * The consent table (`CLIENT_PROTOCOL.md` §4i), for the two decisions a render takes and
 * the one check a keystroke takes.
 *
 * Everything else about a row is in Rust: `tazzina_doors::e2e_lines::with_consent` dresses
 * the `e2e_requests` answer, so the rows arrive in the order a reader needs — what waits
 * for an answer, then what waits for a dismissal, then the news, oldest first inside each
 * group — with `rank`, `stateKey` and `actions` resolved, and with an `expired` object on
 * every row whose state can lapse.
 *
 * Two things stay here because only this side has them:
 *
 * - **the clock.** `expires_at` is an instant and `now` is the reader's own machine. A row
 *   that must be re-decided on every keystroke cannot wait for a command boundary, so the
 *   comparison is here and nowhere else: everything the comparison then *means* is the
 *   `expired` object the crate already filled in.
 * - **the typed nick**, which is not a row of the table at all: it is checked before it
 *   becomes a request, for the two refusals a reader can fix while typing.
 */

/** What the reader can do with a row, as `with_consent` resolves it. */
export interface Actions {
  accept: boolean;
  refuse: boolean;
  dismiss: boolean;
  cancel: boolean;
}

/** A row that can lapse, read once the deadline has passed. */
export interface LapsedRow {
  /** The word it takes: `expired`. */
  state: string;
  /** `shell.e2e.request.state.expired`. */
  key: string;
  actions: Actions;
  /** `true` for an `incoming` row, which grappa stops listing rather than expiring. */
  hidden: boolean;
}

/** A consent row as `with_consent` sends it: the wire's fields plus the reading. */
export type ConsentRow = E2eRequest & {
  rank: number;
  stateKey: string | null;
  actions: Actions;
  expired?: LapsedRow;
};

/**
 * A request is past its deadline.
 *
 * An answer has no deadline and is never lapsed, and an unparsable date is not a deadline
 * either: showing the row is the safer error, because hiding a request the server still
 * holds is the one mistake nobody can undo from the UI. Which states this can even happen
 * to is the crate's `lapses` — a row with no `expired` cannot lapse at all.
 */
export function lapsed(request: E2eRequest, nowMs: number): boolean {
  if (request.expires_at === null || request.expires_at === undefined) return false;
  const deadline = Date.parse(request.expires_at);
  if (Number.isNaN(deadline)) return false;
  return deadline <= nowMs;
}

/**
 * Why a nick cannot be asked, or null.
 *
 * Grappa answers `400 invalid_line` for a CR, LF or NUL in the target — the line would be
 * forged — and `400 bad_request` for something that is not a nick. The check here is the
 * half a keystroke can catch, and it is kept because it picks one of two translated
 * sentences before anything leaves the pane; the rest is the server's answer.
 */
export function targetProblem(nick: string): 'empty' | 'line' | null {
  const value = nick.trim();
  if (value.length === 0) return 'empty';
  if (/[\r\n\0]/.test(value)) return 'line';
  return null;
}
