import { describe, expect, it } from 'vitest';
import { conversationFrom } from './boot';
import { clockOf } from './displayPrefs';
import type { BootAssembly } from './boot';

describe('conversationFrom', () => {
  // What the door answers: `/boot` already walked by `with_boot`, whose own tests are in
  // `crates/tazzina-doors/src/boot_fold.rs`. The rows arrive shaped — an id, a window,
  // an instant, and for a system row its `event` with an empty body — and this file is
  // about the half the walk deliberately leaves to the machine: the clock and the words.
  const assembled: BootAssembly = {
    nick: 'vjt',
    networks: [{ id: 3, slug: 'azzurra' }],
    windows: [
      // `lastAt` is the newest row's `server_time`, carried by `boot_fold::last_at` in
      // the units it arrived in — and `server_time` is **milliseconds** (§3 of STATE).
      // The fixture said seconds, which is a unit the wire never sends: the assertion
      // went through `clockOf`, which accepts both, so nothing here noticed.
      { id: 'azzurra/#it-opers', name: '#it-opers', network: 'azzurra', networkId: 3, kind: 'channel', lastAt: 1795000120_000 },
      { id: 'azzurra/$server', name: '$server', network: 'azzurra', networkId: 3, kind: 'server' },
    ],
    messages: [
      { id: '4711', windowId: 'azzurra/#it-opers', author: 'Sonic', time: '', at: 1795000000_000, body: 'buongiorno', own: false, kind: 'message' },
      { id: '4712', windowId: 'azzurra/#it-opers', author: '', time: '', at: 1795000060_000, body: '', kind: 'system', event: { kind: 'join', sender: 'Lucy', meta: {} } },
      { id: '4713', windowId: 'azzurra/#it-opers', author: 'vjt', time: '', at: 1795000120_000, body: 'ciao', own: true, kind: 'message' },
    ],
  };

  it('keeps the windows the door walked, and their network id', () => {
    const { windows, nick, networks } = conversationFrom(assembled);
    expect(nick).toBe('vjt');
    expect(networks).toEqual([{ id: 3, slug: 'azzurra' }]);
    expect(windows.map((window) => window.id)).toEqual(['azzurra/#it-opers', 'azzurra/$server']);
    expect(windows[0].kind).toBe('channel');
    expect(windows[0].networkId).toBe(3);
    expect(windows[0].lastAt).toBe(1795000120_000);
  });

  it('draws the clock of the newest row, in the reader’s locale', () => {
    const [channel] = conversationFrom(assembled).windows;
    expect(channel.lastActivity).toBe(clockOf(1795000120_000));
    // A window with no row has no clock at all, not 1970.
    expect(conversationFrom(assembled).windows[1].lastActivity).toBe('');
  });

  it('never invents unread counts or members it was not given', () => {
    for (const window of conversationFrom(assembled).windows) {
      expect(window.unread).toBe(0);
      expect(window.mention).toBe(false);
      expect(window.members).toEqual([]);
    }
  });

  it('keeps the rows in the order the door handed them over', () => {
    const thread = conversationFrom(assembled).messages;
    expect(thread).toHaveLength(3);
    expect(thread[0].author).toBe('Sonic');
    expect(thread[0].body).toBe('buongiorno');
    expect(thread[0].own).toBe(false);
    expect(thread[2].own).toBe(true);
  });

  it('writes the clock of every row, so a thread needs no reading pass', () => {
    for (const message of conversationFrom(assembled).messages) {
      expect(message.time).toMatch(/^\d{2}:\d{2}$/);
    }
  });

  it('turns a membership row into a system line instead of an empty bubble', () => {
    const join = conversationFrom(assembled).messages.find((message) => message.id === '4712');
    expect(join?.kind).toBe('system');
    expect(join?.body).toBe('Lucy è entrato');
  });

  it('drops an empty row whose kind it cannot phrase', () => {
    const silent: BootAssembly = {
      ...assembled,
      messages: [
        ...(assembled.messages ?? []),
        { id: '4714', windowId: 'azzurra/#it-opers', author: '', time: '', at: 0, body: '', kind: 'system', event: { kind: 'brand_new', sender: 'x', meta: {} } },
      ],
    };
    expect(conversationFrom(silent).messages.map((message) => message.id)).toEqual([
      '4711',
      '4712',
      '4713',
    ]);
  });

  it('survives an empty answer from the door', () => {
    expect(conversationFrom({})).toEqual({
      windows: [],
      messages: [],
      nick: null,
      networks: [],
    });
  });
});

describe('clockOf', () => {
  it('reads unix seconds and milliseconds', () => {
    const seconds = clockOf(1795000000);
    const millis = clockOf(1795000000 * 1000);
    expect(seconds).toBe(millis);
    expect(seconds).toMatch(/^\d{2}:\d{2}$/);
  });

  it('says nothing rather than 1970 for a missing stamp', () => {
    expect(clockOf(0)).toBe('');
    expect(clockOf(Number.NaN)).toBe('');
  });
});
