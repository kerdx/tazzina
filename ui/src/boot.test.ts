import { describe, expect, it } from 'vitest';
import { conversationFrom, rowMessage } from './boot';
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
      { id: 'azzurra/#it-opers', name: '#it-opers', network: 'azzurra', networkId: 3, kind: 'channel', lastAt: 1795000120 },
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
    expect(windows[0].lastAt).toBe(1795000120);
  });

  it('draws the clock of the newest row, in the reader’s locale', () => {
    const [channel] = conversationFrom(assembled).windows;
    expect(channel.lastActivity).toBe(clockOf(1795000120));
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

describe('rowMessage', () => {
  const bold = {
    text: 'bold',
    bold: true,
    italic: false,
    underline: false,
    strikethrough: false,
    monospace: false,
    reverse: false,
  };

  const line = (over: Partial<Parameters<typeof rowMessage>[0]>) => ({
    id: 1,
    network: 'azzurra',
    channel: '#tazzina',
    server_time: 1795000000,
    ...over,
  });

  it('draws the text a `server_event` carries, as a line and not a bubble', () => {
    const message = rowMessage(
      line({ id: 91, kind: 'server_event', sender: 'ruby.azzurra.chat', body: 'This is the default MOTD.' }),
      'azzurra/$server',
      'vjt',
    );
    expect(message?.body).toBe('This is the default MOTD.');
    expect(message?.kind).toBe('system');
    expect(message?.author).toBe('');
  });

  it('keeps a row whose kind it has never heard of, if it carries text', () => {
    const message = rowMessage(
      line({ kind: 'brand_new', sender: 'x', body: 'testo' }),
      'azzurra/#tazzina',
      'vjt',
    );
    expect(message?.kind).toBe('message');
    expect(message?.body).toBe('testo');
    expect(message?.wire).toBe('brand_new');
  });

  it('spells out the letters of a mode row, not just that modes changed', () => {
    const mode = (meta?: Record<string, unknown>) =>
      line({ kind: 'mode', sender: 'vjt', body: '', meta });
    expect(rowMessage(mode({ modes: '+v', args: ['tazzina'] }), 'n/#c', 'vjt')?.body).toBe(
      'vjt ha impostato +v tazzina',
    );
    expect(rowMessage(mode(), 'n/#c', 'vjt')?.body).toBe('vjt ha cambiato i mode');
  });

  it('carries the minimised codes the crate resolved, without parsing them again', () => {
    const message = rowMessage(
      line({
        kind: 'privmsg',
        sender: 'Sonic',
        body: '\u0002bold\u0002',
        plain: 'bold',
        runs: [bold],
      }),
      'azzurra/#tazzina',
      'vjt',
    );
    expect(message?.plain).toBe('bold');
    expect(message?.runs).toEqual([bold]);
  });

  it('marks a notice, so the thread can draw it as a line and not a bubble', () => {
    const message = rowMessage(
      line({ kind: 'notice', sender: 'irc.example', body: 'Looking up your hostname' }),
      'azzurra/#tazzina',
      'tazzina',
    );
    expect(message?.kind).toBe('message');
    expect(message?.wire).toBe('notice');
  });

  it('says nothing extra about a plain line, which is the common case', () => {
    const message = rowMessage(
      line({ kind: 'privmsg', sender: 'Sonic', body: 'buongiorno' }),
      'azzurra/#tazzina',
      'tazzina',
    );
    expect(message?.wire).toBeUndefined();
  });

  it('keeps the server’s own words apart from the sentence about them', () => {
    // A phrased row carries `event` so a language switch can re-read it; the
    // server's own words carry no sentence to re-read.
    const motd = rowMessage(
      line({ kind: 'server_event', sender: 'ruby', body: 'benvenuto' }),
      'azzurra/$server',
      'vjt',
    );
    expect(motd?.event).toBeUndefined();
    const join = rowMessage(line({ kind: 'join', sender: 'Lucy', body: null }), 'n/#c', 'vjt');
    expect(join?.event).toEqual({ kind: 'join', sender: 'Lucy', meta: {} });
  });

  it('drops a bare server_event, which carries the host name and nothing else', () => {
    // Measured on a live grappa (`history '$server'`): one of these per reconnect.
    expect(rowMessage(line({ kind: 'server_event', body: null }), 'n/$server', 'vjt')).toBeNull();
    expect(rowMessage(line({ kind: 'server_event', body: '   ' }), 'n/$server', 'vjt')).toBeNull();
    // And a row with no text whose kind the catalogue cannot phrase is the same silence.
    expect(rowMessage(line({ kind: 'brand_new', body: null }), 'n/#c', 'vjt')).toBeNull();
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
