import { mircPlainText } from './mirc';
import type { Message } from './types';

/**
 * What a row copies as.
 *
 * The line a reader would have pasted themselves: `nick: what they said`, the
 * attachment's name when there are no words, and the sentence alone for a system
 * row (the client wrote it; there is nobody to attribute it to).
 *
 * Deliberately **not** the rendered row: that carries the clock, the per-message
 * prefix glyph and the avatar, and scraping those back out is a parser nobody
 * asked for. Same reasoning the reference client applies to `copyMessageRow`.
 */
export function rowText(message: Message): string {
  // The clipboard wants the words, not the control bytes somebody's client sent.
  const said = mircPlainText(message.body ?? '').trim();
  // An attachment-only row still has something to copy: its name.
  const body = said !== '' ? said : (message.attachment?.name ?? '').trim();
  if (body === '') return '';
  const author = (message.author ?? '').trim();
  return author === '' ? body : `${author}: ${body}`;
}

/**
 * The text a block of rows copies as.
 *
 * One line per row that has anything to say, oldest first: a selection the reader
 * dragged across is the rows they saw, in the order they read them. A row with
 * nothing to copy is a blank line nobody wants, so it is skipped.
 */
export function rowsText(messages: Message[]): string {
  return messages
    .map(rowText)
    .filter((line) => line !== '')
    .join('\n');
}
