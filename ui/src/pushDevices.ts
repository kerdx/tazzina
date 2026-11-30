import type { PushDevice } from './api';

/**
 * The push roster, as a screen needs it.
 *
 * A subscription is a device, and the account's own words for it are, in order:
 * the label somebody typed, the browser that registered it, or a row that says it
 * is a device without pretending to know which. The order matters — `user_agent`
 * is best-effort at the server and is often a whole browser string, which is worse
 * than a name and better than nothing.
 */

/** What to call this device on screen. */
export function deviceName(device: PushDevice): string {
  const label = (device.label ?? '').trim();
  if (label !== '') return label;
  const agent = (device.user_agent ?? '').trim();
  if (agent !== '') return shortenAgent(agent);
  return '';
}

/**
 * A user agent made readable: the product and its major version, dropping the
 * comment blocks (`(X11; Linux x86_64)`) that say nothing a reader picks a device
 * by. An agent with no recognisable product is returned as it came.
 */
export function shortenAgent(agent: string): string {
  const stripped = agent.replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim();
  const tokens = stripped.split(' ').filter((token) => token !== '');
  // A UA reads `Mozilla/5.0 … Firefox/124.0`: the last product token is the one a
  // reader recognises, and `Mozilla/5.0` is on every agent ever written.
  const products = tokens.filter(
    (token) => /^[A-Za-z][\w.-]*\/[\d.]+$/.test(token) && !token.startsWith('Mozilla/'),
  );
  if (products.length > 0) return products[products.length - 1];
  return stripped === '' ? agent : stripped;
}

/**
 * The roster in the order it is drawn: named rows first, then by the last time the
 * server used them, newest first, with the never-used ones last.
 *
 * A `last_used_at` that is not a date is treated as absent rather than sorted
 * arbitrarily: an unparsable instant is not evidence of recency.
 */
export function rosterOrder(devices: PushDevice[]): PushDevice[] {
  const named = (device: PushDevice) => ((device.label ?? '').trim() === '' ? 1 : 0);
  const used = (device: PushDevice) => {
    const at = device.last_used_at;
    if (at === undefined || at === null || at === '') return -1;
    const parsed = Date.parse(at);
    return Number.isNaN(parsed) ? -1 : parsed;
  };
  return [...devices].sort((left, right) => {
    const byName = named(left) - named(right);
    if (byName !== 0) return byName;
    return used(right) - used(left);
  });
}
