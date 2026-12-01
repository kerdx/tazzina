import { hostOf } from './doorError';

/**
 * The servers this reader has been to.
 *
 * A bouncer lives at an address, and somebody with two of them — a box at home
 * and an instance that is not theirs — should not have to remember either. The
 * list is stored beside the rest of the settings and it is the door's address
 * book: one entry is the default, and the default is what the door opens on.
 *
 * Nothing here talks to a server. An entry is a name and an address; the door
 * probes it like any other address somebody typed.
 */
export interface ServerEntry {
  /** The host, which is also the identity: one entry per address. */
  id: string;
  /** What the list shows: the name the reader gave, or the host itself. */
  name: string;
  /** Scheme, host and port, without a trailing slash. */
  url: string;
}

export interface Store {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const LIST_KEY = 'tazzina.servers';
const DEFAULT_KEY = 'tazzina.server.default';

/**
 * The instance a first run opens on.
 *
 * One address, and it is a public one: the door opens already filled, so a
 * reader who has a bouncer of their own only has to replace what is there, and
 * a reader who has none can press «Connetti». What it may not be is somebody's
 * personal box — a stranger's host is not a default, it is a credential typed
 * at a person the reader has never met.
 */
export const PUBLIC_SERVER: ServerEntry = {
  id: 'irc.sindro.me',
  name: 'sindro.me',
  url: 'https://irc.sindro.me',
};

export const SEED: readonly ServerEntry[] = [PUBLIC_SERVER];

/** A private address, where TLS is the exception rather than the rule. */
const PRIVATE = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[::1\])/i;

/**
 * An address as the client will call it.
 *
 * A scheme is added only when there is none, and the choice follows the host: a
 * private address is plain HTTP on a LAN, anything else is HTTPS. Guessing the
 * other way round gives a login that fails on a certificate nobody asked for.
 */
export function normaliseUrl(value: string): string {
  const trimmed = value.trim().replace(/\/+$/, '');
  if (trimmed === '') return '';
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) return trimmed;
  return `${PRIVATE.test(trimmed) ? 'http' : 'https'}://${trimmed}`;
}

/** One entry out of whatever the reader gave: the address decides the identity. */
export function entryFor(value: string, name = ''): ServerEntry {
  const url = normaliseUrl(value);
  const id = hostOf(url);
  const given = name.trim();
  return { id, name: given === '' ? id : given, url };
}

/** The list as stored, or the seed when nothing is stored or the row is broken. */
export function loadServers(store: Store): ServerEntry[] {
  const raw = store.getItem(LIST_KEY);
  if (raw === null) return SEED.map((entry) => ({ ...entry }));
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return SEED.map((entry) => ({ ...entry }));
  }
  if (!Array.isArray(parsed)) return SEED.map((entry) => ({ ...entry }));
  const seen = new Set<string>();
  const list: ServerEntry[] = [];
  for (const item of parsed) {
    if (typeof item !== 'object' || item === null) continue;
    const row = item as { url?: unknown; name?: unknown };
    if (typeof row.url !== 'string' || row.url.trim() === '') continue;
    const entry = entryFor(row.url, typeof row.name === 'string' ? row.name : '');
    if (seen.has(entry.id)) continue;
    seen.add(entry.id);
    list.push(entry);
  }
  return list;
}

export function saveServers(store: Store, list: ServerEntry[]): void {
  store.setItem(LIST_KEY, JSON.stringify(list));
}

/**
 * The address the door opens on: the entry marked default, else the first one,
 * else nothing at all when the reader removed every entry.
 */
export function defaultUrl(store: Store, list = loadServers(store)): string {
  const wanted = store.getItem(DEFAULT_KEY);
  const found = wanted === null ? undefined : list.find((entry) => entry.id === hostOf(wanted));
  return found?.url ?? list[0]?.url ?? '';
}

export function markDefault(store: Store, value: string): void {
  const url = normaliseUrl(value);
  if (url === '') return;
  store.setItem(DEFAULT_KEY, url);
}

/**
 * An address used, kept: the same host never appears twice, and a name the
 * reader gave is not overwritten by the host that would be derived from it.
 */
export function rememberServer(store: Store, value: string, name = ''): ServerEntry[] {
  const entry = entryFor(value, name);
  if (entry.url === '') return loadServers(store);
  const list = loadServers(store);
  const wasEmpty = list.length === 0;
  const at = list.findIndex((row) => row.id === entry.id);
  const next =
    at === -1
      ? [...list, entry]
      : list.map((row, index) =>
          index === at && name.trim() !== '' ? { ...row, name: entry.name } : row,
        );
  saveServers(store, next);
  // The first entry of an empty list is the door's only address, so it is the
  // default as well: a list that remembers nothing is not a list.
  if (wasEmpty) markDefault(store, entry.url);
  return next;
}

/** An entry dropped; losing the default hands it to the entry that is left. */
export function forgetServer(store: Store, id: string): ServerEntry[] {
  const list = loadServers(store).filter((entry) => entry.id !== id);
  saveServers(store, list);
  if (hostOf(store.getItem(DEFAULT_KEY) ?? '') === id) markDefault(store, list[0]?.url ?? '');
  return list;
}
