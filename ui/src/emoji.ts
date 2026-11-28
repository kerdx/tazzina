/**
 * The handful of faces a chat actually uses.
 *
 * A closed list, not a picker of every code point: the composer inserts one of
 * these as text, which is what the wire carries — there is no reaction API here
 * and no image sprite to keep up to date.
 */
export const EMOJI = [
  '😀', '😄', '😅', '🙂', '😉', '😍', '🤔', '😐',
  '😴', '😭', '😤', '🤯', '🥳', '😎', '🙃', '😇',
  '👍', '👎', '👏', '🙏', '💪', '🤝', '👋', '🫶',
  '❤️', '🔥', '✨', '🎉', '☕', '🍕', '🐧', '🚀',
] as const;

/**
 * Put a character where the caret was, and say where it should land after.
 *
 * The textarea is not controlled by the picker: it has a selection the human
 * put there, and inserting at the end would lose it.
 */
export function insertAt(
  draft: string,
  insert: string,
  caret: number | null,
): { draft: string; caret: number } {
  const at = caret === null || caret < 0 || caret > draft.length ? draft.length : caret;
  return {
    draft: `${draft.slice(0, at)}${insert}${draft.slice(at)}`,
    caret: at + insert.length,
  };
}
