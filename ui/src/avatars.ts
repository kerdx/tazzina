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
