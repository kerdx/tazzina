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
 * The page arrives already shaped and already in the order a thread reads (`room::page` in
 * Rust reverses the server's newest-first answer and drops the rows that are not rows).
 * What is left is the one decision that needs the thread: a row whose id is already held is
 * not a page — a reconnect or a double click must not duplicate a line.
 */
export function mergePage(
  messages: Message[],
  windowId: string,
  held: Message[] = [],
): Message[] {
  const seen = new Set(held.filter((m) => m.windowId === windowId).map((m) => m.id));
  const page: Message[] = [];
  for (const message of messages) {
    if (seen.has(message.id)) continue;
    seen.add(message.id);
    page.push(message);
  }
  return page;
}

/**
 * A page landed for one window: the room keeps every row it holds and puts the page in
 * front of that window's rows.
 *
 * A page used to *replace* the thread, and a row that arrived on the socket while the
 * request was in flight was silently thrown away with it — the newest line of a channel
 * disappeared under the reader until a reload.
 *
 * The order is the **rows'**, not the two lists': a page is not «older than everything the
 * thread holds» — a thread that paged back yesterday holds rows older than the newest
 * page, and appending them drew yesterday's block under today's line. So the union is
 * ordered on the row's own id, which is the server's order, and the rows that have no id
 * (a card, a line not yet answered) keep their place after it, as they do everywhere else.
 */
export function withPage(messages: Message[], windowId: string, page: Message[]): Message[] {
  // A page is **this window's** rows. The caller paints what it kept, and what it kept
  // is a room: copying the whole array in front of the thread drew every other window's
  // line a second time, with the same id twice.
  const own = page.filter((message) => message.windowId === windowId);
  const others = messages.filter((message) => message.windowId !== windowId);
  const held = messages.filter((message) => message.windowId === windowId);
  // A row already on screen keeps its own object: rows are immutable once the archive
  // holds them, and a page that answered with a copy of every line would replace the
  // thread's identity on every click — a re-render with nothing new to draw.
  const seen = new Set(held.map((message) => message.id));
  const merged = [...held];
  for (const message of own) {
    if (seen.has(message.id)) continue;
    seen.add(message.id);
    merged.push(message);
  }
  merged.sort(inRoomOrder);
  const unchanged =
    merged.length === messages.length && merged.every((message, at) => message === messages[at]);
  return unchanged ? messages : [...others, ...merged];
}

/**
 * The room's order: the server's ids ascending, and the rows without one after them.
 *
 * A local row was written *now* and never moved, so it belongs at the end of the thread;
 * two of them keep the order they arrived in, which is what makes the sort stable here.
 */
function inRoomOrder(left: Message, right: Message): number {
  const a = realId(left);
  const b = realId(right);
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return a - b;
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
 * out — a count of zero is the normal answer for the first channel ever, not an
 * error. A client that keeps offering «carica i precedenti» after that keeps
 * asking a question it has already been answered.
 */
export function pageExhausted(page: { count: number }, limit: number): boolean {
  // The count is the page's, before the rows with nothing to draw were dropped: a page of
  // fifty one-line notices is full even if two of them were not rows.
  return page.count < limit;
}

/**
 * The archive's rows without the sealed twins of lines this device decrypted.
 *
 * An encrypted message exists twice: grappa keeps the cipher (a row whose event is
 * `e2e_sealed` and whose `meta.msgid` is its identity) and this device keeps the plaintext
 * (a local row carrying the same msgid). Drawing both shows the same message twice, once
 * unreadable — so the sealed one goes, and only when its twin is here. A sealed row with no
 * twin stays: it is a message this device cannot open, which is a fact and not a gap.
 */
export function withoutSealedTwins(server: Message[], own: Message[]): Message[] {
  const decrypted = new Set(
    own.flatMap((row) => {
      const msgid = row.event?.meta?.['msgid'];
      return row.event?.kind === 'e2e_plain' && typeof msgid === 'string' ? [msgid] : [];
    }),
  );
  if (decrypted.size === 0) return server;
  return server.filter((row) => {
    const msgid = row.event?.meta?.['msgid'];
    return !(row.event?.kind === 'e2e_sealed' && typeof msgid === 'string' && decrypted.has(msgid));
  });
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

/**
 * What a spoken line *is*, for the purpose of telling one copy of it from another: the
 * window, the author without regard to case, and the body as it reads.
 *
 * `null` for a row that is not somebody speaking — a system line is its own row and never
 * the twin of a message, however equal the text.
 */
function lineKey(message: Message): string {
  return [message.windowId, message.author.toLowerCase(), message.body.trim()].join('\u0000');
}

function sameSpokenLine(message: Message, row: Message): boolean {
  return isLocalRow(message) && message.kind === 'message' && lineKey(message) === lineKey(row);
}

/**
 * How many times the room holds this line.
 *
 * Two roads lead to one's own message — the `201` echo and the `message` event on the
 * channel topic — and whichever arrives first, the client's own optimistic copy is in
 * `local`, not in the room: `settle` cannot see it, so the duplicate used to be drawn
 * side by side until the REST answer landed.
 *
 * What separates one copy from another is the **count**, not membership: a body the
 * room already holds once does not speak for the second time the reader types it, and a
 * set answered «already spoken» for both — the line stayed invisible until the echo
 * landed, and a failed second send was reported as delivered.
 */
export function lineCopies(server: Message[], row: Message): number {
  if (row.kind !== 'message') return 0;
  const key = lineKey(row);
  return server.filter(
    (message) => message.kind === 'message' && lineKey(message) === key,
  ).length;
}

/**
 * What the thread draws: the room's rows, then the client's own — minus the ones the
 * server has already spoken for.
 *
 * The two lists are kept apart on purpose (a page replaces the room's and must not take a
 * card or an unsent line with it), so the deduplication belongs at the join, where both
 * are in hand.
 */
export function drawableRows(server: Message[], own: Message[]): Message[] {
  if (own.length === 0) return server;
  // A key the server has spoken N times hides N local copies and not the N+1th: the
  // same words typed twice are two lines, and a set made the second one vanish.
  const spoken = new Map<string, number>();
  for (const message of server) {
    if (message.kind !== 'message') continue;
    const key = lineKey(message);
    spoken.set(key, (spoken.get(key) ?? 0) + 1);
  }
  const held: Message[] = [];
  for (const row of own) {
    if (isLocalRow(row) && row.kind === 'message') {
      const key = lineKey(row);
      const left = spoken.get(key) ?? 0;
      if (left > 0) {
        spoken.set(key, left - 1);
        continue;
      }
    }
    held.push(row);
  }
  return held.length === own.length ? [...server, ...own] : [...server, ...held];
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
  return dropRows(messages, [id]);
}

/**
 * Forget many rows by id.
 *
 * The session keeps the scrollback ceiling (`crates/tazzina-core/src/thread.rs`) and names
 * what it let go, on a frame (`applied.trimmed`) and on a page (`page.trimmed`): the
 * webview draws from its own array, so a row it is not told about stays on screen for
 * ever and `oldestId` points at an anchor the session no longer holds.
 */
export function dropRows(messages: Message[], ids: string[]): Message[] {
  if (ids.length === 0) return messages;
  const gone = new Set(ids);
  return messages.filter((message) => !gone.has(message.id));
}

export function appendRow(messages: Message[], row: Message | null): Message[] {
  if (!row) return messages;
  const seen = messages.some(
    (message) => message.windowId === row.windowId && message.id === row.id,
  );
  return seen ? messages : [...messages, row];
}

/**
 * How many throwaway rows this client keeps per window.
 *
 * A page is fifty rows and the session's ceiling is in Rust
 * (`crates/tazzina-core/src/thread.rs`); this is the same order of magnitude for the
 * half that Rust never sees.
 */
export const LOCAL_LIMIT = 50;

/**
 * Is this row the only copy of something the reader would lose for ever?
 *
 * Two kinds of local row have nowhere else to be. The line typed but not yet
 * answered: a `202` carries no row, so the server's copy does not exist and `settle`
 * has nothing to replace it with. And a line that arrived sealed and was decrypted
 * here — grappa holds the cipher, so no page from `room_page` can bring the words
 * back (§8, «the decrypted line is the third species»). A card is not one of them: a
 * `/whois` can be asked again. A refusal is not either: it is a note about a moment
 * that has already passed.
 */
export function isOnlyCopy(message: Message): boolean {
  if (message.event?.kind === 'e2e_plain') return true;
  return message.kind === 'message' && !message.event;
}

/**
 * This client's own rows, capped per window.
 *
 * `local` was the last array in the shell with no ceiling: every card, every refusal
 * and every decrypted line stayed for as long as the window lived. What the ceiling
 * applies to is the half that can be asked for again — the oldest of each window's
 * cards and notes go first, and the rows that exist nowhere else stay whatever the
 * count, so a session that fails a verb a thousand times holds a thousand lines of
 * text but never loses the line the reader typed.
 *
 * The same array comes back when nothing has to go, which is what lets `keepLocal`
 * run this on every append.
 */
export function capLocal(rows: Message[], limit = LOCAL_LIMIT): Message[] {
  const counts = new Map<string, number>();
  for (const row of rows) {
    if (isOnlyCopy(row)) continue;
    counts.set(row.windowId, (counts.get(row.windowId) ?? 0) + 1);
  }
  const excess = new Map<string, number>();
  let doomed = 0;
  for (const [windowId, count] of counts) {
    if (count <= limit) continue;
    excess.set(windowId, count - limit);
    doomed += count - limit;
  }
  if (doomed === 0) return rows;
  const kept: Message[] = [];
  for (const row of rows) {
    const left = excess.get(row.windowId) ?? 0;
    if (left > 0 && !isOnlyCopy(row)) {
      excess.set(row.windowId, left - 1);
      continue;
    }
    kept.push(row);
  }
  return kept;
}
