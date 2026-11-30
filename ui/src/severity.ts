import type { Severity } from './types';

/**
 * The severity a payload spells, or `undefined` for a name outside the closed
 * set.
 *
 * `WindowCounts.severity/0` is four atoms — `mention`, `message`, `event`,
 * `none` — and the server has already ranked them by the time a client sees one.
 * A reader that guessed a fifth would paint a colour nothing in grappa ever
 * decided; `undefined` leaves the window as it was drawn.
 */
export function severityOf(raw: unknown): Severity | undefined {
  return raw === 'mention' || raw === 'message' || raw === 'event' || raw === 'none'
    ? raw
    : undefined;
}
