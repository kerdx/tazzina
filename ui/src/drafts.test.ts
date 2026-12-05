import { describe, expect, it } from 'vitest';
import {
  HISTORY_KEY,
  HISTORY_LIMIT,
  WINDOW_LIMIT,
  decodeHistories,
  encodeHistories,
  historyOf,
  loadHistories,
  pruneHistories,
  recall,
  recordLine,
  rememberAndPersist,
  rememberWindow,
  setHistoryStore,
  afterSend,
  draftOf,
  forgetDraft,
  keepDraft,
  withCommand,
} from './drafts';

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

describe('the history that survives a reload', () => {
  const store = () => {
    const data = new Map<string, string>();
    return {
      data,
      read: (key: string) => data.get(key) ?? null,
      write: (key: string, value: string) => void data.set(key, value),
    };
  };

  it('round-trips through the encoded key', () => {
    const histories = { 'azzurra/#prova': ['ciao', 'come va'] };
    expect(decodeHistories(encodeHistories(histories))).toEqual(histories);
  });

  it('tolerates a key that is not JSON, is not an object, or holds rubbish', () => {
    expect(decodeHistories(null)).toEqual({});
    expect(decodeHistories('non json')).toEqual({});
    expect(decodeHistories('[1,2]')).toEqual({});
    expect(
      decodeHistories('{"a":["ok",3,""],"b":"non una lista","c":[]}'),
    ).toEqual({ a: ['ok'] });
  });

  it('caps a window at fifty lines, keeping the newest', () => {
    const many = Array.from({ length: 80 }, (_, index) => `riga ${index}`);
    const decoded = decodeHistories(JSON.stringify({ a: many }));
    expect(decoded.a).toHaveLength(HISTORY_LIMIT);
    expect(decoded.a[decoded.a.length - 1]).toBe('riga 79');
  });

  it('moves a window to the end when it is used, so pruning keeps it', () => {
    const before = { a: ['uno'], b: ['due'], c: ['tre'] };
    const after = rememberWindow(before, 'a', 'quattro');
    expect(Object.keys(after)).toEqual(['b', 'c', 'a']);
    expect(after.a).toEqual(['uno', 'quattro']);
  });

  it('drops the oldest windows past the limit', () => {
    const histories: Record<string, string[]> = {};
    for (let index = 0; index < WINDOW_LIMIT + 3; index += 1) {
      histories[`w${index}`] = [`riga ${index}`];
    }
    const pruned = pruneHistories(histories);
    expect(Object.keys(pruned)).toHaveLength(WINDOW_LIMIT);
    expect(Object.keys(pruned)[0]).toBe('w3');
  });

  it('reads and writes through the store it was given', () => {
    const fake = store();
    fake.data.set(HISTORY_KEY, JSON.stringify({ 'azzurra/#prova': ['ciao'] }));
    setHistoryStore(fake);
    loadHistories();
    expect(historyOf('azzurra/#prova')).toEqual(['ciao']);

    rememberAndPersist('azzurra/#prova', 'di nuovo');
    expect(historyOf('azzurra/#prova')).toEqual(['ciao', 'di nuovo']);
    expect(decodeHistories(fake.data.get(HISTORY_KEY) ?? null)).toEqual({
      'azzurra/#prova': ['ciao', 'di nuovo'],
    });
    setHistoryStore(null);
  });

  it('keeps the window the reader used last, not the one it met first', () => {
    // `Map.set` on a key already there keeps its old position, and `persist` prunes by
    // that order: with one window too many, the one just typed in was the first dropped
    // and `↑` had nothing to recall for it.
    const data = new Map<string, string>();
    setHistoryStore({
      read: (key) => data.get(key) ?? null,
      write: (key, value) => void data.set(key, value),
    });
    loadHistories();
    for (let index = 1; index <= WINDOW_LIMIT; index += 1) {
      rememberAndPersist(`w${index}`, 'primo');
    }
    // The first window is used again: it moves to the end of the order.
    rememberAndPersist('w1', 'secondo');
    // …and a thirteenth window is what pushes one row out.
    rememberAndPersist(`w${WINDOW_LIMIT + 1}`, 'nuovo');
    const stored = decodeHistories(data.get(HISTORY_KEY) ?? null);
    expect(Object.keys(stored)).toHaveLength(WINDOW_LIMIT);
    expect(stored['w1']).toEqual(['primo', 'secondo']);
    setHistoryStore(null);
  });

  it('survives a store that refuses to write', () => {
    setHistoryStore({
      read: () => null,
      write: () => {
        throw new Error('quota');
      },
    });
    loadHistories();
    expect(() => rememberAndPersist('x', 'ciao')).not.toThrow();
    expect(historyOf('x')).toEqual(['ciao']);
    setHistoryStore(null);
  });
});

