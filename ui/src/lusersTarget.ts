import { SERVER_WINDOW } from './boot';
import type { GrappaWindow } from './types';

/**
 * Where a `/lusers` snapshot goes.
 *
 * Two arrivals, one answer. A snapshot a reader asked for belongs where they typed
 * it (`lastVerb`). A snapshot **nobody asked for** arrives at connect — grappa
 * pushes `lusers_bundle` when the session comes up — and used to be dropped for
 * want of a `lastVerb`, which is the §5 gap: «a snapshot that arrives at connect
 * without a /lusers has nowhere to land».
 *
 * The home for a fact about the network is the network's own window (`$server`),
 * which is what that window is: the server talking about itself. The snapshot names
 * its network, so the choice is not a guess — and a snapshot for a network with no
 * `$server` window has no home and is dropped, rather than appending twelve
 * integers to the first conversation in the list.
 */
export function lusersTarget(
  asked: { id: string } | null,
  windows: GrappaWindow[],
  network: string | undefined,
): string | null {
  if (asked !== null) return asked.id;
  if (network === undefined || network === '') return null;
  const server = windows.find(
    (window) => window.network === network && window.name === SERVER_WINDOW,
  );
  return server === undefined ? null : server.id;
}
