import { describe, expect, it } from 'vitest';
import { clockOf, conversationsFromBoot, rowToMessage } from './boot';
import type { WireBoot } from './boot';

const boot: WireBoot = {
  networks: [{ slug: 'azzurra', nick: 'vjt', connection_state: 'connected' }],
  channels: {
    azzurra: [
      { name: '#it-opers', joined: true, source: 'joined' },
      { name: '#rust', joined: false, source: 'autojoin' },
    ],
  },
  heads: {
    azzurra: {
      '#it-opers': [
        {
          id: 4711,
          network: 'azzurra',
          channel: '#it-opers',
          server_time: 1795000000,
          kind: 'privmsg',
          sender: 'Sonic',
          body: 'buongiorno',
        },
        {
          id: 4712,
          network: 'azzurra',
          channel: '#it-opers',
          server_time: 1795000060,
          kind: 'join',
          sender: 'Lucy',
          body: null,
        },
        {
          id: 4713,
          network: 'azzurra',
          channel: '#it-opers',
          server_time: 1795000120,
          kind: 'privmsg',
          sender: 'vjt',
          body: 'ciao',
        },
      ],
      Guest87449: [
        {
          id: 9,
          network: 'azzurra',
          channel: 'Guest87449',
          server_time: 1795000200,
          kind: 'privmsg',
          sender: 'Guest87449',
          body: 'ciao!',
        },
      ],
    },
  },
};

describe('conversationsFromBoot', () => {
  it('builds a window per declared channel and one per DM that has history', () => {
    const { windows, nick } = conversationsFromBoot(boot);
    expect(nick).toBe('vjt');
    expect(windows.map((window) => window.id).sort()).toEqual([
      'azzurra/#it-opers',
      'azzurra/#rust',
      'azzurra/$server',
      'azzurra/Guest87449',
    ]);
    const dm = windows.find((window) => window.id === 'azzurra/Guest87449');
    expect(dm?.kind).toBe('dm');
    expect(windows.find((window) => window.id === 'azzurra/#rust')?.kind).toBe('channel');
    // The network keeps one window of its own: rows the server says about itself
    // carry no channel, and this is where they land.
    expect(windows.find((window) => window.id === 'azzurra/$server')?.kind).toBe('server');
  });

  it('maps rows into messages, knowing which ones are your own', () => {
    const { messages } = conversationsFromBoot(boot);
    const thread = messages.filter((message) => message.windowId === 'azzurra/#it-opers');
    expect(thread).toHaveLength(3);
    expect(thread[0].author).toBe('Sonic');
    expect(thread[0].body).toBe('buongiorno');
    expect(thread[0].own).toBe(false);
    expect(thread[2].own).toBe(true);
  });

  it('turns a membership row into a system line instead of an empty bubble', () => {
    const { messages } = conversationsFromBoot(boot);
    const join = messages.find((message) => message.id === '4712');
    expect(join?.kind).toBe('system');
    expect(join?.body).toBe('Lucy è entrato');
  });

  it('never invents unread counts or members it was not given', () => {
    const { windows } = conversationsFromBoot(boot);
    for (const window of windows) {
      expect(window.unread).toBe(0);
      expect(window.members).toEqual([]);
      expect(window.mention).toBe(false);
    }
  });

  it('carries the id of every network, which is how the wire names them', () => {
    // `query_windows_list` keys its map by this number; a window is keyed by the
    // slug. Nothing else in the payload holds both.
    const { networks } = conversationsFromBoot({
      networks: [
        { id: 1, slug: 'azzurra', nick: 'tazzina' },
        { id: 7, slug: 'rizon', nick: 'tazzina' },
      ],
      channels: { azzurra: [{ name: '#prova' }] },
    });
    expect(networks).toEqual([
      { id: 1, slug: 'azzurra' },
      { id: 7, slug: 'rizon' },
    ]);
  });

  it('survives a payload with nothing in it', () => {
    expect(conversationsFromBoot({})).toEqual({
      windows: [],
      messages: [],
      nick: null,
      networks: [],
    });
    expect(conversationsFromBoot({ networks: null, channels: null, heads: null }).windows).toEqual(
      [],
    );
  });

  it('accepts a single network object, as the generated type allows', () => {
    const { nick, windows } = conversationsFromBoot({
      networks: { slug: 'libera', nick: 'kerd' },
      channels: { libera: [{ name: '#rust' }] },
    });
    expect(nick).toBe('kerd');
    // `#rust`, plus the window the network keeps for itself.
    expect(windows).toHaveLength(2);
    expect(windows.filter((window) => window.kind === 'server')).toHaveLength(1);
  });

  it('carries the history `/boot` keeps for `$server` into that window', () => {
    // Nothing else can fill it: a network is not a channel, so there is no
    // unread and no cursor — but the lines upstream already stored under
    // `$server` are the network's own news, and leaving them out is why the
    // window used to say there was nothing to read.
    const { windows, messages } = conversationsFromBoot({
      networks: [{ slug: 'azzurra', nick: 'vjt' }],
      heads: {
        azzurra: {
          $server: [
            { id: 90, network: 'azzurra', channel: '$server', server_time: 1795000300, kind: 'notice', sender: 'NickServ', body: 'identificati' },
            { id: 91, network: 'azzurra', channel: '$server', server_time: 1795000400, kind: 'privmsg', sender: 'vjt', body: '/join #rust' },
          ],
        },
      },
    });
    const server = windows.find((window) => window.kind === 'server');
    expect(server?.name).toBe('$server');
    const thread = messages.filter((message) => message.windowId === server?.id);
    expect(thread).toHaveLength(2);
    expect(thread[0].wire).toBe('notice');
    expect(thread[1].body).toBe('/join #rust');
    expect(server?.lastActivity).toBe(clockOf(1795000400));
    // `$server` is not a conversation, so it never becomes a list row.
    expect(windows.filter((window) => window.name === '$server')).toHaveLength(1);
  });

  it('draws the text a `server_event` carries, and drops the one that carries none', () => {
    // Measured on a live grappa (`history '$server'`): the connect-time MOTD is
    // filed as one `server_event` row per line, sender = the server's host and
    // the line itself in `body`. A row with no body is a bare marker — the host's
    // name and nothing else — and drawing it is a wall of the same line.
    const { messages } = conversationsFromBoot({
      networks: [{ slug: 'azzurra' }],
      heads: {
        azzurra: {
          $server: [
            { id: 90, network: 'azzurra', channel: '$server', server_time: 1795000250, kind: 'server_event', sender: 'ruby.azzurra.chat', body: null },
            { id: 91, network: 'azzurra', channel: '$server', server_time: 1795000300, kind: 'server_event', sender: 'ruby.azzurra.chat', body: 'This is the default MOTD.' },
            { id: 92, network: 'azzurra', channel: '$server', server_time: 1795000310, kind: 'notice', sender: 'NickServ', body: 'identificati' },
          ],
        },
      },
    });
    expect(messages.map((message) => message.body)).toEqual([
      'This is the default MOTD.',
      'identificati',
    ]);
    // A line, not a bubble: nothing here was said by somebody in a channel.
    expect(messages[0].kind).toBe('system');
    expect(messages[0].author).toBe('');
  });

  it('keeps a row whose kind it has never heard of, if it carries text', () => {
    const { messages } = conversationsFromBoot({
      networks: [{ slug: 'n' }],
      channels: { n: [{ name: '#c' }] },
      heads: { n: { '#c': [{ id: 1, network: 'n', channel: '#c', server_time: 1795000000, kind: 'brand_new', sender: 'x', body: 'testo' }] } },
    });
    expect(messages[0].kind).toBe('message');
    expect(messages[0].body).toBe('testo');
  });

  it('spells out the letters of a mode row, not just that modes changed', () => {
    const row = (meta?: Record<string, unknown>) => ({
      id: 900,
      network: 'n',
      channel: '#c',
      server_time: 1795000000,
      kind: 'mode',
      sender: 'vjt',
      body: '',
      meta,
    });
    const { messages } = conversationsFromBoot({
      networks: [{ slug: 'n' }],
      channels: { n: [{ name: '#c' }] },
      heads: { n: { '#c': [row({ modes: '+v', args: ['tazzina'] }), row()] } },
    });
    expect(messages.map((message) => message.body)).toEqual([
      'vjt ha impostato +v tazzina',
      'vjt ha cambiato i mode',
    ]);
  });
});

