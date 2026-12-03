/**
 * Tab completion: one token at the caret, and the names around it.
 *
 * The rule is the one every IRC client has taught hands for thirty years: Tab
 * finishes **the word the caret is in**, not the last word of the line; a name
 * completed at the start of a line is addressed (`nick: `), the same name
 * mid-sentence is not (`nick `); and when several names share a prefix, Tab
 * gives the part they all share and stops there rather than guessing.
 *
 * There is no cycling state. A second Tab on an ambiguous prefix therefore does
 * nothing, which is uglier than irssi and much harder to get wrong: a completion
 * that depends on remembering what the last Tab did is a completion that keeps
 * the wrong count after a backspace.
 */

import { isChannelName } from './isupport';

export interface World {
  /** The people in the window: `window.members`, plain nicks. */
  nicks: string[];
  /** The channels the session already knows, so `#` can finish one. */
  channels: string[];
  /**
   * The slash commands, which are the relay's own vocabulary: read from
   * `tazzina_doors::slash::commands()` and handed in, never kept here. This file
   * knows where the caret is; the words are Rust's.
   */
  commands: string[];
  /**
   * The network's channel markers (`CHANTYPES`): «is this word a channel?» is the
   * network's answer, and a `#&` guess cannot reach a `+canale` or a `!gruppo`.
   * Absent means the wide RFC 2812 set, which is what a network that never said
   * anything has.
   */
  chantypes?: string[];
}

export interface Completion {
  draft: string;
  caret: number;
  /** How many candidates matched: more than one means the rest is still open. */
  matches: number;
}

/** What a completed word is followed by. */
const SPACE = ' ';
const ADDRESS = ': ';
/** Punctuation already ends a word: `ciao an,` completes to `ciao anna,`. */
const PUNCTUATION = /^[,.;:!?)\]]$/;

/** The longest prefix every candidate shares, compared the way IRC compares nicks. */
function commonPrefix(words: string[]): string {
  if (words.length === 0) return '';
  const first = words[0];
  let end = first.length;
  for (const word of words.slice(1)) {
    let index = 0;
    while (
      index < end &&
      index < word.length &&
      word[index].toLowerCase() === first[index].toLowerCase()
    ) {
      index += 1;
    }
    end = index;
  }
  return first.slice(0, end);
}

/** One spelling per name: two people cannot be `Anna` and `anna` on the same channel. */
function unique(words: string[]): string[] {
  const seen = new Set<string>();
  const kept: string[] = [];
  for (const word of words) {
    const key = word.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push(word);
  }
  return kept;
}

/**
 * The draft after Tab, or `null` when Tab has no answer.
 *
 * `null` is not a failure: the caller must leave the key alone, so Tab keeps its
 * own meaning (moving the focus) in a composer with nothing to finish.
 */
export function complete(draft: string, caret: number | null, world: World): Completion | null {
  const at = caret === null || caret < 0 || caret > draft.length ? draft.length : caret;
  const token = /[^\s]*$/.exec(draft.slice(0, at))?.[0] ?? '';
  if (token === '') return null;
  const start = at - token.length;
  // Tab finishes **the word the caret is in**, not the half of it to the left: with the
  // caret inside `anna` the tail (`na`) is part of the word being completed, and keeping
  // it turned `ciao anna` into `ciao anna na`.
  const tail = /^[^\s,.;:!?)\]]*/.exec(draft.slice(at))?.[0] ?? '';
  const end = at + tail.length;

  // A slash command only at the head of the line: `/jo` is a command, `e /jo` is
  // a word someone typed in the middle of a sentence.
  const command = token.startsWith('/') && start === 0;
  const channel = isChannelName(token, world.chantypes);
  const prefix = command ? token.slice(1) : token;
  if (prefix === '') return null;

  const pool = unique(command ? world.commands : channel ? world.channels : world.nicks);
  const wanted = prefix.toLowerCase();
  const matches = pool.filter((candidate) => candidate.toLowerCase().startsWith(wanted));
  if (matches.length === 0) return null;

  let word: string;
  let separator: string;
  if (matches.length === 1) {
    word = matches[0];
    // A nick at the head of a line is being addressed, everywhere else it is
    // just a word. A command and a channel are followed by their argument.
    separator = !command && !channel && start === 0 ? ADDRESS : SPACE;
  } else {
    word = commonPrefix(matches);
    // Nothing new: the prefix is already everything they share.
    if (word.length <= prefix.length) return null;
    separator = '';
  }

  if (PUNCTUATION.test(draft.slice(end, end + 1))) separator = '';
  const inserted = `${command ? '/' : ''}${word}${separator}`;
  return {
    draft: `${draft.slice(0, start)}${inserted}${draft.slice(end)}`,
    caret: start + inserted.length,
    matches: matches.length,
  };
}
