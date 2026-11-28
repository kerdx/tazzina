import type { Message } from './types';

/**
 * What a reader remembers of a line: the words, not the accents or the case.
 *
 * The same normalisation is used for the needle and the haystack, so searching
 * `perche` finds `perché` and `PERCHE` alike.
 */
const flat = (text: string) =>
  text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

/**
 * The rows of one thread that mention a query, oldest first.
 *
 * Author and body are the two things a search in a conversation can mean, and
 * both are searched at once: looking for `alice` finds her lines, looking for a
 * word finds the lines that say it. An empty query is not a filter — it is the
 * whole thread, so a half-typed search never blanks the screen.
 */
export function searchThread(messages: Message[], query: string): Message[] {
  const needle = flat(query.trim());
  if (needle === '') return messages;
  return messages.filter((message) => flat(`${message.author} ${message.body}`).includes(needle));
}
