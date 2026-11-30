/**
 * When a channel was made, from the one frame that says it.
 *
 * `channel_created` is the 329 RPL_CREATIONTIME for a window, and its payload is
 * `{kind, network: <slug>, channel, created_at: <ISO 8601>}`
 * (`session_wire.ex::channel_created/3`, which formats a `DateTime` — so what
 * arrives is UTC with a `Z`, not a local instant).
 *
 * The date is drawn as the **day** it names, and the day is taken from the string
 * rather than parsed into a `Date`: an ISO `Z` rendered through `toLocaleDateString`
 * shifts by the reader's offset, so a channel made at 23:30 UTC would claim to have
 * been made tomorrow. The wire already says which day it was.
 */

/** `2024-03-01T23:30:00Z` → `2024-03-01`, or null when this is not a date. */
export function createdDay(iso: string | undefined | null): string | null {
  if (typeof iso !== 'string') return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:[T ]|$)/.exec(iso.trim());
  if (match === null) return null;
  const [, year, month, day] = match;
  // A shape check, not a calendar: a month 13 is not something the server sends,
  // and inventing a rollover here would be this client correcting a server fact.
  if (Number(month) < 1 || Number(month) > 12) return null;
  if (Number(day) < 1 || Number(day) > 31) return null;
  return `${year}-${month}-${day}`;
}
