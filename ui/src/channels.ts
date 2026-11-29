/**
 * Channel names inside a message.
 *
 * IRC spells a channel as `#name` (or `&name` on some networks) and a human
 * writes them in the middle of a sentence: «ci vediamo in #tazzina». The client
 * has to find those without turning every `#` into a link — a `#` inside a URL
 * is a fragment, and `vedi#canale` is not a channel anybody joined.
 *
 * One rule, in one place, so the menu and the tests agree on what a name is.
 */
import type { GrappaWindow } from './types';

export interface Piece {
  kind: 'text' | 'channel';
  value: string;
}

/**
 * What may come just before a name: start of text, whitespace, or an opening
 * bracket or quote. Anything else (`word#x`, `/#x`, `a@#x`) is part of whatever
 * it is attached to.
 */
const CHANNEL = /(^|[\s([<"'])([#&][^\s,.;:!?()[\]{}"'<>|\\]+)/g;

/** Trailing punctuation belongs to the sentence, not to the name. */
const TRAILING = /[.,;:!?)\]}>"']+$/;

/** Every distinct channel named in a text, in the order they appear. */
export function channelsIn(text: string): string[] {
  const found: string[] = [];
  for (const match of text.matchAll(CHANNEL)) {
    const name = match[2].replace(TRAILING, '');
    // A bare `#` or `&` is punctuation, not a channel.
    if (name.length > 1 && !found.includes(name)) found.push(name);
  }
  return found;
}

/**
 * The text cut into plain pieces and channel pieces.
 *
 * The prefix the regex matched (`(^|[\s([<"'])`) is put back into the plain
 * text, so splitting a body and joining it again gives the same string.
 */
export function splitChannels(text: string): Piece[] {
  const pieces: Piece[] = [];
  let at = 0;
  for (const match of text.matchAll(CHANNEL)) {
    const prefix = match[1];
    const raw = match[2];
    const name = raw.replace(TRAILING, '');
    const start = (match.index ?? 0) + prefix.length;
    if (start > at) pieces.push({ kind: 'text', value: text.slice(at, start) });
    if (name.length > 1) {
      pieces.push({ kind: 'channel', value: name });
      const rest = raw.slice(name.length);
      if (rest !== '') pieces.push({ kind: 'text', value: rest });
    } else {
      pieces.push({ kind: 'text', value: raw });
    }
    at = (match.index ?? 0) + match[0].length;
  }
  if (at < text.length) pieces.push({ kind: 'text', value: text.slice(at) });
  return pieces;
}

/**
 * IRC compares channel names without case, so `#Prova` in a sentence is the
 * `#prova` in the sidebar. The server's spelling is what is drawn; the
 * comparison is what decides whether you already have the window.
 */
export function sameChannel(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

export interface ChannelTarget {
  /** A window that already holds the name, the one on this network first. */
  known?: GrappaWindow;
  /** Where a join travels from: the window in view, whatever kind it is. */
  from?: GrappaWindow;
}

/**
 * What the menu on a name should do, decided from the windows there are.
 *
 * `from` is the window on screen and not "the first channel": a join is a
 * network request, the window in view already knows its network, and a menu row
 * that silently does nothing because no channel was open is worse than a menu
 * row that fails out loud.
 */
export function channelTarget(
  windows: GrappaWindow[],
  active: GrappaWindow | undefined,
  name: string,
): ChannelTarget {
  const matching = windows.filter((window) => sameChannel(window.name, name));
  const known = matching.find((window) => window.network === active?.network) ?? matching[0];
  return { ...(known ? { known } : {}), ...(active ? { from: active } : {}) };
}
