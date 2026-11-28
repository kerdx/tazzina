import { rowToMessage } from './boot';
import type { WireRow } from './boot';
import type { Me } from './api';
import type { GrappaWindow, Message } from './types';

/**
 * The pure half of the scrollback: what a page of rows means to a thread, and
 * which id a read cursor should point at.
 *
 * Kept out of `App` because each of these is a decision the server will hold you
 * to — `?before=` with the wrong end of the thread asks for rows you already
 * have, and a cursor of zero claims a window nobody has read.
 */

/** A row id we may send back to the server: local rows have none. */
export function realId(message: Message): number | null {
  const id = Number(message.id);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

/** The newest row of a window — where "I have read up to here" points. */
export function newestId(messages: Message[], windowId: string): number | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.windowId !== windowId) continue;
    const id = realId(message);
    if (id !== null) return id;
  }
  return null;
}

/** The oldest row of a window — the anchor for paging further back. */
export function oldestId(messages: Message[], windowId: string): number | null {
  for (const message of messages) {
    if (message.windowId !== windowId) continue;
    const id = realId(message);
    if (id !== null) return id;
  }
  return null;
}

/**
 * One page from `GET …/messages`, in thread order.
 *
 * The server answers **newest first**; a thread reads oldest first, so the page
 * is reversed. Rows are dropped when their id is already in the thread: a
 * reconnect or a double click must not duplicate a line.
 */
export function threadPage(
  rows: WireRow[],
  windowId: string,
  nick: string | null,
  held: Message[] = [],
): Message[] {
  const seen = new Set(held.filter((m) => m.windowId === windowId).map((m) => m.id));
  const page: Message[] = [];
  for (const row of rows.slice().reverse()) {
    const id = String(row.id);
    if (seen.has(id)) continue;
    seen.add(id);
    page.push(rowToMessage(row, windowId, nick));
  }
  return page;
}

/**
 * `/me`'s counters, folded onto the windows they belong to.
 *
 * A window the server did not count keeps what it had: absence is not zero, and
 * a boot that answered before a window existed must not wipe a badge.
 */
export function withUnread(windows: GrappaWindow[], me: Me): GrappaWindow[] {
  return windows.map((window) => {
    const unread = me.unread_counts?.[window.network]?.[window.name];
    if (!unread) return window;
    return {
      ...window,
      unread: unread.messages ?? 0,
      mention: (unread.mentions ?? 0) > 0,
    };
  });
}

/** A window was opened: its counter resets, and the badge follows. */
export function markRead(windows: GrappaWindow[], windowId: string): GrappaWindow[] {
  return windows.map((window) =>
    window.id === windowId ? { ...window, unread: 0, mention: false } : window,
  );
}

/**
 * Whether a page was the last one.
 *
 * The server answers with fewer rows than asked for when the scrollback runs
 * out — an empty array is the normal answer for the first channel ever, not an
 * error. A client that keeps offering «carica i precedenti» after that keeps
 * asking a question it has already been answered.
 */
export function pageExhausted(rows: unknown[], limit: number): boolean {
  return rows.length < limit;
}

/**
 * Append a row unless the thread already holds that id.
 *
 * Two roads lead to the same line: the REST echo (`201` answers with the row it
 * stored) and the `message` event on the channel topic. The echo arrives first —
 * a few milliseconds after the click — so the human sees their own line at once;
 * the event then finds it already there and is dropped. Without this the socket
 * copy would double every message the client sent.
 */
export function appendRow(messages: Message[], row: Message | null): Message[] {
  if (!row) return messages;
  const seen = messages.some(
    (message) => message.windowId === row.windowId && message.id === row.id,
  );
  return seen ? messages : [...messages, row];
}
