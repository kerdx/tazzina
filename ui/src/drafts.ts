/**
 * What was typed before, per window, and the two arrows that walk it.
 *
 * A composer that forgets the line you just sent makes you retype it, and the
 * reference client recalls it with the up arrow — the gesture every shell has
 * taught. The rules that matter are here, pure and testable; the pane only wires
 * keys to them.
 *
 * Three decisions worth knowing:
 *
 * - the walk is **per window**, because a channel and a query are two
 *   conversations and mixing their lines is how you post in the wrong one;
 * - the live draft is not lost: stepping down past the newest line gives back
 *   what was being typed (`at: -1` is "the composer as it was");
 * - a line sent twice in a row is recorded once: pressing up twice to re-read
 *   the same sentence is not a request to send it twice.
 *
 * The history **survives a reload**: what you typed in a channel an hour ago is
 * still there when you come back, which is the behaviour every shell that keeps a
 * history has taught. It lives in `localStorage` under one key, capped twice — fifty
 * lines a window (the session's own limit) and twelve windows, oldest forgotten —
 * because a client that grows without a ceiling on a shared machine is a client that
 * fills somebody's disk with their own conversations.
 */

/** How many lines one window remembers. Enough to hold a session's worth. */
export const HISTORY_LIMIT = 50;

export type Walk = {
  /** `-1` means "the live draft", anything else is an index into history. */
  at: number;
  text: string;
};

/** Record a sent line: newest last, no immediate duplicate, capped. */
export function recordLine(history: string[], line: string): string[] {
  const said = line.trim();
  if (said === '') return history;
  if (history[history.length - 1] === said) return history;
  const next = [...history, said];
  return next.length > HISTORY_LIMIT ? next.slice(next.length - HISTORY_LIMIT) : next;
}

/**
 * The histories, one per window, kept outside React.
 *
 * The pane is remounted on every window switch (`Chat` keys it by id), so state
 * inside the component would forget a channel the moment you looked at another —
 * while a reader who comes back expects their lines to still be there. A module
 * map survives the remount, and it is the same lifetime as the session.
 */
const HISTORY = new Map<string, string[]>();

/** What one window has sent so far, oldest first. */
export function historyOf(windowId: string): string[] {
  return HISTORY.get(windowId) ?? [];
}

/** Remember a sent line for one window, and hand back the new history. */
export function remember(windowId: string, line: string): string[] {
  const next = recordLine(historyOf(windowId), line);
  // Delete before set: `Map.set` on a key that is already there keeps its **old**
  // position, and `persist` prunes by that order — so the window the reader had just
  // typed in was the first one dropped, and eleven windows untouched for hours stayed.
  HISTORY.delete(windowId);
  HISTORY.set(windowId, next);
  return next;
}

/**
 * Walk one step through the history.
 *
 * Up from the live draft reaches the newest line; up again walks back; at the
 * oldest it stays there (a composer that jumps to the newest is a trap). Down
 * walks forward and, past the newest, gives the live draft back untouched.
 */
export function recall(
  history: string[],
  at: number,
  direction: 'up' | 'down',
  live: string,
): Walk {
  if (history.length === 0) return { at: -1, text: live };
  if (direction === 'up') {
    const next = at === -1 ? history.length - 1 : Math.max(0, at - 1);
    return { at: next, text: history[next] };
  }
  if (at === -1) return { at: -1, text: live };
  const next = at + 1;
  if (next >= history.length) return { at: -1, text: live };
  return { at: next, text: history[next] };
}

/** How many windows keep a history. Beyond this the oldest is forgotten. */
export const WINDOW_LIMIT = 12;

/** The key the histories live under, one entry for all of them. */
export const HISTORY_KEY = 'tazzina.history';

/** Every window's history, as the map it is read back into. */
export type Histories = Record<string, string[]>;

/**
 * A store, injected so the persistence is testable without a browser.
 *
 * `localStorage` throws in a private window on some engines and is absent in the
 * Rust shell's webview under a file URL: a throwing store must not take the
 * composer with it, which is why every call site here swallows the failure.
 */
export interface HistoryStore {
  read: (key: string) => string | null;
  write: (key: string, value: string) => void;
}

const VOLATILE: HistoryStore = { read: () => null, write: () => {} };

let store: HistoryStore | null = null;

/** Point the module at a store (the app points it at `localStorage`). */
export function setHistoryStore(next: HistoryStore | null): void {
  store = next;
  for (const id of [...HISTORY.keys()]) HISTORY.delete(id);
}

function activeStore(): HistoryStore {
  if (store !== null) return store;
  try {
    const scope = globalThis as { localStorage?: Storage };
    const storage = scope.localStorage;
    if (storage !== undefined) {
      return {
        read: (key) => storage.getItem(key),
        write: (key, value) => storage.setItem(key, value),
      };
    }
  } catch {
    // A store that throws on access is a store we do not have.
  }
  return VOLATILE;
}

/** Serialise the histories. An empty map is `{}`, never `null`. */
export function encodeHistories(histories: Histories): string {
  return JSON.stringify(histories);
}

/**
 * Read them back, tolerating everything a hand-edited or older key can hold.
 *
 * A value that is not an object, an entry that is not an array of strings, a window
 * with no lines: all of it is dropped rather than repaired. A history is a
 * convenience, and one that cannot be read is not worth a broken composer.
 */