describe('the order the windows come in', () => {
  it('sorts by when a window was last touched, not by the printed clock', () => {
    // §4.6: `lastAt` is the row's `server_time`, and 23:59 yesterday must not
    // outrank 00:01 today — a sort on the printed `HH:MM` cannot even see the
    // day. The first window of the list is the one the app opens.
    const touched: WireBoot = {
      networks: [{ slug: 'azzurra', nick: 'vjt', connection_state: 'connected' }],
      channels: {
        azzurra: [
          { name: '#stamattina', joined: true, source: 'joined' },
          { name: '#stanotte', joined: true, source: 'joined' },
        ],
      },
      heads: {
        azzurra: {
          '#stamattina': [
            {
              id: 2,
              network: 'azzurra',
              channel: '#stamattina',
              server_time: 1796000460000,
              kind: 'privmsg',
              sender: 'vjt',
              body: 'oggi',
            },
          ],
          '#stanotte': [
            {
              id: 1,
              network: 'azzurra',
              channel: '#stanotte',
              server_time: 1795999140000,
              kind: 'privmsg',
              sender: 'vjt',
              body: 'ieri',
            },
          ],
        },
      },
    };
    const { windows } = conversationsFromBoot(touched);
    expect(
      windows.filter((window) => window.kind !== 'server').map((window) => window.name),
    ).toEqual(['#stamattina', '#stanotte']);
    // The network's own window has no `lastAt` — nobody said anything in it — so it
    // sorts last and never disturbs the order of the conversations.
    expect(windows[windows.length - 1].kind).toBe('server');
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

describe('the wire kind that travels with a row', () => {
  const line = (over: Partial<Parameters<typeof rowToMessage>[0]>) => ({
    id: 1,
    network: 'azzurra',
    channel: '#tazzina',
    server_time: 1795000000,
    ...over,
  });

  it('marks a notice, so the thread can draw it as a line and not a bubble', () => {
    const message = rowToMessage(
      line({ kind: 'notice', sender: 'irc.example', body: 'Looking up your hostname' }),
      'azzurra/#tazzina',
      'tazzina',
    );
    expect(message.kind).toBe('message');
    expect(message.wire).toBe('notice');
  });

  it('says nothing extra about a plain line, which is the common case', () => {
    const message = rowToMessage(
      line({ kind: 'privmsg', sender: 'Sonic', body: 'buongiorno' }),
      'azzurra/#tazzina',
      'tazzina',
    );
    expect(message.wire).toBeUndefined();
  });
});