describe('the line being written', () => {
  it('is kept per window, and survives the composer being unmounted', () => {
    // `Chat` keys the pane by window id, so a switch unmounts the composer: the text has
    // to live outside it or a half-written sentence is gone when the reader comes back.
    keepDraft('azzurra/#a', 'mezza frase');
    keepDraft('azzurra/#b', 'altra');
    expect(draftOf('azzurra/#a')).toBe('mezza frase');
    expect(draftOf('azzurra/#b')).toBe('altra');
    // A window nobody typed in has an empty box, not somebody else's words.
    expect(draftOf('azzurra/#c')).toBe('');
  });

  it('forgets a window whose box was emptied, and one that went away', () => {
    keepDraft('azzurra/#a', 'ciao');
    keepDraft('azzurra/#a', '');
    expect(draftOf('azzurra/#a')).toBe('');
    keepDraft('azzurra/#b', 'ciao');
    forgetDraft('azzurra/#b');
    expect(draftOf('azzurra/#b')).toBe('');
  });

  it('keeps the windows most recently used, and drops the oldest', () => {
    // Written is per use: a window that is typed in again moves to the end, so the cap
    // drops the box nobody has looked at for longest — the bug `remember` had.
    setHistoryStore(null);
    for (let index = 0; index < WINDOW_LIMIT; index += 1) {
      keepDraft(`w/${index}`, `bozza ${index}`);
    }
    keepDraft('w/0', 'riscritta');
    keepDraft('w/nuova', 'ultima');
    expect(draftOf('w/0')).toBe('riscritta');
    expect(draftOf('w/nuova')).toBe('ultima');
    // `w/1` was the least recently used: with the cap full it is the one that goes.
    expect(draftOf('w/1')).toBe('');
  });

  it('clears the box only when the line left, and only that line', () => {
    // A door that never answered used to take the reader's only copy with it.
    expect(afterSend('ciao', 'ciao', false)).toBe('ciao');
    expect(afterSend('ciao', 'ciao', true)).toBe('');
    // Typed on while the request was in flight: what is in the box now stays.
    expect(afterSend('ciao', 'ciao, e anche questo', true)).toBe('ciao, e anche questo');
    // A refused line is kept as the reader left it, edits included.
    expect(afterSend('ciao', '', false)).toBe('');
  });
});

describe('the menu handing over a command', () => {
  it('appends to what is being written instead of replacing it', () => {
    // «Argomento» and «Invita» wrote over the draft; the reply path appends for the same
    // reason a menu click must not destroy a half-written line.
    expect(withCommand('', '/topic ')).toBe('/topic ');
    expect(withCommand('ciao', '/topic ')).toBe('ciao /topic ');
    // Whatever trailing whitespace the box held is not doubled.
    expect(withCommand('ciao  ', '/invite ')).toBe('ciao /invite ');
    // A box holding only spaces is an empty one.
    expect(withCommand('   ', '/topic ')).toBe('/topic ');
  });
});
