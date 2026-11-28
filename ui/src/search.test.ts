import { describe, expect, it } from 'vitest';
import { searchThread } from './search';
import { EMOJI, insertAt } from './emoji';
import type { Message } from './types';

const said = (id: string, author: string, body: string): Message => ({
  id,
  windowId: 'azzurra/#tazzina',
  author,
  time: '12:00',
  body,
  kind: 'message',
});

const thread = [
  said('1', 'alice', 'ci sono?'),
  said('2', 'bob', 'Perché no'),
  said('3', 'alice', 'domani mattina'),
];

describe('searchThread', () => {
  it('returns the whole thread for an empty query', () => {
    expect(searchThread(thread, '')).toHaveLength(3);
    expect(searchThread(thread, '   ')).toHaveLength(3);
  });

  it('finds a word regardless of case and accents', () => {
    expect(searchThread(thread, 'perche').map((row) => row.id)).toEqual(['2']);
    expect(searchThread(thread, 'PERCHÉ').map((row) => row.id)).toEqual(['2']);
  });

  it('finds a person as well as a word, and keeps the order', () => {
    expect(searchThread(thread, 'alice').map((row) => row.id)).toEqual(['1', '3']);
    expect(searchThread(thread, 'niente')).toEqual([]);
  });
});

describe('insertAt', () => {
  it('inserts where the caret is and moves it past the insertion', () => {
    expect(insertAt('ciao', '🙂', 2)).toEqual({ draft: 'ci🙂ao', caret: 4 });
  });

  it('appends when there is no caret, and clamps a caret past the end', () => {
    // A face is two UTF-16 units long, and the caret counts units, as the
    // textarea does.
    expect(insertAt('ciao', '🙂', null)).toEqual({ draft: 'ciao🙂', caret: 6 });
    expect(insertAt('ciao', '🙂', 99)).toEqual({ draft: 'ciao🙂', caret: 6 });
  });

  it('offers a closed, deduplicated set of faces', () => {
    expect(new Set(EMOJI).size).toBe(EMOJI.length);
    expect(EMOJI).toContain('👍');
  });
});
