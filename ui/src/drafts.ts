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
