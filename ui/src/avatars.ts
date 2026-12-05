import type { PeerAvatar } from './api';

/**
 * A peer's avatar, made drawable.
 *
 * The route that serves one wants a bearer, and an `<img src>` cannot send a
 * header: the shell fetches the bytes and hands them back base64, and this turns
 * that into the one string an `<img>` accepts. A data URL is the whole point —
 * there is no second request to authenticate and nothing to leak into a cache
 * that outlives the session.
 */
export function dataUrlOf(avatar: PeerAvatar): string {
  return `data:${avatar.mime};base64,${avatar.data_b64}`;
}

/**
 * Where a peer avatar is filed: by **route**, not by nick.
 *
 * The route the wire carries (`/networks/:id/peer_avatar/:slug`) is what the
 * cache is keyed by on the server too, and it is the only name that cannot
 * collide across networks — a nick can, and two `azzurra` and `libera` peers
 * called `anna` are two different pictures.
 */
export function avatarKey(route: string | null | undefined): string | null {
  if (typeof route !== 'string') return null;
  const trimmed = route.trim();
  return trimmed === '' ? null : trimmed;
}

/**
 * The cache, cut down to the routes a row still names.
 *
 * A whois card is the only thing that draws one of these, and the rows are
 * already capped — the ceiling lives in Rust (`crates/tazzina-core/src/thread.rs`)
 * and names what it let go. The pictures were not capped by anything: a session
 * that reads a few hundred nicks held every one of them as a base64 string, for
 * rows the thread had dropped long before.
 *
 * Kept on the rows that survived and not on a size, so the picture a card still
 * needs is never the one that goes. The same record comes back when nothing has
 * to go, which is what lets a caller run this on every commit.
 */
export function pruneAvatars(
  current: Record<string, string>,
  keep: Iterable<string | null | undefined>,
): Record<string, string> {
  const wanted = new Set<string>();
  for (const route of keep) {
    const key = avatarKey(route);
    if (key !== null) wanted.add(key);
  }
  const routes = Object.keys(current);
  if (routes.every((route) => wanted.has(route))) return current;
  const kept: Record<string, string> = {};
  for (const route of routes) {
    if (wanted.has(route)) kept[route] = current[route];
  }
  return kept;
}
