import { beforeEach, describe, expect, it } from 'vitest';
import { flush, hydrate, pending, reset, storage } from './storage';
import type { PrefsTransport } from './storage';

/** A transport that records what it was asked and answers like the file does. */
function fake(initial: Record<string, string> = {}) {
  const document: Record<string, string> = { ...initial };
  const merges: Record<string, string | null>[] = [];
  const replacements: Record<string, string>[] = [];
  let refuse = false;
  const transport: PrefsTransport = {
    read: async () => ({ ...document }),
    merge: async (patch) => {
      if (refuse) throw new Error('the disk said no');
      merges.push({ ...patch });
      for (const [key, value] of Object.entries(patch)) {
        if (value === null) delete document[key];
        else document[key] = value;
      }
      return { ...document };
    },
    replace: async (entries) => {
      replacements.push({ ...entries });
      for (const key of Object.keys(document)) delete document[key];
      Object.assign(document, entries);
      return { ...document };
    },
  };
  return {
    transport,
    document,
    merges,
    replacements,
    refuse: (on: boolean) => {
      refuse = on;
    },
  };
}

/** A `localStorage` stand-in, with the two extra members the migration walks. */
function legacy(entries: Record<string, string>): Storage {
  const keys = Object.keys(entries);
  return {
    get length() {
      return keys.length;
    },
    key: (index: number) => keys[index] ?? null,
    getItem: (key: string) => entries[key] ?? null,
    setItem: () => {},
    removeItem: () => {},
    clear: () => {},
  } as Storage;
}

beforeEach(() => reset());

describe('the preferences cache', () => {
  it('answers synchronously what the file held, before any flush', async () => {
    const file = fake({ 'tazzina.theme': 'scuro' });
    await hydrate(file.transport, null);
    expect(storage.getItem('tazzina.theme')).toBe('scuro');
    // A key nobody wrote is `null`, which is what `localStorage` answered too.
    expect(storage.getItem('tazzina.nothing')).toBeNull();
  });

  it('writes through the cache first, so the same tick reads it back', async () => {
    const file = fake();
    await hydrate(file.transport, null);
    storage.setItem('tazzina.rail', '220');
    // Before the debounce fires: the component that reads it back must already see it.
    expect(storage.getItem('tazzina.rail')).toBe('220');
    await flush();
    expect(file.document['tazzina.rail']).toBe('220');
  });

  it('sends only the keys that changed, so two windows cannot clobber each other', async () => {
    const file = fake({ 'tazzina.theme': 'scuro', 'tazzina.rail': '220' });
    await hydrate(file.transport, null);
    storage.setItem('tazzina.locale', 'en');
    await flush();
    expect(file.merges).toEqual([{ 'tazzina.locale': 'en' }]);
    expect(file.document).toEqual({
      'tazzina.theme': 'scuro',
      'tazzina.rail': '220',
      'tazzina.locale': 'en',
    });
  });

  it('removes a key with a null, not with the word null', async () => {
    const file = fake({ 'tazzina.draft': 'ciao' });
    await hydrate(file.transport, null);
    storage.removeItem('tazzina.draft');
    expect(storage.getItem('tazzina.draft')).toBeNull();
    await flush();
    expect(file.merges).toEqual([{ 'tazzina.draft': null }]);
    expect(file.document).toEqual({});
  });

  it('keeps a failed write queued instead of losing it', async () => {
    const file = fake();
    await hydrate(file.transport, null);
    file.refuse(true);
    storage.setItem('tazzina.sidebar', '260');
    await flush();
    expect(pending()).toBe(1);
    // The disk comes back: the next flush carries it.
    file.refuse(false);
    await flush();
    expect(pending()).toBe(0);
    expect(file.document['tazzina.sidebar']).toBe('260');
  });

  it('reads back what the file says, not what was read before: a removal takes', async () => {
    // Another window removed a key, so the merge's answer does not have it. The
    // cache used to add the answer's keys and keep everything else, which brought
    // the deleted preference back on the next read.
    const file = fake({ 'tazzina.theme': 'chiaro', 'tazzina.draft.vjt': 'bozza' });
    await hydrate(file.transport, null);
    expect(storage.getItem('tazzina.draft.vjt')).toBe('bozza');
    delete file.document['tazzina.draft.vjt'];
    storage.setItem('tazzina.theme', 'scuro');
    await flush();
    expect(storage.getItem('tazzina.draft.vjt')).toBe(null);
    expect(storage.getItem('tazzina.theme')).toBe('scuro');
    // ...and what this window wrote after the merge left is still here.
    const later = fake({ 'tazzina.theme': 'scuro' });
    await hydrate(later.transport, null);
    storage.setItem('tazzina.width', '260');
    await flush();
    expect(storage.getItem('tazzina.width')).toBe('260');
  });

  it('keeps the cache even when the answer of a merge is missing keys we sent', async () => {
    const file = fake();
    await hydrate(file.transport, null);
    storage.setItem('tazzina.width', '04');
    await flush();
    // `"04"` stays text: a round trip through a number would make it `4`.
    expect(storage.getItem('tazzina.width')).toBe('04');
    expect(file.document['tazzina.width']).toBe('04');
  });
});

describe('moving a localStorage into the file', () => {
  it('uploads the old store once, when the file has never been written', async () => {
    const file = fake();
    await hydrate(
      file.transport,
      legacy({ 'tazzina.theme': 'scuro', 'tazzina.draft.vjt': 'bozza' }),
    );
    expect(file.replacements).toEqual([
      { 'tazzina.theme': 'scuro', 'tazzina.draft.vjt': 'bozza' },
    ]);
    expect(storage.getItem('tazzina.draft.vjt')).toBe('bozza');
  });

  it('never overwrites a file that already has something in it', async () => {
    const file = fake({ 'tazzina.theme': 'chiaro' });
    await hydrate(file.transport, legacy({ 'tazzina.theme': 'scuro' }));
    // The file is the truth: an old webview that still has a store must not undo a theme
    // chosen in the desktop shell.
    expect(file.replacements).toEqual([]);
    expect(storage.getItem('tazzina.theme')).toBe('chiaro');
  });

  it('does nothing at all when there is no old store', async () => {
    const file = fake();
    await hydrate(file.transport, null);
    expect(file.replacements).toEqual([]);
    expect(storage.getItem('anything')).toBeNull();
  });
});
