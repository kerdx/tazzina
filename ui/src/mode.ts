import { channelModes, modeOfSigil, takesArgument } from './isupport';
import type { Isupport } from './isupport';

/**
 * A channel's modes, read and written.
 *
 * The two halves are different questions with the same answer for table: what
 * the channel HAS (a letter list plus the value each letter carries), and what a
 * change from that state means on the wire (`+im-kl key`). Both need the
 * network's own table, because `+i` is a flag on one ircd and `+t` needs a value
 * on another — guessing here sends modes the server refuses.
 */
export interface ModeState {
  letters: string[];
  params: Record<string, string | null>;
}

export interface ModeRow {
  letter: string;
  kind: 'a' | 'b' | 'c' | 'd';
  /** What the channel holds now. */
  on: boolean;
  /** The value it carries, when it carries one. */
  value: string | null;
}

/**
 * One row per channel mode this network has, with its current state.
 *
 * Before the 005 the table is empty and so is this list: a dialog of guessed
 * letters is worse than no dialog, because every toggle in it is a mode the
 * network may not have.
 */
export function modeRows(table: Isupport | null | undefined, state: ModeState | null): ModeRow[] {
  return channelModes(table).map(({ letter, kind }) => ({
    letter,
    kind,
    on: state?.letters.includes(letter) === true,
    value: state?.params[letter] ?? null,
  }));
}

/** One toggle as the dialog holds it: on or off, with the typed value when it takes one. */
export type ModeWant = boolean | string;

/**
 * The `MODE` line that takes `before` to the toggles in `wanted`.
 *
 * Returns `null` when nothing changed — an empty line is not a request to send,
 * and a `MODE` with no modes is a query the server answers with the snapshot.
 *
 * Letters go in the network's table order, adds before removes, because a
 * keyhole (`+k`/`-k`) applied twice on the same line otherwise depends on the
 * ircd's own left-to-right reading. Values travel for the modes that take one:
 * type A always (a ban mask), B whenever it is set, C only when being set — a
 * `-l` with a value is a line the server has to refuse.
 */
export function modeCommand(
  table: Isupport | null | undefined,
  before: ModeState | null,
  wanted: Record<string, ModeWant>,
): { modes: string; params: string[] } | null {
  const adds: string[] = [];
  const addParams: string[] = [];
  const removes: string[] = [];
  const removeParams: string[] = [];

  for (const letter of channelModes(table).map((row) => row.letter)) {
    const want = wanted[letter];
    // A letter the dialog never spoke about is «leave it as it is», not «off»:
    // sending `-x` for every mode the reader did not look at would clear a
    // channel nobody asked to change.
    if (want === undefined) continue;

    const takes = takesArgument(table, letter);
    const now = before?.letters.includes(letter) === true;
    const current = before?.params[letter] ?? '';
    // A mode that takes no argument is a switch, so only a boolean speaks for
    // it; a string there is a caller mistake and is not sent as a flag.
    const wants = takes ? (typeof want === 'string' ? want.trim() !== '' : want === true) : want === true;
    if (!takes && typeof want === 'string') continue;

    if (wants && now) {
      // On and staying on — unless its value changed, which is still a `+k`.
      const next = typeof want === 'string' ? want.trim() : '';
      if (!takes || next === '' || next === current) continue;
      adds.push(letter);
      addParams.push(next);
      continue;
    }

    if (wants) {
      adds.push(letter);
      const next = typeof want === 'string' ? want.trim() : '';
      if (takes && next !== '') addParams.push(next);
      // A value that was typed but is not needed is not sent: the server would
      // read it as the next letter's argument.
      continue;
    }

    // Off and staying off is not a change either.
    if (!now) continue;
    removes.push(letter);
    // `-k` carries the key it removes; `-l` never carries the limit it drops,
    // and a list mode is cleared by removing its entries, not by the mode.
    if (takes && current !== '' && letter !== 'l' && !isListMode(table, letter)) {
      removeParams.push(current);
    }
  }

  if (adds.length === 0 && removes.length === 0) return null;
  const modes = `${adds.length > 0 ? `+${adds.join('')}` : ''}${
    removes.length > 0 ? `-${removes.join('')}` : ''
  }`;
  return { modes, params: [...addParams, ...removeParams] };
}

function isListMode(table: Isupport | null | undefined, letter: string): boolean {
  return table?.chanmodes.a.includes(letter) === true;
}

/**
 * The sigil a membership mode letter grants, for the rows that take a nick.
 *
 * Membership modes are deliberately not part of [`modeRows`]: setting one takes
 * a person, not a value, and that is the grants' own door (`/op`, `/voice`, …).
 */
export function sigilOf(table: Isupport | null | undefined, letter: string): string | null {
  return table?.prefix[letter] ?? null;
}

export { modeOfSigil };
