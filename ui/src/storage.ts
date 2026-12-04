/**
 * The installation's preferences: one document on the disk, and a cache in the window.
 *
 * They used to be `localStorage`, which is a store with three problems this client kept
 * tripping over — it is per-webview (the desktop and the browser build had two sets), it
 * throws on access in a private window, and it is absent under a `file://` origin. The
 * document now lives next to the token (`~/.config/tazzina/prefs.json`, `prefs.rs`), and
 * this module is the only thing that knows it: the rest of the UI still calls
 * `getItem`/`setItem` and never learns where the bytes are.
 *
 * Two rules make that swap invisible:
 *
 * - **reads are synchronous**, from a cache hydrated once before the first render. A
 *   preference read that had to await would turn every `useState(() => load())` into a
 *   spinner.
 * - **writes are a merge, debounced.** Only the keys that changed are sent, so two
 *   windows of one account cannot clobber each other's switches, and a slider being
 *   dragged is one write instead of eighty.
 */

/** What the shell offers: the file, read and patched. */
export interface PrefsTransport {
  read: () => Promise<Record<string, string>>;
  /** A string sets a key, `null` deletes it. Answers the document after the patch. */
  merge: (patch: Record<string, string | null>) => Promise<Record<string, string>>;
  replace: (entries: Record<string, string>) => Promise<Record<string, string>>;
}

/** The slice of `Storage` this client uses — and the shape the components already take. */
export interface StorageLike {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
}

/** How long a burst of writes is coalesced for. Short enough to survive a window close. */
const DEBOUNCE_MS = 150;

let cache: Record<string, string> = {};
let transport: PrefsTransport | null = null;
/** The keys written since the last successful flush, with the value to set (`null` deletes). */
let dirty = new Map<string, string | null>();
let timer: ReturnType<typeof setTimeout> | null = null;

function schedule(): void {
  if (timer !== null) return;
  timer = setTimeout(() => {
    timer = null;
    void flush();
  }, DEBOUNCE_MS);
}

/**
 * The store, as everything else expects it. `setItem` writes through the cache first, so a
 * component that reads the key back in the same tick sees what it just wrote — which is
 * what `localStorage` did and what a naive async swap would break.
 */
export const storage: StorageLike = {
  getItem: (key) => (Object.hasOwn(cache, key) ? cache[key] : null),
  setItem: (key, value) => {
    const text = String(value);
    cache[key] = text;
    dirty.set(key, text);
    schedule();
  },
  removeItem: (key) => {
    delete cache[key];
    dirty.set(key, null);
    schedule();
  },
};

/**
 * Load the document, once, before the first render.
 *
 * A file that has never been written is empty, and that is where a `localStorage` from an
 * older build is still the only copy: it is uploaded whole, exactly once, so nobody loses
 * a theme, a width or a draft to this move.
 */
export async function hydrate(next: PrefsTransport, legacy?: StorageLike | null): Promise<void> {
  transport = next;
  cache = await next.read();
  if (Object.keys(cache).length > 0) return;
  const adopted = legacyEntries(legacy ?? globalThis.localStorage ?? null);
  if (Object.keys(adopted).length === 0) return;
  cache = await next.replace(adopted);
}

function legacyEntries(legacy: StorageLike | null): Record<string, string> {
  const entries: Record<string, string> = {};
  if (legacy === null) return entries;
  try {
    const all = (legacy as unknown as { length?: number }).length;
    if (typeof all !== 'number' || typeof (legacy as unknown as { key?: unknown }).key !== 'function') {
      return entries;
    }
    for (let index = 0; index < all; index += 1) {
      const key = (legacy as unknown as Storage).key(index);
      if (key === null) continue;
      const value = legacy.getItem(key);
      if (value !== null) entries[key] = value;
    }
  } catch {
    // A store that throws on access is a store we do not have; the file is the truth.
  }
  return entries;
}

/**
 * Send the pending writes now.
 *
 * Only the keys the shell accepted are cleared from the queue: a failed flush leaves them
 * dirty, and the next one tries again. Losing a preference silently is worse than writing
 * it twice.
 */
export async function flush(): Promise<void> {
  if (transport === null || dirty.size === 0) return;
  const patch: Record<string, string | null> = {};
  for (const [key, value] of dirty) patch[key] = value;
  try {
    const merged = await transport.merge(patch);
    for (const [key, value] of Object.entries(patch)) {
      // Only what we actually sent is clean: a key written again while the merge was in
      // flight keeps its newer value and goes out with the next flush.
      if (dirty.get(key) === value) dirty.delete(key);
    }
    // The shell is the truth after a merge, and it **replaces** the cache: a key
    // another window removed is absent from the answer, and adding the answer's
    // entries one by one left our copy in place — so the next read resurrected a
    // preference that had been deleted, and the deletion never took.
    //
    // What is still dirty is exempt: it was written here after the merge left, so
    // the answer predates it, and it keeps its value until the next flush carries it.
    const unsent: Record<string, string> = {};
    for (const key of dirty.keys()) {
      if (Object.hasOwn(cache, key)) unsent[key] = cache[key];
    }
    cache = { ...merged, ...unsent };
  } catch {
    // Left dirty on purpose: the next flush retries, and `pending()` lets a test see it.
  }
}

/** How many writes are waiting to reach the disk — for tests, and for the close handler. */
export function pending(): number {
  return dirty.size;
}

/** The whole cache, for a caller that needs to read a key it does not know. */
export function snapshot(): Record<string, string> {
  return { ...cache };
}

/** Forget everything: only a test wants this, and it says so by calling it. */
export function reset(): void {
  cache = {};
  transport = null;
  dirty = new Map();
  if (timer !== null) clearTimeout(timer);
  timer = null;
}
