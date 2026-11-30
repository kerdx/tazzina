import type { GrappaWindow } from './types';

/**
 * The channel's own mode set, as a strip for the header.
 *
 * `channel_modes_changed` (324 after a JOIN, then one per change) folds into
 * `window.channelModes = {letters, params}` — an **empty list is a real answer**
 * (a modeless channel), not «unknown», and `live.ts` already draws that
 * distinction. What was missing is a header that says it, which is the §5 gap:
 * «the header still draws no mode strip».
 *
 * The strip draws **letters only**, on purpose. `params` can hold a channel key
 * (`+k`), and a key on screen is a key on every screenshot; the dialog is where the
 * set is read, and it can ask before showing one. So this module answers the
 * letters, and the names, and never a value.
 */

export type ChannelModes = { letters: string[]; params: Record<string, string | null> };

/** The letters the channel carries, in the server's order, without duplicates. */
export function lettersOf(modes: ChannelModes | undefined | null): string[] {
  if (modes === undefined || modes === null) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const letter of modes.letters) {
    // One character is one mode: a longer string is not a letter this client
    // knows how to spell, and passing it on would draw nonsense in the strip.
    if (typeof letter !== 'string' || letter.length !== 1) continue;
    if (seen.has(letter)) continue;
    seen.add(letter);
    out.push(letter);
  }
  return out;
}

/**
 * The strip, e.g. `+ntk`. Empty string when the channel carries nothing — the
 * caller draws no strip rather than a `+` that would claim a set it does not have.
 */
export function modeStrip(modes: ChannelModes | undefined | null): string {
  const letters = lettersOf(modes);
  return letters.length === 0 ? '' : `+${letters.join('')}`;
}

/**
 * The letters that carry a value, e.g. `['k']`.
 *
 * Not drawn — this is what tells a header (and a test) that a mode has something
 * behind it, so the tooltip can say «chiave» without saying the key.
 */
export function valuedLetters(modes: ChannelModes | undefined | null): string[] {
  if (modes === undefined || modes === null) return [];
  return lettersOf(modes).filter((letter) => modes.params[letter] !== undefined);
}

/**
 * The window's strip, or `''`.
 *
 * A query and a network window have no mode set: `undefined` there is not «the
 * server has not answered yet», it is «this is not a channel».
 */
export function stripOf(window: Pick<GrappaWindow, 'channelModes'>): string {
  return modeStrip(window.channelModes);
}
