import { readableRow, rowToMessage } from './boot';
import type { WireRow } from './boot';
import type { Me } from './api';
import type { GrappaWindow, Message } from './types';
import { severityOf } from './severity';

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

/**
 * The cursor to write, if this window has moved past the one already sent.
 *
 * The server keeps the maximum, so a cursor that goes backwards is a wasted
 * request — and one we already sent is wasted too. `null` means "nothing to
 * say", which is the answer for a window the reader has not scrolled a row
 * further into.
 */
export function nextCursor(
  sent: Map<string, number>,
  windowId: string,
  newest: number | null,
): number | null {
  if (newest === null) return null;
  const last = sent.get(windowId);
  return last !== undefined && last >= newest ? null : newest;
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
    // A row with nothing to say is not a row: `$server`'s scrollback is mostly
    // bare `server_event`s, one per reconnect, and each would draw the server's
    // host name and nothing else.
    if (!readableRow(row)) continue;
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
    // The counters come with the server's own ranking (`WindowCounts.severity/0`):
    // a badge coloured from a client-side sum would paint a different window than
    // the one the server called a mention.
    const mentions = unread.mentions ?? 0;
    return {
      ...window,
      unread: unread.messages ?? 0,
      mention: mentions > 0,
      mentions,
      severity: severityOf(unread.severity),
    };
  });
}

/** A window was opened: its counter resets, and the badge follows. */
export function markRead(windows: GrappaWindow[], windowId: string): GrappaWindow[] {
  return windows.map((window) =>
    window.id === windowId
      ? { ...window, unread: 0, mention: false, mentions: 0, severity: 'none' as const }
      : window,
  );
}

/**
 * The room without a window, and without the rows it held.
 *
 * A channel you part is not a window any more. The transcript is not lost with
 * it: grappa archives what you leave (`GET /networks/:slug/archive`), and that
 * pane is where the reader goes to find it. Keeping the row as `state: 'left'`
 * meant the list showed a window nothing could be written to, kept until the
 * next cold boot — same action, two outcomes, and a reader reads the slower one
 * as a bug.
 */
export function dropWindow(
  windows: GrappaWindow[],
  messages: Message[],
  windowId: string,
): { windows: GrappaWindow[]; messages: Message[] } {
  return {
    windows: windows.filter((window) => window.id !== windowId),
    messages: messages.filter((message) => message.windowId !== windowId),
  };
}

/**
 * A conversation closed by hand: the window stays (its scrollback is worth
 * reading) but it is no longer a live one. `closed`, not `left`: a DM has no
 * PART, and the row that went away was the server's (`close_query_window`).
 */
export function markClosed(windows: GrappaWindow[], windowId: string): GrappaWindow[] {
  return windows.map((window) =>
    window.id === windowId ? { ...window, state: 'closed', members: [], unread: 0 } : window,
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
/**
 * A row the client draws before the server has confirmed it.
 *
 * IRC has no receipt: grappa answers `201` with the echo row, `202` with no row
 * at all, and the reader's own eye is faster than either. The line appears when
 * it is sent, under a local id, and `settle` swaps in the server's row if one
 * arrives.
 */
export function optimisticRow(
  windowId: string,
  author: string,
  body: string,
  time: string,
): Message {
  return {
    id: `local-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    windowId,
    author,
    time,
    body,
    own: true,
    kind: 'message',
  };
}

/** A row this client drew, as opposed to one the server gave us an id for. */
export function isLocalRow(message: Message): boolean {
  return message.id.startsWith('local-');
}

function sameSpokenLine(message: Message, row: Message): boolean {
  return (
    isLocalRow(message) &&
    message.kind === 'message' &&
    message.windowId === row.windowId &&
    message.body.trim() === row.body.trim() &&
    message.author.toLowerCase() === row.author.toLowerCase()
  );
}

/**
 * Fold a confirmed row into a thread that may already hold its optimistic twin.
 *
 * The twin is replaced in place rather than removed and appended: a line that
 * jumps position under the reader's eyes is worse than a line that arrives a
 * moment late. A row whose id is already in the thread changes nothing, which is
 * what keeps the REST echo and the socket echo from drawing the same message
 * twice.
 */
export function settle(messages: Message[], row: Message | null): Message[] {
  if (!row) return messages;
  if (messages.some((message) => message.windowId === row.windowId && message.id === row.id)) {
    return messages;
  }
  const twin = messages.findIndex(
    (message) => message.windowId === row.windowId && sameSpokenLine(message, row),
  );
  if (twin >= 0) {
    const next = [...messages];
    next[twin] = row;
    return next;
  }
  return [...messages, row];
}

/** Forget one row by id — the optimistic one, when the send never left. */
export function dropRow(messages: Message[], id: string): Message[] {
  return messages.filter((message) => message.id !== id);
}

export function appendRow(messages: Message[], row: Message | null): Message[] {
  if (!row) return messages;
  const seen = messages.some(
    (message) => message.windowId === row.windowId && message.id === row.id,
  );
  return seen ? messages : [...messages, row];
}

/**
 * How many rows a window keeps in memory.
 *
 * A scrollback is a cache of what the reader may scroll back to, not the archive:
 * the server holds the archive, and `list.loadOlder` asks it for the page before
 * the oldest row we still have. Without a ceiling a session that stays open for
 * days pays for every page it ever loaded — and the measured bill was a web
 * process that grew by roughly 100 MB over a login with a handful of windows.
 */
export const THREAD_LIMIT = 400;

/**
 * Drop the oldest rows of every window past `limit`.
 *
 * The same array comes back when nothing goes, so a caller may run this on every
 * commit without a re-render loop. The room interleaves windows, so the cap is
 * counted per window and the rows that stay keep the order they had.
 *
 * What goes was scrolled past hundreds of rows ago, and paging back re-asks the
 * server for it: nothing is lost that `?before=` cannot answer again.
 */
export function trimThread(messages: Message[], limit = THREAD_LIMIT): Message[] {
  const counts = new Map<string, number>();
  for (const message of messages) {
    counts.set(message.windowId, (counts.get(message.windowId) ?? 0) + 1);
  }
  const doomed = new Map<string, number>();
  let excess = 0;
  for (const [windowId, count] of counts) {
    if (count <= limit) continue;
    doomed.set(windowId, count - limit);
    excess += count - limit;
  }
  if (excess === 0) return messages;
  const kept: Message[] = [];
  for (const message of messages) {
    const left = doomed.get(message.windowId) ?? 0;
    if (left > 0) {
      doomed.set(message.windowId, left - 1);
      continue;
    }
    kept.push(message);
  }
  return kept;
}
