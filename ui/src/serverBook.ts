import { useSyncExternalStore } from 'react';
import { defaultUrl, forgetServer, loadServers, markDefault, rememberServer } from './servers';
import type { ServerEntry } from './servers';

/**
 * The address book, as one live thing.
 *
 * Two screens show it — the chevron in the address field and the settings panel —
 * and they can be open at the same time: a row added in the settings has to reach
 * the field's menu before the panel closes. So the list is one store outside
 * React rather than a copy per component, and every write goes through here.
 *
 * `localStorage` is the durable half; this module is the half React can watch.
 */
/** Where the last successful login went, for «the last one used». */
export const LAST_KEY = 'tazzina.server.last';

export interface Book {
  list: ServerEntry[];
  /** The address the app opens on: the entry with the tick. */
  preferred: string;
}

let snapshot: Book | null = null;
const listeners = new Set<() => void>();

function read(list?: ServerEntry[]): Book {
  const rows = list ?? loadServers(localStorage);
  return { list: rows, preferred: defaultUrl(localStorage, rows) };
}

function publish(next: Book): void {
  snapshot = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const current = (): Book => (snapshot ??= read());

export function useServerBook(): Book {
  return useSyncExternalStore(subscribe, current, current);
}

/** An address used or saved; the first entry of an empty list becomes the tick. */
export function addServer(value: string, name = ''): void {
  publish(read(rememberServer(localStorage, value, name)));
}

/**
 * The address the door opens on, as the settings asked: the ticked entry, or the
 * one that answered last when the reader preferred that.
 */
export function openingServer(startup: 'default' | 'last'): string {
  if (startup === 'last') {
    const last = localStorage.getItem(LAST_KEY);
    if (last !== null && last.trim() !== '') return last;
  }
  return defaultUrl(localStorage);
}

export function dropServer(id: string): void {
  publish(read(forgetServer(localStorage, id)));
}

/** The tick moves; losing the ticked row hands it to the entry that is left. */
export function useAsDefault(url: string): void {
  markDefault(localStorage, url);
  publish(read());
}
