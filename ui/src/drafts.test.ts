import { describe, expect, it } from 'vitest';
import { HISTORY_LIMIT, recall, recordLine } from './drafts';

describe('recordLine', () => {
  it('keeps the newest line last and ignores an empty one', () => {
    expect(recordLine([], 'ciao')).toEqual(['ciao']);
    expect(recordLine(['ciao'], '   ')).toEqual(['ciao']);
    expect(recordLine(['ciao'], ' di nuovo ')).toEqual(['ciao', 'di nuovo']);
  });

  it('does not record the same line twice in a row', () => {
    // Pressing up twice to re-read a sentence must not queue it twice.
    expect(recordLine(['ciao'], 'ciao')).toEqual(['ciao']);
    // The same line later is a second, real line.
    expect(recordLine(['ciao', 'altro'], 'ciao')).toEqual(['ciao', 'altro', 'ciao']);
  });

  it('drops the oldest past the cap', () => {
    const history = Array.from({ length: HISTORY_LIMIT }, (_, index) => `riga ${index}`);
    const grown = recordLine(history, 'nuova');
    expect(grown).toHaveLength(HISTORY_LIMIT);
    expect(grown[0]).toBe('riga 1');
    expect(grown[grown.length - 1]).toBe('nuova');
  });
});

describe('recall', () => {
  const history = ['uno', 'due', 'tre'];

  it('reaches the newest line from the live draft, then walks back', () => {
    expect(recall(history, -1, 'up', 'bozza')).toEqual({ at: 2, text: 'tre' });
    expect(recall(history, 2, 'up', 'bozza')).toEqual({ at: 1, text: 'due' });
    expect(recall(history, 1, 'up', 'bozza')).toEqual({ at: 0, text: 'uno' });
    // At the oldest it stays: jumping to the newest would lose the reader's place.
    expect(recall(history, 0, 'up', 'bozza')).toEqual({ at: 0, text: 'uno' });
  });

  it('walks forward and gives the live draft back at the end', () => {
    expect(recall(history, 1, 'down', 'bozza')).toEqual({ at: 2, text: 'tre' });
    expect(recall(history, 2, 'down', 'bozza')).toEqual({ at: -1, text: 'bozza' });
    // Nothing recalled yet: down is not a request to change anything.
    expect(recall(history, -1, 'down', 'bozza')).toEqual({ at: -1, text: 'bozza' });
  });

  it('leaves an empty history alone', () => {
    expect(recall([], -1, 'up', 'bozza')).toEqual({ at: -1, text: 'bozza' });
    expect(recall([], 0, 'down', 'bozza')).toEqual({ at: -1, text: 'bozza' });
  });
});