export function decodeHistories(text: string | null): Histories {
  if (text === null || text === '') return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return {};
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
  const out: Histories = {};
  for (const [id, lines] of Object.entries(parsed as Record<string, unknown>)) {
    if (!Array.isArray(lines)) continue;
    const kept = lines
      .filter((line): line is string => typeof line === 'string' && line.trim() !== '')
      .slice(-HISTORY_LIMIT);
    if (kept.length > 0) out[id] = kept;
  }
  return out;
}

/**
 * Record a line for a window, and put that window at the end of the order.
 *
 * The insertion order of the object *is* the recency order, because
 * `decodeHistories` rebuilds it in the order the key holds: a window that was used
 * moves to the back, and the oldest keys are what `pruneHistories` drops.
 */
export function rememberWindow(histories: Histories, id: string, line: string): Histories {
  const next: Histories = {};
  for (const [key, lines] of Object.entries(histories)) {
    if (key !== id) next[key] = lines;
  }
  const kept = recordLine(histories[id] ?? [], line);
  if (kept.length > 0) next[id] = kept;
  return next;
}

/** Keep the last `WINDOW_LIMIT` windows and drop the rest. */
export function pruneHistories(histories: Histories): Histories {
  const entries = Object.entries(histories);
  if (entries.length <= WINDOW_LIMIT) return histories;
  const out: Histories = {};
  for (const [id, lines] of entries.slice(entries.length - WINDOW_LIMIT)) out[id] = lines;
  return out;
}

/** Load the persisted histories into the module map, once. */
export function loadHistories(): void {
  const stored = decodeHistories(activeStore().read(HISTORY_KEY));
  HISTORY.clear();
  for (const [id, lines] of Object.entries(stored)) HISTORY.set(id, lines);
}

/** Write the module map back, pruned. Best-effort: a full quota is not an error. */
function persist(): void {
  const asObject: Histories = {};
  for (const [id, lines] of HISTORY) asObject[id] = lines;
  const pruned = pruneHistories(asObject);
  if (Object.keys(pruned).length !== Object.keys(asObject).length) {
    const keep = new Set(Object.keys(pruned));
    for (const id of [...HISTORY.keys()]) if (!keep.has(id)) HISTORY.delete(id);
  }
  try {
    activeStore().write(HISTORY_KEY, encodeHistories(pruned));
  } catch {
    // A refused write (quota, private mode) leaves the session's own history in
    // memory, which is where it was before this existed.
  }
}

/** The histories, read and written through the store. */
export function rememberAndPersist(windowId: string, line: string): string[] {
  const next = remember(windowId, line);
  persist();
  return next;
}

/**
 * The line being written, per window — the one thing no other store holds.
 *
 * `remember` keeps what was **sent**, so a composer that unmounted (and `Chat` unmounts
 * it on every switch, `key={active.id}`) took a half-written sentence with it: the reader
 * came back to an empty box. This map is beside it, on the same lifetime as the session,
 * and deliberately **in memory only** — an unsent line is not a conversation to keep on a
 * shared machine's disk, and a reload lands on the door anyway.
 *
 * A `Map` and not React state for the reason above; insertion order is recency, and
 * `keepDraft` moves a window to the end (`Map.set` on a key that is already there does
 * not), so the cap drops the window used longest ago rather than the one being used.
 */
const LIVE_DRAFT = new Map<string, string>();

/** What one window's composer held when the reader last saw it. */
export function draftOf(windowId: string): string {
  return LIVE_DRAFT.get(windowId) ?? '';
}

/** Remember a window's composer text; an empty one is «nothing was being written». */
export function keepDraft(windowId: string, text: string): void {
  LIVE_DRAFT.delete(windowId);
  if (text === '') return;
  LIVE_DRAFT.set(windowId, text);
  for (const id of [...LIVE_DRAFT.keys()]) {
    if (LIVE_DRAFT.size <= WINDOW_LIMIT) break;
    LIVE_DRAFT.delete(id);
  }
}

/** Forget a window's composer text — the window is gone, and so is what was in it. */
export function forgetDraft(windowId: string): void {
  LIVE_DRAFT.delete(windowId);
}

/**
 * What the composer holds once a send has been answered.
 *
 * The field is cleared **only** when the line actually left, and only if it still holds
 * that line: a door that refused (an expired token, a dead proxy) used to clear the box
 * anyway, and the reader's only copy went with it — so a refusal keeps the text, and a
 * reader who typed on while the request was in flight keeps what they typed.
 */
export function afterSend(sent: string, current: string, delivered: boolean): string {
  if (!delivered) return current;
  return current === sent ? '' : current;
}

/**
 * What the ⋯ menu writes into the composer: the command it hands over, after whatever
 * was already being written, never in place of it.
 *
 * The reply path made the same decision for the same reason (`compose('appendQuote')`):
 * a menu click that destroys a half-written line is a bug, not a convenience. A command
 * keeps its trailing space so the caret lands where the argument starts.
 */
export function withCommand(draft: string, command: string): string {
  const kept = draft.replace(/\s+$/, '');
  return kept === '' ? command : `${kept} ${command}`;
}
