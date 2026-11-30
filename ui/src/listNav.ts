/**
 * Which row the keyboard lands on in the conversation list.
 *
 * The list is a `listbox` and the arrow keys walk it: the arithmetic lives here,
 * off the component, because a clamp written inline is a clamp nobody checks.
 *
 * The list does not wrap. The ends are the ends — an arrow key that jumped from
 * the last conversation to the first would take the reader somewhere they did
 * not ask to go, and this list is ordered by activity, so the two ends are not
 * neighbours in meaning.
 */

export type NavKey = 'ArrowDown' | 'ArrowUp' | 'Home' | 'End';

const KEYS: NavKey[] = ['ArrowDown', 'ArrowUp', 'Home', 'End'];

export function isNavKey(key: string): key is NavKey {
  return (KEYS as string[]).includes(key);
}

/**
 * The index to focus, or -1 when there is nothing to focus.
 *
 * `at` is -1 when the focus is somewhere else — the list is entered from the
 * search field — and then the first press lands on the first row going down and
 * on the last going up, which is what the eye expects from a list entered at its
 * edge.
 */
export function nextRow(at: number, count: number, key: NavKey): number {
  if (count <= 0) return -1;
  const last = count - 1;
  if (key === 'Home') return 0;
  if (key === 'End') return last;
  if (at < 0 || at > last) return key === 'ArrowDown' ? 0 : last;
  return key === 'ArrowDown' ? Math.min(at + 1, last) : Math.max(at - 1, 0);
}
