import type { GrappaWindow, Message } from './types';

/**
 * Is this line about me?
 *
 * A nick is mentioned when it stands as a word: `tazzina` is in `tazzina:` and
 * in `ciao tazzina`, and not in `tazzinaro`. IRC has no word boundaries in the
 * Unicode sense — a nick is `[A-Za-z0-9_[]{}\^`|-]+` — so the edge is "not a
 * letter, a digit or one of the nick's own characters", which also catches
 * `tazzina,` and `(tazzina)`.
 */
export function mentions(body: string, nick: string): boolean {
  if (nick === '') return false;
  const escaped = nick.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^A-Za-z0-9_\\-\\[\\]{}^\\x60|])${escaped}($|[^A-Za-z0-9_\\-\\[\\]{}^\\x60|])`, 'i').test(
    body,
  );
}

export interface Notifiable {
  /** The row that just arrived, if it was traffic rather than state. */
  row: Message | null;
  /** The window it landed in, when the client knows it. */
  window: GrappaWindow | undefined;
  /** The account's own nick. */
  me: string;
  /** True when the app is not on screen: a notification for a window you are
   * looking at would be noise. */
  hidden: boolean;
  /** The reader's own switch, in the settings screen. */
  alerts: boolean;
}

/**
 * Whether a row is worth a desktop notification.
 *
 * Four conditions, all of them the reader's: it is a spoken line, it is not
 * yours, it names you, and the window it landed in is not on screen (either
 * because the app is behind another one, or because the channel is muted).
 */
export function shouldNotify({ row, window, me, hidden, alerts }: Notifiable): boolean {
  if (!alerts || !hidden || !row) return false;
  if (row.kind !== 'message' || row.own) return false;
  if (!window || window.muted) return false;
  return mentions(row.body, me);
}

/** The two lines a notification is made of. */
export function notificationOf(row: Message, window: GrappaWindow): { title: string; body: string } {
  return {
    title: window.kind === 'channel' ? window.name : row.author,
    body: window.kind === 'channel' ? `${row.author}: ${row.body}` : row.body,
  };
}
