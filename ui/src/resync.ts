import type { Conversation } from './boot';
import { realId } from './thread';
import type { Message, Room } from './types';

/**
 * A socket that comes back is not a cold boot.
 *
 * The session already has windows, threads, badges and member lists: asking
 * `/boot` again must fill the hole a dropped socket left, not rewind the screen.
 * So this merge keeps every window the session knows (with its unread count,
 * its mute, its members and its `state`), appends only the windows `/boot`
 * added while the socket was away, and appends only the rows whose id the
 * thread does not already hold.
 */

/**
 * Server rows in the order the server counts them.
 *
 * A local row (an optimistic line, a `rifiutato:` notice, a whois card) has no
 * id and never moved: it was written *now*, so it stays after the server's rows
 * and keeps the order it arrived in. The sort is stable, which is what makes
 * "same key, same place" true for those rows.
 */
function inServerOrder(rows: Message[]): Message[] {
  const key = (message: Message) => realId(message) ?? Number.MAX_SAFE_INTEGER;
  return [...rows].sort((left, right) => key(left) - key(right));
}

/**
 * One block per window, in a single array.
 *
 * `MessageList` filters by window, so the order *across* windows is only the
 * order of first appearance; only the windows that gained rows are re-sorted,
 * because reordering a thread nobody re-read is a change with no reason.
 */
function regroup(rows: Message[], touched: Set<string>): Message[] {
  const order: string[] = [];
  const blocks = new Map<string, Message[]>();
  for (const row of rows) {
    let block = blocks.get(row.windowId);
    if (!block) {
      block = [];
      blocks.set(row.windowId, block);
      order.push(row.windowId);
    }
    block.push(row);
  }
  const merged: Message[] = [];
  for (const id of order) {
    const block = blocks.get(id) ?? [];
    merged.push(...(touched.has(id) ? inServerOrder(block) : block));
  }
  return merged;
}

const sameRow = (windowId: string, id: string) => `${windowId}\u0000${id}`;

/**
 * `/boot` again, folded into the room on screen.
 *
 * A window `/boot` no longer lists is left alone on purpose: leaving a channel
 * is a thing the thread already said (`/part` writes its row), and erasing the
 * window here would drop the scrollback the reader might still be reading. A
 * window that `/boot` added is appended as the door would have drawn it.
 *
 * A **network** that left the session is the other case, and the one exception:
 * `/boot` answers only the attached networks, so a window on a network that is
 * no longer there is a window nothing can be said in — the whole binding is gone,
 * not just a channel. Those windows go, with their rows, and `/boot` is what says
 * so (`network_detached` carries no state at all; the re-read is the answer). An
 * account whose `/boot` names no network at all is not «everything detached»: it
 * is a boot this client cannot read, and nothing is dropped for it.
 */
export function mergeBoot(current: Room, fresh: Conversation): Room {
  const held = new Set(current.messages.map((row) => sameRow(row.windowId, row.id)));
  const touched = new Set<string>();
  const missed: Message[] = [];
  for (const row of fresh.messages) {
    const key = sameRow(row.windowId, row.id);
    if (held.has(key)) continue;
    held.add(key);
    missed.push(row);
    touched.add(row.windowId);
  }

  const known = new Set(current.windows.map((window) => window.id));
  const added = fresh.windows.filter((window) => !known.has(window.id));
  const announced = new Map(fresh.windows.map((window) => [window.id, window]));

  const attached = new Set(fresh.networks.map((network) => network.slug));
  const detached = new Set(
    attached.size === 0
      ? []
      : current.windows
          .filter((window) => !attached.has(window.network))
          .map((window) => window.id),
  );
  const kept = current.windows.filter((window) => !detached.has(window.id));

  const windows = kept.map((window) => {
    const newer = announced.get(window.id);
    if (!newer) return window;
    // `lastAt` is the instant the list sorts on: it moves forward or not at all,
    // because a stale `/boot` must not push a window that kept talking behind.
    if ((window.lastAt ?? 0) >= (newer.lastAt ?? 0)) return window;
    return { ...window, lastActivity: newer.lastActivity, lastAt: newer.lastAt };
  });

  const survivors = current.messages.filter((row) => !detached.has(row.windowId));
  if (
    missed.length === 0 &&
    added.length === 0 &&
    survivors.length === current.messages.length &&
    windows.every((window, index) => window === current.windows[index])
  ) {
    return current;
  }

  const messages =
    touched.size === 0 && survivors.length === current.messages.length
      ? current.messages
      : regroup([...survivors, ...missed], touched);

  return { windows: [...windows, ...added], messages };
}
