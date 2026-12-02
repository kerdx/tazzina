import { describe, expect, it } from 'vitest';
import { mergeBoot } from './resync';
import type { Conversation } from './boot';
import type { GrappaWindow, Message } from './types';

/** A row as the fold hands it over: an id, a window, a clock and the words. */
const at = (
  id: number | Message,
  body = '',
  windowId = 'azzurra/#tazzina',
): Message => {
  if (typeof id !== 'number') return id;
  return {
    id: String(id),
    windowId,
    author: 'vjt',
    time: '13:25',
    body: body === '' ? `riga ${id}` : body,
    kind: 'message',
  };
};

/** A row from the fold, before the test decides which window it belongs to. */
const row_ = (id: number, body = ''): Message => at(id, body);

const window_ = (over: Partial<GrappaWindow> = {}): GrappaWindow => ({
  id: 'azzurra/#tazzina',
  name: '#tazzina',
  network: 'azzurra',
  kind: 'channel',
  unread: 0,
  mention: false,
  muted: false,
  e2e: false,
  lastActivity: '',
  members: [],
  ...over,
});

const boot_ = (over: Partial<Conversation> = {}): Conversation => ({
  windows: [],
  messages: [],
  nick: 'tazzina',
  networks: [{ id: 1, slug: 'azzurra' }],
  ...over,
});

describe('mergeBoot', () => {
  it('fills the hole a dropped socket left, in the order the server counts', () => {
    // On screen: rows 10 and 12. The socket died before 11 arrived.
    const current = {
      windows: [window_()],
      messages: [at(row_(10)), at(row_(12))],
    };
    const fresh = boot_({ messages: [at(row_(10)), at(row_(11)), at(row_(12))] });

    const merged = mergeBoot(current, fresh);

    expect(merged.messages.map((row) => row.id)).toEqual(['10', '11', '12']);
  });

  it('does not duplicate a row the thread already holds', () => {
    const current = { windows: [window_()], messages: [at(row_(7))] };
    const merged = mergeBoot(current, boot_({ messages: [at(row_(7))] }));

    expect(merged).toBe(current);
  });

  it('keeps the unread count, the mute and the members the session already had', () => {
    const current = {
      windows: [
        window_({ unread: 4, mention: true, muted: true, members: [{ nick: 'vjt', mode: '@' }] }),
      ],
      messages: [],
    };
    // `/boot` knows nothing about counters: it returns zeroes, still the truth of
    // the moment the socket opened, not of now.
    const fresh = boot_({ windows: [window_({ unread: 0, mention: false, muted: false })] });

    const merged = mergeBoot(current, fresh);

    expect(merged.windows[0].unread).toBe(4);
    expect(merged.windows[0].mention).toBe(true);
    expect(merged.windows[0].muted).toBe(true);
    expect(merged.windows[0].members).toEqual([{ nick: 'vjt', mode: '@' }]);
  });

  it('draws a window that appeared while the socket was away, with its own thread', () => {
    const current = { windows: [window_()], messages: [at(row_(1))] };
    const fresh = boot_({
      windows: [window_(), window_({ id: 'azzurra/#menu-2', name: '#menu-2' })],
      messages: [
        at(row_(1)),
        { ...at(row_(2, 'ciao')), windowId: 'azzurra/#menu-2', author: 'anna' },
      ],
    });

    const merged = mergeBoot(current, fresh);

    expect(merged.windows.map((window) => window.id)).toEqual(['azzurra/#tazzina', 'azzurra/#menu-2']);
    expect(merged.messages.some((row) => row.windowId === 'azzurra/#menu-2')).toBe(true);
  });

  it('moves a window forward but never back', () => {
    const current = {
      windows: [window_({ lastActivity: '14:02', lastAt: 1795864159000 })],
      messages: [],
    };
    // A stale `/boot` — the one from before the drop — must not age the window.
    const older = mergeBoot(
      current,
      boot_({ windows: [window_({ lastActivity: '13:10', lastAt: 1795864000000 })] }),
    );
    expect(older).toBe(current);

    const newer = mergeBoot(
      current,
      boot_({ windows: [window_({ lastActivity: '14:30', lastAt: 1795864300000 })] }),
    );
    expect(newer.windows[0].lastActivity).toBe('14:30');
    expect(newer.windows[0].lastAt).toBe(1795864300000);
  });

  it('leaves a window `/boot` forgot where it was', () => {
    // Leaving is a thing the thread already said: erasing the window here would
    // drop scrollback the reader may still be reading.
    const current = { windows: [window_()], messages: [] };
    const merged = mergeBoot(current, boot_({ windows: [] }));

    expect(merged.windows.map((window) => window.id)).toEqual(['azzurra/#tazzina']);
  });

  it('takes a detached network’s windows and rows with it', () => {
    // `network_detached` carries no state: the answer is the re-read, and the
    // re-read is what says the binding is gone. A channel `#x` on a network that
    // is still attached is a different case and stays (see below).
    const gone = window_({ id: 'libera/#linux', name: '#linux', network: 'libera' });
    const current = {
      windows: [window_(), gone],
      messages: [at(row_(10)), { ...row_(20), windowId: 'libera/#linux' }],
    };
    const fresh = boot_({ messages: [at(row_(10))] });

    const merged = mergeBoot(current, fresh);

    expect(merged.windows.map((window) => window.id)).toEqual(['azzurra/#tazzina']);
    expect(merged.messages.map((row) => row.id)).toEqual(['10']);
  });

  it('leaves a parted channel’s window alone, because the thread said it', () => {
    // The other direction, and the reason the rule is about networks and not
    // windows: `/part` writes its own row, and the scrollback stays readable.
    const parted = window_({ id: 'azzurra/#prova', name: '#prova' });
    const current = { windows: [window_(), parted], messages: [at(row_(10))] };

    const merged = mergeBoot(current, boot_());

    expect(merged.windows.map((window) => window.id)).toEqual([
      'azzurra/#tazzina',
      'azzurra/#prova',
    ]);
  });

  it('drops nothing when the boot names no network at all', () => {
    // An empty network list is a boot this client cannot read, not «everything
    // detached»: erasing the room on it would be a hole, not a correction.
    const current = { windows: [window_()], messages: [at(row_(10))] };

    const merged = mergeBoot(current, boot_({ networks: [] }));

    expect(merged.windows).toHaveLength(1);
    expect(merged.messages).toHaveLength(1);
  });

  it('keeps a local line where it was written, after the server rows', () => {
    const local: Message = {
      id: 'local-1795864159-abc',
      windowId: 'azzurra/#tazzina',
      author: '',
      time: '13:25',
      body: 'rifiutato: rate_limited',
      kind: 'system',
    };
    const current = { windows: [window_()], messages: [at(row_(10)), local] };
    const fresh = boot_({ messages: [at(row_(10)), at(row_(11))] });

    const merged = mergeBoot(current, fresh);

    expect(merged.messages.map((row) => row.id)).toEqual(['10', '11', local.id]);
  });
});
