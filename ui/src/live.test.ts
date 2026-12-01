import { describe, expect, it } from 'vitest';
import { RANKS, applyLive, membersFrom, prefixOf, withLine } from './live';
import type { LiveLine } from './live';
import type { GrappaWindow } from './types';

function room(over: Partial<GrappaWindow> = {}): GrappaWindow {
  return {
    id: 'azzurra/#tazzina',
    name: '#tazzina',
    network: 'azzurra',
    networkId: 1,
    kind: 'channel',
    topic: 'IRC a bolle',
    unread: 0,
    mention: false,
    muted: false,
    e2e: false,
    presence: null,
    lastActivity: '12:00',
    members: [],
    ...over,
  };
}

function row(line: Record<string, unknown>, over: Partial<GrappaWindow> = {}) {
  const frame: LiveLine = { type: 'frame', event: 'event', payload: { kind: 'message', message: line } };
  return applyLive(frame, [room(over)], 'kerd');
}

describe('the member list', () => {
  it('reads the senior prefix and drops a nick named twice', () => {
    expect(prefixOf(['+', '%'])).toBe('%');
    expect(prefixOf(['~', '@'])).toBe('~');
    expect(prefixOf([])).toBe('');
    expect(prefixOf(undefined)).toBe('');

    const list = membersFrom([
      { nick: 'alice', modes: ['@'] },
      { nick: 'bob', modes: ['+'] },
      { nick: 'alice', modes: ['@', '+'] },
      { nick: '', modes: ['@'] },
    ]);
    expect(list).toEqual([
      { nick: 'alice', mode: '@' },
      { nick: 'bob', mode: '+' },
    ]);
    expect(RANKS[0]).toBe('~');
  });

  it('applies what a mode row says a member holds now, not what was asked', () => {
    // Verbatim shape from the local grappa: `/halfop tazzina` on a nick holding op.
    const applied = row(
      {
        kind: 'mode',
        channel: '#tazzina',
        sender: 'tazzina',
        meta: { args: ['tazzina'], modes: '+h', member_modes: { tazzina: ['@', '%'] } },
      },
      { members: [{ nick: 'tazzina', mode: '@' }] },
    );
    expect(applied.changed).toBe(true);
    expect(applied.windows[0].members).toEqual([{ nick: 'tazzina', mode: '@' }]);
    expect(applied.row).toBeNull();
  });

  it('takes a granted prefix off a deop and adds a nick it did not know', () => {
    const applied = row(
      {
        kind: 'mode',
        channel: '#tazzina',
        meta: { args: ['tazzina', 'carol'], modes: '-o+v', member_modes: { tazzina: [], carol: ['+'] } },
      },
      { members: [{ nick: 'tazzina', mode: '@' }] },
    );
    expect(applied.windows[0].members).toEqual([
      { nick: 'tazzina', mode: '' },
      { nick: 'carol', mode: '+' },
    ]);
  });

  it('adds on join, drops on part and on kick', () => {
    const joined = row({ kind: 'join', channel: '#tazzina', sender: 'dave' }, { members: [] });
    expect(joined.windows[0].members).toEqual([{ nick: 'dave', mode: '' }]);

    const parted = row(
      { kind: 'part', channel: '#tazzina', sender: 'dave' },
      { members: [{ nick: 'dave', mode: '' }, { nick: 'eve', mode: '@' }] },
    );
    expect(parted.windows[0].members).toEqual([{ nick: 'eve', mode: '@' }]);

    const kicked = row(
      { kind: 'kick', channel: '#tazzina', sender: 'eve', meta: { args: ['dave'], modes: '' } },
      { members: [{ nick: 'dave', mode: '+' }, { nick: 'eve', mode: '@' }] },
    );
    expect(kicked.windows[0].members).toEqual([{ nick: 'eve', mode: '@' }]);
  });
});

describe('the traffic', () => {
  it('appends a privmsg as a message row and moves the window clock', () => {
    const applied = row({
      id: 42,
      kind: 'privmsg',
      channel: '#tazzina',
      network: 'azzurra',
      sender: 'vjt',
      body: 'ciao a tutti',
      server_time: 1795868723982,
    });
    expect(applied.row?.body).toBe('ciao a tutti');
    expect(applied.row?.author).toBe('vjt');
    expect(applied.row?.windowId).toBe('azzurra/#tazzina');
    // The clock is local: assert the shape and that it moved off the fixture's,
    // not a literal that only matches one timezone.
    expect(applied.windows[0].lastActivity).toMatch(/^\d{2}:\d{2}$/);
    expect(applied.windows[0].lastActivity).not.toBe('12:00');
  });

  it('ignores a row for another network that happens to share the channel name', () => {
    const frame: LiveLine = {
      type: 'frame',
      payload: {
        kind: 'message',
        message: { kind: 'privmsg', channel: '#tazzina', network: 'libera', sender: 'x', body: 'no' },
      },
    };
    const applied = applyLive(frame, [room()], 'kerd');
    expect(applied.changed).toBe(false);
    expect(applied.row).toBeNull();
  });

  it('ignores state events and relay errors without touching the windows', () => {
    const windows = [room()];
    expect(applyLive({ type: 'error', message: 'upstream gone' }, windows, 'k').changed).toBe(false);
    expect(
      applyLive({ type: 'frame', payload: { kind: 'window_counts' } }, windows, 'k').changed,
    ).toBe(false);
  });
});

describe('a conversation with one person', () => {
  const dm = (over: Partial<GrappaWindow> = {}) =>
    room({ id: 'azzurra/pippo', name: 'pippo', kind: 'dm', topic: undefined, ...over });

  it('files an inbound DM under the peer, not under our own nick', () => {
    // §5h: the row is addressed to us and names the peer in `dm_with`.
    const frame: LiveLine = {
      type: 'frame',
      payload: {
        kind: 'message',
        message: {
          id: 7,
          kind: 'privmsg',
          channel: 'kerd',
          dm_with: 'pippo',
          network: 'azzurra',
          sender: 'pippo',
          body: 'ci sei?',
          server_time: 1795868723982,
        },
      },
    };
    const applied = applyLive(frame, [dm(), room()], 'kerd');
    expect(applied.row?.windowId).toBe('azzurra/pippo');
    expect(applied.windows[1].lastActivity).toBe('12:00');
  });

  it('finds the window however the nick is spelled', () => {
    // IRC names are case-insensitive and the wire carries the peer's
    // spelling: a window opened by typing `/query pluto` is the conversation
    // `Pluto` talks to, and folding one side only would drop every line of it.
    const frame: LiveLine = {
      type: 'frame',
      payload: {
        kind: 'message',
        message: {
          id: 8,
          kind: 'privmsg',
          channel: 'kerd',
          dm_with: 'Pippo',
          network: 'azzurra',
          sender: 'Pippo',
          body: 'ci sei?',
          server_time: 1795868723982,
        },
      },
    };
    const applied = applyLive(frame, [dm({ id: 'azzurra/pippo', name: 'pippo' })], 'kerd');
    expect(applied.row?.windowId).toBe('azzurra/pippo');
    expect(applied.windows).toHaveLength(1);
  });

  it('does not draw a twin for a nick the list spells differently', () => {
    // `query_windows_list` carries the peer's canonical spelling: a window
    // opened by typing the nick is the same conversation, not a second one.
    const frame: LiveLine = {
      type: 'frame',
      payload: {
        kind: 'query_windows_list',
        windows: { '1': [{ network_id: 1, target_nick: 'Pippo', opened_at: 1795868000000 }] },
      },
    };
    const applied = applyLive(frame, [dm()], 'kerd');
    expect(applied.changed).toBe(false);
  });

  it('draws the windows the server lists, and never one twice', () => {
    // Verbatim shape from the local grappa: the map is keyed by the network's
    // numeric id as a string, and the nick is `target_nick`. The id of a query
    // window is the peer's nick (§5l), so the window is named after it.
    const frame: LiveLine = {
      type: 'frame',
      topic: 'grappa:user:kerd',
      payload: {
        kind: 'query_windows_list',
        windows: {
          '1': [
            { network_id: 1, target_nick: 'pippo', opened_at: '2026-11-27T21:14:02Z' },
            { network_id: 1, target_nick: 'pluto', opened_at: '2026-11-27T21:20:11Z' },
          ],
        },
      },
    };
    const once = applyLive(frame, [room()], 'kerd');
    expect(once.changed).toBe(true);
    expect(once.windows.map((window) => window.name)).toEqual(['#tazzina', 'pippo', 'pluto']);
    expect(once.windows[1].kind).toBe('dm');
    // The id travels with the window: a later push about it is a verb keyed
    // by the number the list named.
    expect(once.windows[1].networkId).toBe(1);
    const twice = applyLive(frame, once.windows, 'kerd');
    expect(twice.changed).toBe(false);
  });

  it('names a network through /boot even when it has no window of its own', () => {
    // A network with no channel and no DM yet has no window to read the slug
    // off: the pairs `/boot` gave are the only way to place this conversation.
    const frame: LiveLine = {
      type: 'frame',
      topic: 'grappa:user:kerd',
      payload: {
        kind: 'query_windows_list',
        windows: { '7': [{ network_id: 7, target_nick: 'pippo', opened_at: '2026-11-27T21:14:02Z' }] },
      },
    };
    const applied = applyLive(frame, [room()], 'kerd', [{ id: 7, slug: 'rizon' }]);
    expect(applied.changed).toBe(true);
    expect(applied.windows.at(-1)).toEqual(
      expect.objectContaining({ name: 'pippo', network: 'rizon', networkId: 7, kind: 'dm' }),
    );
  });

  it('takes a key that is a name, not a number, as the name it is', () => {
    // An older server keys the same map by slug. The key comes from the server
    // either way, so it is used as it stands rather than dropped.
    const frame: LiveLine = {
      type: 'frame',
      topic: 'grappa:user:kerd',
      payload: {
        kind: 'query_windows_list',
        windows: { azzurra: [{ target_nick: 'pippo', opened_at: '2026-11-27T21:14:02Z' }] },
      },
    };
    const applied = applyLive(frame, [room()], 'kerd');
    expect(applied.windows.at(-1)).toEqual(
      expect.objectContaining({ name: 'pippo', network: 'azzurra' }),
    );
    // No number to keep: a window with no id still draws, it just cannot send
    // the verbs that are keyed by one.
    expect(applied.windows.at(-1)?.networkId).toBeUndefined();
  });

  it('leaves out a conversation on a network it cannot name', () => {
    // The list names networks by number, and only a window knows the slug: a
    // network with no window at all has no name to reach, so no window is
    // invented for it — an unusable row is worse than a missing one.
    const frame: LiveLine = {
      type: 'frame',
      topic: 'grappa:user:kerd',
      payload: {
        kind: 'query_windows_list',
        windows: { '7': [{ network_id: 7, target_nick: 'pippo', opened_at: '2026-11-27T21:14:02Z' }] },
      },
    };
    const applied = applyLive(frame, [room()], 'kerd');
    expect(applied.changed).toBe(false);
    expect(applied.windows.map((window) => window.name)).toEqual(['#tazzina']);
  });
});

describe('a rename', () => {
  it('renames the member on the spelling the server uses', () => {
    const base = room({ members: [{ nick: 'pippo', mode: '' }] });
    const applied = applyLive(
      {
        type: 'frame',
        event: 'message',
        payload: {
          kind: 'message',
          message: {
            id: 99,
            network: 'azzurra',
            channel: '#tazzina',
            server_time: 1795000000,
            kind: 'nick_change',
            sender: 'pippo',
            body: null,
            meta: { args: ['paperino'] },
          },
        },
      } as unknown as LiveLine,
      [base],
      'tazzina',
    );
    expect(applied.windows[0].members.map((member) => member.nick)).toEqual(['paperino']);
  });
});

describe('window state from the user topic', () => {
  const event = (topic: string, payload: Record<string, unknown>) => ({
    type: 'frame',
    event: 'event',
    topic,
    payload,
  }) as unknown as LiveLine;
  const channel = 'grappa:user:tazzina/network:azzurra/channel:#prova';

  it('draws a channel the client was never told about, on pending then joined', () => {
    const pending = applyLive(
      event(channel, { kind: 'window_pending', network: 'azzurra', channel: '#prova', state: 'pending' }),
      [],
      'tazzina',
    );
    expect(pending.windows.map((window) => window.name)).toEqual(['#prova']);
    expect(pending.windows[0].state).toBe('pending');

    const joined = applyLive(
      event(channel, { kind: 'joined', network: 'azzurra', channel: '#prova', state: 'joined' }),
      pending.windows,
      'tazzina',
    );
    expect(joined.windows[0].state).toBe('joined');
    expect(joined.windows).toHaveLength(1);
  });

  it('keeps the first of two frames that arrive before a render', () => {
    // `applyLive` reads the windows it is handed. A caller that feeds it a copy
    // kept beside React hands it the same windows twice, and the second frame
    // silently undoes the first: a re-join went «in corso» and stayed there,
    // because `joined` was applied on top of a `window_pending` that had not
    // been committed yet. `withLine` is the update that counts — it reads the
    // room, not the copy.
    const room = {
      windows: [
        {
          id: 'azzurra/#prova',
          name: '#prova',
          network: 'azzurra',
          kind: 'channel' as const,
          unread: 0,
          mention: false,
          muted: false,
          e2e: false,
          lastActivity: '',
          members: [],
          state: 'kicked' as const,
        },
      ],
      messages: [],
    };

    const pending = withLine(
      room,
      event(channel, { kind: 'window_pending', network: 'azzurra', channel: '#prova', state: 'pending' }),
      'tazzina',
    );
    expect(pending.windows[0].state).toBe('pending');

    const joined = withLine(
      pending,
      event('grappa:user:tazzina', { kind: 'joined', network: 'azzurra', channel: '#prova', state: 'joined' }),
      'tazzina',
    );
    expect(joined.windows[0].state).toBe('joined');
    expect(joined.windows).toHaveLength(1);
  });

  it('says why a join failed, with the numeric', () => {
    const applied = applyLive(
      event(channel, {
        kind: 'join_failed',
        network: 'azzurra',
        channel: '#prova',
        state: 'failed',
        reason: 'invite only',
        numeric: 473,
      }),
      [],
      'tazzina',
    );
    expect(applied.windows[0].state).toBe('failed');
    expect(applied.row?.body).toContain('invite only');
    expect(applied.row?.body).toContain('473');
  });

  it('re-seeds the member list on members_seeded', () => {
    const start = room({ members: [{ nick: 'vecchio', mode: '' }] });
    const applied = applyLive(
      event(channel, {
        kind: 'members_seeded',
        network: 'azzurra',
        channel: '#tazzina',
        members: [
          { nick: 'tazzina', modes: ['@'] },
          { nick: 'pippo', modes: [] },
        ],
      }),
      [start],
      'tazzina',
    );
    expect(applied.windows[0].members.map((member) => `${member.mode}${member.nick}`)).toEqual([
      '@tazzina',
      'pippo',
    ]);
  });

  it('moves the counters without a reload', () => {
    const applied = applyLive(
      event('grappa:user:tazzina/network:azzurra/channel:#tazzina', {
        kind: 'window_counts',
        channel: '#tazzina',
        messages: 4,
        events: 1,
        mentions: 2,
        severity: 'mention',
      }),
      [room()],
      'tazzina',
    );
    expect(applied.windows[0].unread).toBe(4);
    expect(applied.windows[0].mention).toBe(true);
  });

  it('clears a window and carries the badge when a cursor moves', () => {
    // `read_cursor_set` names no channel at all: only the topic knows which
    // window it is about, which is why the reducer parses it.
    const applied = applyLive(
      event('grappa:user:tazzina/network:azzurra/channel:#tazzina', {
        kind: 'read_cursor_set',
        last_read_message_id: 66,
        badge_count: 7,
      }),
      [room({ unread: 5, mention: true })],
      'tazzina',
    );
    expect(applied.windows[0].unread).toBe(0);
    expect(applied.windows[0].mention).toBe(false);
    expect(applied.badge).toBe(7);
  });

  it('clears the window the folded topic names, without inventing a twin', () => {
    // The topic's channel segment is folded ASCII-lowercase while `/boot`
    // keeps the server's spelling: the match must fold, or the cursor misses
    // the real window and mints a lowercase twin whose badge never clears.
    const applied = applyLive(
      event('grappa:user:tazzina/network:azzurra/channel:#tazzina', {
        kind: 'read_cursor_set',
        last_read_message_id: 66,
        badge_count: 7,
      }),
      [room({ id: 'azzurra/#Tazzina', name: '#Tazzina', unread: 5, mention: true })],
      'tazzina',
    );
    expect(applied.windows).toHaveLength(1);
    expect(applied.windows[0].name).toBe('#Tazzina');
    expect(applied.windows[0].unread).toBe(0);
    expect(applied.windows[0].mention).toBe(false);
    expect(applied.badge).toBe(7);
  });

  it('surfaces a refused verb instead of dropping it', () => {
    const applied = applyLive(
      {
        type: 'reply',
        payload: { status: 'error', response: { error: 'forbidden' } },
      } as unknown as LiveLine,
      [],
      'tazzina',
    );
    expect(applied.error).toBe('forbidden');
    expect(applyLive({ type: 'reply', payload: { status: 'ok', response: {} } } as unknown as LiveLine, [], 'tazzina').error).toBeUndefined();
  });

  it('names the window a refused subscription was for', () => {
    // A `phx_join` the server refused is not a verb's answer: without the topic's
    // window, nothing on screen would say why the channel stays silent, and a
    // refused *user* topic loses the counters and the query list too.
    const channel = applyLive(
      {
        type: 'reply',
        topic: 'grappa:user:tazzina/network:azzurra/channel:#prova',
        payload: { status: 'error', response: { error: 'unauthorized' } },
      } as unknown as LiveLine,
      [],
      'tazzina',
    );
    expect(channel.error).toBe('unauthorized');
    expect(channel.refused).toEqual({ network: 'azzurra', window: '#prova' });

    const user = applyLive(
      {
        type: 'reply',
        topic: 'grappa:user:tazzina',
        payload: { status: 'error', response: { error: 'unauthorized' } },
      } as unknown as LiveLine,
      [],
      'tazzina',
    );
    // The user topic names no window: the caller says it where it will be read.
    expect(user.refused).toEqual({});
  });

  it('asks the caller to leave when the bearer is severed', () => {
    const applied = applyLive(
      event('grappa:user:tazzina', { kind: 'web_session_severed', code: 'rate_limit_flood' }),
      [],
      'tazzina',
    );
    expect(applied.severed).toBe(true);
  });
});

describe('leaving a channel', () => {
  it('takes the window away on your own part row, whoever typed it', () => {
    // There is no user-topic event for a PART: grappa drops the channel from
    // `/boot.channels`, and the row is the only signal on the wire. The window
    // goes with it — the transcript is in the archive (`GET …/archive`), and a
    // row in the list you cannot write to is read as a window still joined.
    const applied = applyLive(
      {
        type: 'frame',
        event: 'message',
        payload: {
          kind: 'message',
          message: {
            id: 70,
            network: 'azzurra',
            channel: '#tazzina',
            server_time: 1795000000,
            kind: 'part',
            sender: 'tazzina',
            body: null,
            meta: {},
          },
        },
      } as unknown as LiveLine,
      [room({ members: [{ nick: 'tazzina', mode: '@' }] }), room({ id: 'azzurra/#altro', name: '#altro' })],
      'tazzina',
    );
    expect(applied.windows.map((window) => window.name)).toEqual(['#altro']);
    // The row has no thread to be read in, and no window to be filed under.
    expect(applied.row).toBeNull();
  });

  it('leaves the window alone when somebody else parts', () => {
    const applied = applyLive(
      {
        type: 'frame',
        event: 'message',
        payload: {
          kind: 'message',
          message: {
            id: 71,
            network: 'azzurra',
            channel: '#tazzina',
            server_time: 1795000000,
            kind: 'part',
            sender: 'Lucy',
            body: null,
            meta: {},
          },
        },
      } as unknown as LiveLine,
      [room({ members: [{ nick: 'tazzina', mode: '@' }, { nick: 'Lucy', mode: '' }] })],
      'tazzina',
    );
    expect(applied.windows).toHaveLength(1);
    expect(applied.windows[0].members.map((member) => member.nick)).toEqual(['tazzina']);
  });

  it('does not bring the window back from a late counter or member seed', () => {
    // Measured on a real session: after the PART the channel came back as a row
    // with nothing in it but the name and 0 users. The window was gone, and a
    // `window_counts` belonging to the channel you just left materialised it
    // again out of `blankWindow` — a fact about a window nobody holds.
    const channel = 'grappa:user:tazzina/network:azzurra/channel:#prova';
    const frame = (kind: string) =>
      ({
        type: 'frame',
        event: 'event',
        topic: channel,
        payload: { kind, network: 'azzurra', channel: '#prova', messages: 0 },
      }) as unknown as LiveLine;
    for (const kind of ['window_counts', 'members_seeded', 'topic_changed', 'read_cursor_set']) {
      const applied = applyLive(frame(kind), [], 'tazzina');
      expect(applied.windows).toEqual([]);
    }
    // …while a frame that says the channel exists still creates it, which is how
    // a join is drawn.
    const born = applyLive(
      frame('window_pending'),
      [],
      'tazzina',
    );
    expect(born.windows.map((window) => window.name)).toEqual(['#prova']);
  });
});

describe('the lookup bundles', () => {
  const channel = 'grappa:user:tazzina/network:azzurra/channel:#prova';
  const frame = (topic: string, payload: Record<string, unknown>) => ({
    type: 'frame',
    event: 'event',
    topic,
    payload,
  }) as unknown as LiveLine;

  it('carries a whowas answer that names the nick it is about', () => {
    const applied = applyLive(
      frame('grappa:user:tazzina', {
        kind: 'whowas_bundle',
        network: 'azzurra',
        target: 'pippo',
        user: 'pippo',
        host: 'host.example',
        realname: 'Pippo',
        server: 'azzurra',
        logoff_time: 'Thu Nov 27 21:14:02 2026',
        not_found: false,
      }),
      [],
      'tazzina',
    );
    expect(applied.whowas?.target).toBe('pippo');
    expect(applied.whowas?.bundle.not_found).toBe(false);
    // A person is not a window: nothing in the list changed.
    expect(applied.changed).toBe(false);
  });

  it('carries a who roster, and a lusers tally, without touching a window', () => {
    const who = applyLive(
      frame('grappa:user:tazzina', {
        kind: 'who_reply',
        network: 'azzurra',
        target: '#prova',
        users: [
          {
            nick: 'pippo',
            user: 'pippo',
            host: 'host.example',
            server: 'azzurra',
            modes: 'H@',
            hops: 0,
            realname: 'Pippo',
            channel: '#prova',
          },
          // A row that is not an object is not a member.
          null,
        ],
      }),
      [],
      'tazzina',
    );
    expect(who.who?.target).toBe('#prova');
    expect(who.who?.users).toHaveLength(1);
    expect(who.changed).toBe(false);

    const lusers = applyLive(
      frame('grappa:user:tazzina', {
        kind: 'lusers_bundle',
        network: 'azzurra',
        total_users: 12,
        invisible: 3,
        servers: 2,
        operators: 1,
        unknown_connections: null,
        channels_formed: 4,
        local_clients: 9,
        local_servers: 1,
        current_local: 10,
        max_local: 42,
        current_global: 11,
        max_global: 99,
      }),
      [],
      'tazzina',
    );
    // Only the numbers are counts: `kind` and `network` are not, and neither is
    // a nil field the ircd chose not to send.
    expect(lusers.lusers?.network).toBe('azzurra');
    expect(lusers.lusers?.counts.total_users).toBe(12);
    expect(lusers.lusers?.counts.max_global).toBe(99);
    expect(lusers.lusers?.counts.unknown_connections).toBeUndefined();
    expect(lusers.lusers?.counts.kind).toBeUndefined();
    expect(lusers.changed).toBe(false);
  });

  it('carries a ban list with its letter, and defaults the letter to b', () => {
    const withLetter = applyLive(
      frame(channel, {
        kind: 'banlist_bundle',
        network: 'azzurra',
        channel: '#prova',
        mode: 'e',
        entries: [{ mask: '*!*@evil.example', setter: 'tazzina', set_ts: '1795864159' }],
      }),
      [],
      'tazzina',
    );
    expect(withLetter.banlist?.mode).toBe('e');
    expect(withLetter.banlist?.entries).toHaveLength(1);

    // Additive-only wire: a server that predates the field sends bans and no
    // letter, and that is still a ban list.
    const old = applyLive(
      frame(channel, {
        kind: 'banlist_bundle',
        network: 'azzurra',
        channel: '#prova',
        entries: [],
      }),
      [],
      'tazzina',
    );
    expect(old.banlist?.mode).toBe('b');
    expect(old.banlist?.entries).toEqual([]);
  });
});


describe('the settings pushed from another device', () => {
  // `CLIENT_PROTOCOL.md` §4d/§4d-bis: the key is ALWAYS PRESENT and `null` is a
  // meaning. The fold hands the pane a value, not a diff, and never turns an
  // absent key into a null.
  const user = 'grappa:user:tazzina';
  const frame = (payload: Record<string, unknown>) =>
    ({ type: 'frame', event: 'event', topic: user, payload }) as unknown as LiveLine;

  it('carries a cleared auto-away text as null', () => {
    const applied = applyLive(
      frame({ kind: 'auto_away_reason_changed', auto_away_reason: null }),
      [],
      'tazzina',
    );
    expect(applied.settingsPush).toEqual({ kind: 'auto_away_reason', reason: null });
    expect(applied.changed).toBe(false);
  });

  it('keeps the three debounce states apart', () => {
    const off = applyLive(
      frame({ kind: 'auto_away_debounce_changed', auto_away_debounce_seconds: 0 }),
      [],
      'tazzina',
    );
    expect(off.settingsPush).toEqual({ kind: 'auto_away_debounce', seconds: 0 });
    const none = applyLive(
      frame({ kind: 'auto_away_debounce_changed', auto_away_debounce_seconds: null }),
      [],
      'tazzina',
    );
    expect(none.settingsPush).toEqual({ kind: 'auto_away_debounce', seconds: null });
  });

  it('carries the away nick suffix, including the one that means «off»', () => {
    const applied = applyLive(
      frame({ kind: 'away_nick_suffix_changed', away_nick_suffix: null }),
      [],
      'tazzina',
    );
    expect(applied.settingsPush).toEqual({ kind: 'away_nick_suffix', suffix: null });
  });

  it('drops a frame with the key missing, rather than reading it as a clear', () => {
    const applied = applyLive(frame({ kind: 'quit_part_reason_changed' }), [], 'tazzina');
    expect(applied.settingsPush).toBeUndefined();
  });
});

describe('when a channel was made', () => {
  // `channel_created` is the 329 for a window: on the channel topic, named by slug,
  // carrying an ISO 8601 UTC string. The fold keeps it verbatim — the day is read
  // off the string, not off an instant.
  const channel = 'grappa:user:tazzina/network:azzurra/channel:#prova';
  const frame = (topic: string, payload: Record<string, unknown>) =>
    ({ type: 'frame', event: 'event', topic, payload }) as unknown as LiveLine;
  const room = (created?: string) => ({
    id: 'azzurra/#prova',
    name: '#prova',
    network: 'azzurra',
    networkId: 1,
    kind: 'channel' as const,
    topic: '',
    members: [],
    unread: 0,
    mention: false,
    muted: false,
    e2e: false,
    presence: null,
    lastActivity: '12:00',
    ...(created === undefined ? {} : { channelCreatedAt: created }),
  });

  it('lands the 329 on the window it names', () => {
    const applied = applyLive(
      frame(channel, {
        kind: 'channel_created',
        network: 'azzurra',
        channel: '#prova',
        created_at: '2024-03-01T23:30:00Z',
      }),
      [room()],
      'tazzina',
    );
    expect(applied.windows[0].channelCreatedAt).toBe('2024-03-01T23:30:00Z');
    expect(applied.row).toBeNull();
  });

  it('folds by folded name, so a case change in the frame is not a second window', () => {
    const applied = applyLive(
      frame(channel, {
        kind: 'channel_created',
        network: 'azzurra',
        channel: '#PROVA',
        created_at: '2024-03-01T00:00:00Z',
      }),
      [room()],
      'tazzina',
    );
    expect(applied.windows).toHaveLength(1);
    expect(applied.windows[0].channelCreatedAt).toBe('2024-03-01T00:00:00Z');
  });

  it('drops a frame with no date or no channel, rather than recording a blank', () => {
    for (const payload of [
      { kind: 'channel_created', network: 'azzurra', channel: '#prova' },
      { kind: 'channel_created', network: 'azzurra', created_at: '2024-03-01T00:00:00Z' },
    ]) {
      const applied = applyLive(frame(channel, payload), [room()], 'tazzina');
      expect(applied.windows[0].channelCreatedAt).toBeUndefined();
    }
  });

  it('says nothing about a window it does not hold', () => {
    const applied = applyLive(
      frame(channel, {
        kind: 'channel_created',
        network: 'azzurra',
        channel: '#assente',
        created_at: '2024-03-01T00:00:00Z',
      }),
      [room()],
      'tazzina',
    );
    expect(applied.windows[0].channelCreatedAt).toBeUndefined();
  });
});

describe('the consent table, pushed', () => {
  // `CLIENT_PROTOCOL.md` §4i: two frames, on the user topic, to every device of
  // the account. They are a **notification**, not state — the table is a REST read
  // that is never replayed — so what the fold has to get right is that it carries
  // the row that moved without inventing the table around it.
  const user = 'grappa:user:tazzina';
  const frame = (topic: string, payload: Record<string, unknown>) =>
    ({ type: 'frame', event: 'event', topic, payload }) as unknown as LiveLine;
  it('carries the row an e2e_request named, and the network it is on', () => {
    const applied = applyLive(
      frame(user, {
        kind: 'e2e_request',
        network: 'azzurra',
        request: { id: 12, peer: 'alice', state: 'incoming', payload: '{"v":2}' },
      }),
      [],
      'tazzina',
    );
    expect(applied.e2eRequest).toEqual({ network: 'azzurra', id: 12, gone: false });
    // A notification is not a row: nothing is appended to the conversation.
    expect(applied.row).toBeNull();
    expect(applied.changed).toBe(false);
  });

  it('carries the id of one that went', () => {
    const applied = applyLive(
      frame(user, { kind: 'e2e_request_gone', network: 'azzurra', id: 12 }),
      [],
      'tazzina',
    );
    expect(applied.e2eRequest).toEqual({ network: 'azzurra', id: 12, gone: true });
  });

  it('drops a frame with no id, rather than guessing one', () => {
    const applied = applyLive(
      frame(user, { kind: 'e2e_request', network: 'azzurra' }),
      [],
      'tazzina',
    );
    expect(applied.e2eRequest).toBeUndefined();
  });
});

describe('who the server says this account is', () => {
  // `session_identity_changed` = `{kind, network_id, account, identified}` (§4),
  // measured on the local grappa at the user-topic join: `{"account":null,
  // "identified":false,...}`. `identified` is the gate the server itself reads, so
  // it — not the presence of a `+r` — is what a client draws.
  const user = 'grappa:user:tazzina';
  const frame = (payload: Record<string, unknown>) =>
    ({ type: 'frame', event: 'event', topic: user, payload }) as unknown as LiveLine;

  it('carries the verdict and the account, by numeric network id', () => {
    const applied = applyLive(
      frame({ kind: 'session_identity_changed', network_id: 1, account: 'tazzina', identified: true }),
      [],
      'tazzina',
    );
    expect(applied.identity).toEqual({ networkId: 1, account: 'tazzina', identified: true });
    expect(applied.changed).toBe(false);
  });

  it('keeps «not identified» and «no account name» apart', () => {
    const anonymous = applyLive(
      frame({ kind: 'session_identity_changed', network_id: 1, account: null, identified: true }),
      [],
      'tazzina',
    );
    expect(anonymous.identity).toEqual({ networkId: 1, account: null, identified: true });
    // A word where the boolean belongs is not a verdict: guessing `true` would be
    // the worst of the two mistakes.
    const wordy = applyLive(
      frame({ kind: 'session_identity_changed', network_id: 1, account: 'x', identified: 'yes' }),
      [],
      'tazzina',
    );
    expect(wordy.identity?.identified).toBe(false);
  });

  it('drops a frame with no network id, rather than filing it under one', () => {
    expect(
      applyLive(
        frame({ kind: 'session_identity_changed', account: 'tazzina', identified: true }),
        [],
        'tazzina',
      ).identity,
    ).toBeUndefined();
  });
});

describe('a tracking list that is full', () => {
  // `presence_error` = `{kind, network_id, reason: "list_full", detail}` (§5e).
  // `reason` is a closed set with one member, and the frame is a state about a
  // network, not a row: the REST add already answered where the click was, so
  // this is the word for a list filled somewhere else.
  const user = 'grappa:user:tazzina';
  const frame = (payload: Record<string, unknown>) =>
    ({ type: 'frame', event: 'event', topic: user, payload }) as unknown as LiveLine;

  it('carries the network id and the server’s own detail', () => {
    const applied = applyLive(
      frame({ kind: 'presence_error', network_id: 1, reason: 'list_full', detail: 'monitor list full' }),
      [],
      'tazzina',
    );
    expect(applied.presenceError).toEqual({ networkId: 1, detail: 'monitor list full' });
    expect(applied.row).toBeNull();
    expect(applied.changed).toBe(false);
  });

  it('drops a reason this build does not know, and a frame with no detail', () => {
    for (const payload of [
      { kind: 'presence_error', network_id: 1, reason: 'other', detail: 'x' },
      { kind: 'presence_error', network_id: 1, reason: 'list_full' },
      { kind: 'presence_error', reason: 'list_full', detail: 'x' },
    ]) {
      expect(applyLive(frame(payload), [], 'tazzina').presenceError).toBeUndefined();
    }
  });
});

describe('what the server says about itself', () => {
  // Two frames on the user topic, both facts about the server and neither about a
  // window: `bundle_hash` at the join (measured on the local grappa: `{hash:
  // "mt4l20Fs", version: "1.7.0"}`) and `server_settings_changed` whenever the
  // operator's block moves.
  const user = 'grappa:user:tazzina';
  const frame = (payload: Record<string, unknown>) =>
    ({ type: 'frame', event: 'event', topic: user, payload }) as unknown as LiveLine;

  it('carries the bundle the server serves', () => {
    const applied = applyLive(
      frame({ kind: 'bundle_hash', hash: 'mt4l20Fs', version: '1.7.0' }),
      [],
      'tazzina',
    );
    expect(applied.bundle).toEqual({ hash: 'mt4l20Fs', version: '1.7.0' });
    expect(applied.changed).toBe(false);
  });

  it('folds the operator block into the numbers the pane draws', () => {
    const applied = applyLive(
      frame({
        kind: 'server_settings_changed',
        auto_away: { default_debounce_seconds: 600 },
        http_host_aliases: ['localhost:4000'],
        upload: { image_per_file_cap_bytes: 10485760 },
      }),
      [],
      'tazzina',
    );
    expect(applied.serverFacts?.autoAwayDefault).toBe(600);
    expect(applied.serverFacts?.hosts).toEqual(['localhost:4000']);
    expect(applied.serverFacts?.upload?.image).toBe(10485760);
    // A cap nobody sent is absent, not zero.
    expect(applied.serverFacts?.upload?.video).toBeNull();
  });

  it('drops a bundle frame that names no bundle', () => {
    expect(applyLive(frame({ kind: 'bundle_hash' }), [], 'tazzina').bundle).toBeUndefined();
  });
});

describe('a nick nobody holds', () => {
  // `CLIENT_PROTOCOL.md` §4j, v54 — measured on the local grappa (protocol 68):
  // `{kind: "no_such_nick", network: <slug>, nick}` on the **user** topic, right
  // after the REST door took the message and stored the row.
  const user = 'grappa:user:tazzina';
  const frame = (payload: Record<string, unknown>) =>
    ({ type: 'frame', event: 'event', topic: user, payload }) as unknown as LiveLine;

  it('carries the nick and the network, and touches no window', () => {
    const applied = applyLive(
      frame({ kind: 'no_such_nick', network: 'azzurra', nick: 'nessuno-cosi' }),
      [],
      'tazzina',
    );
    expect(applied.noSuchNick).toEqual({ network: 'azzurra', nick: 'nessuno-cosi' });
    expect(applied.row).toBeNull();
    expect(applied.changed).toBe(false);
  });

  it('drops a frame that names no nick, rather than guessing one', () => {
    for (const payload of [
      { kind: 'no_such_nick', network: 'azzurra' },
      { kind: 'no_such_nick', network: 'azzurra', nick: '' },
      { kind: 'no_such_nick', network: 'azzurra', nick: 12 },
    ]) {
      expect(applyLive(frame(payload), [], 'tazzina').noSuchNick).toBeUndefined();
    }
  });
});

describe('a LIST scan, reported on the user topic', () => {
  // `CLIENT_PROTOCOL.md` §9: `directory_progress`/`directory_complete`/
  // `directory_failed`, all named by slug, none carrying a row. The snapshot is
  // `GET …/directory`, so what the fold owes the pane is the state of the scan
  // and nothing about the windows.
  const user = 'grappa:user:tazzina';
  const frame = (payload: Record<string, unknown>) =>
    ({ type: 'frame', event: 'event', topic: user, payload }) as unknown as LiveLine;

  it('carries the tally, the total and the reason, with the network', () => {
    expect(
      applyLive(frame({ kind: 'directory_progress', network: 'azzurra', count: 7 }), [], 'tazzina')
        .directory,
    ).toEqual({ network: 'azzurra', scan: { status: 'running', count: 7 } });
    expect(
      applyLive(frame({ kind: 'directory_complete', network: 'azzurra', total: 7 }), [], 'tazzina')
        .directory,
    ).toEqual({ network: 'azzurra', scan: { status: 'done', total: 7 } });
    expect(
      applyLive(
        frame({ kind: 'directory_failed', network: 'azzurra', reason: 'timeout' }),
        [],
        'tazzina',
      ).directory,
    ).toEqual({ network: 'azzurra', scan: { status: 'failed', reason: 'timeout' } });
  });

  it('never touches a window: a scan is a job, not a channel', () => {
    const window = room({ id: 'azzurra/#tazzina', name: '#tazzina', network: 'azzurra' });
    const applied = applyLive(
      frame({ kind: 'directory_complete', network: 'azzurra', total: 3 }),
      [window],
      'tazzina',
    );
    expect(applied.row).toBeNull();
    expect(applied.changed).toBe(false);
    expect(applied.windows).toEqual([window]);
  });

  it('drops a frame with no tally in it', () => {
    expect(
      applyLive(frame({ kind: 'directory_progress', network: 'azzurra' }), [], 'tazzina').directory,
    ).toBeUndefined();
  });
});

describe('the invite ack', () => {
  // `CLIENT_PROTOCOL.md` §9 lists `invite_ack` on the **user** topic: the 341
  // behind an `INVITE` this client sent, named by slug. It is a notification and
  // not a row of its own — the caller decides where the confirmation is drawn,
  // because the channel it names may be a window this client does not hold.
  const user = 'grappa:user:tazzina';
  const frame = (payload: Record<string, unknown>) =>
    ({ type: 'frame', event: 'event', topic: user, payload }) as unknown as LiveLine;

  it('carries the channel and the peer, as sent, and appends no row', () => {
    const applied = applyLive(
      frame({ kind: 'invite_ack', network: 'azzurra', channel: '#prova', peer: 'alice' }),
      [],
      'tazzina',
    );
    expect(applied.inviteAck).toEqual({ network: 'azzurra', channel: '#prova', peer: 'alice' });
    expect(applied.row).toBeNull();
    expect(applied.changed).toBe(false);
  });

  it('drops a frame with no channel, or no peer, rather than guessing one', () => {
    for (const payload of [
      { kind: 'invite_ack', network: 'azzurra', channel: '#prova' },
      { kind: 'invite_ack', network: 'azzurra', peer: 'alice' },
      { kind: 'invite_ack', network: 'azzurra', channel: '', peer: 'alice' },
    ]) {
      expect(applyLive(frame(payload), [], 'tazzina').inviteAck).toBeUndefined();
    }
  });

  it('falls back to the network the topic named when the frame carries no slug', () => {
    // The channel topic is `grappa:user:u/network:x/channel:#y`; the user topic has
    // no slug in it at all, so a frame without one is answered with the empty
    // string rather than with somebody else's network.
    const applied = applyLive(
      frame({ kind: 'invite_ack', channel: '#prova', peer: 'alice' }),
      [],
      'tazzina',
    );
    expect(applied.inviteAck).toEqual({ network: '', channel: '#prova', peer: 'alice' });
  });
});

describe('query_windows_list on a room with several networks', () => {
  // The case as it was reported: an account on three networks, one query open on
  // the third with no message in it yet — so `/boot.heads` has no row and the
  // pushed list is the only thing that can draw the window.
  const boot = [
    room({ id: 'libera/#linux-it', name: '#linux-it', network: 'libera', networkId: 2, topic: undefined }),
    room({ id: 'slackware/#lug', name: '#lug', network: 'slackware', networkId: 3, topic: undefined }),
  ];
  const networks = [
    { id: 1, slug: 'azzurra' },
    { id: 2, slug: 'libera' },
    { id: 3, slug: 'slackware' },
  ];
  const listed: LiveLine = {
    type: 'frame',
    event: 'event',
    payload: {
      kind: 'query_windows_list',
      windows: { '3': [{ network_id: 3, target_nick: 'pippo', opened_at: '2026-11-29T12:00:00Z' }] },
    },
  };

  it('draws the DM from the id the list is keyed by', () => {
    const applied = applyLive(listed, boot, 'kerd', networks);
    const dm = applied.windows.find((window) => window.kind === 'dm');
    expect(dm?.id).toBe('slackware/pippo');
    expect(dm?.network).toBe('slackware');
  });

  it('draws a DM on a network that /boot never drew, where only the pair list knows the slug', () => {
    // Nothing in the room names network 3 yet: no channel, no window. The numeric
    // id in the push is then the only clue, and the room has to carry the pairs
    // `/boot` handed out (`Conversation.networks`) or the conversation is dropped.
    const lonely = [room({ id: 'azzurra/#a', name: '#a', network: 'azzurra', networkId: 1 })];
    const applied = applyLive(listed, lonely, 'kerd', networks);
    expect(applied.windows.some((window) => window.id === 'slackware/pippo')).toBe(true);
    // …and the commit path has to see the same pairs, because it is the one whose
    // result the reader looks at.
    const committed = withLine({ windows: lonely, messages: [] }, listed, 'kerd', networks);
    expect(committed.windows.some((window) => window.id === 'slackware/pippo')).toBe(true);
  });

  it('draws it on the commit path too, which is the one that reaches the screen', () => {
    // `withLine` re-runs the reducer against the room React is about to commit:
    // whatever the listener saw, this is what the reader ends up with.
    const committed = withLine({ windows: boot, messages: [] }, listed, 'kerd', networks);
    expect(committed.windows.some((window) => window.id === 'slackware/pippo')).toBe(true);
  });

  it('closes a conversation the list no longer carries, and keeps its scrollback', () => {
    // The list is the whole set, so a window it does not name was closed — and
    // the reader who closed it was another device, which is the case this side
    // cannot see any other way. Closed, not dropped: same row `/close` leaves.
    const open = room({
      id: 'slackware/pluto',
      name: 'pluto',
      network: 'slackware',
      networkId: 3,
      kind: 'dm',
      lastActivity: '12:00',
    });
    const applied = applyLive(listed, [...boot, open], 'kerd', networks);
    const dm = applied.windows.find((window) => window.id === 'slackware/pluto');
    expect(dm?.state).toBe('closed');
    // The row the reader came from is still listed, untouched.
    expect(applied.windows.find((window) => window.id === 'slackware/pippo')?.state).toBeUndefined();
  });

  it('reopens a conversation the list does carry', () => {
    // `/query pippo` typed here marks the window `closed` when the reader takes
    // it away; the server's list is what says it is open again — here, or on the
    // phone that opened it.
    const closed = room({
      id: 'slackware/pippo',
      name: 'pippo',
      network: 'slackware',
      networkId: 3,
      kind: 'dm',
      lastActivity: '12:00',
      state: 'closed',
    });
    const applied = applyLive(listed, [...boot, closed], 'kerd', networks);
    expect(applied.windows.find((window) => window.id === 'slackware/pippo')?.state).toBeUndefined();
  });

  it('leaves a conversation minted a moment ago alone, because it has no row yet', () => {
    // `/query pluto` was typed in this window and the `open_query_window` verb is
    // on its way: the window exists, the server has not answered, and the push
    // that follows the verb is what will carry it. Closing it here would undo the
    // reader's own click.
    const fresh = room({
      id: 'slackware/pluto',
      name: 'pluto',
      network: 'slackware',
      networkId: 3,
      kind: 'dm',
      lastActivity: '',
    });
    const applied = applyLive(listed, [...boot, fresh], 'kerd', networks);
    expect(applied.windows.find((window) => window.id === 'slackware/pluto')?.state).toBeUndefined();
  });

  it('says nothing changed when the list agrees with every window', () => {
    const held = room({
      id: 'slackware/pippo',
      name: 'pippo',
      network: 'slackware',
      networkId: 3,
      kind: 'dm',
      lastActivity: '12:00',
    });
    const applied = applyLive(listed, [...boot, held], 'kerd', networks);
    expect(applied.windows).toEqual([...boot, held]);
    expect(applied.changed).toBe(false);
  });
});

describe('the mentions digest', () => {
  const server = room({ id: 'azzurra/$server', name: '$server', kind: 'dm' });

  const bundle = (over: Record<string, unknown> = {}) => ({
    type: 'frame' as const,
    event: 'event',
    payload: {
      kind: 'mentions_bundle',
      network: 'azzurra',
      away_started_at: '2026-11-30T09:00:00Z',
      away_ended_at: '2026-11-30T10:30:00Z',
      away_reason: 'pranzo',
      messages: [
        { id: 7, server_time: 1796037000000, channel: '#tazzina', dm_with: null, sender: 'ax', body: 'ehi kerd', kind: 'privmsg' },
        { id: 8, server_time: 1796037060000, channel: null, dm_with: 'pippo', sender: 'pippo', body: null, kind: 'privmsg' },
      ],
      truncated: false,
      ...over,
    },
  });

  it('lands in $server as a heading plus one row per mention', () => {
    const applied = applyLive(bundle(), [server, room()], 'kerd', [
      { id: 1, slug: 'azzurra' },
    ]);
    expect(applied.rows).toHaveLength(3);
    expect(applied.rows?.every((line) => line.windowId === 'azzurra/$server')).toBe(true);
    expect(applied.rows?.[1].body).toContain('#tazzina');
    expect(applied.rows?.[1].body).toContain('ehi kerd');
    // No text is said as «(no text)», never as an empty line that looks broken.
    expect(applied.rows?.[2].body).toContain('pippo');
    expect(applied.row).toBeNull();
  });

  it('says when the server hit its cap instead of pretending the list is whole', () => {
    const applied = applyLive(bundle({ truncated: true }), [server], 'kerd');
    expect(applied.rows).toHaveLength(4);
    expect(applied.rows?.[3].body).toContain('limite');
  });

  it('reaches the room through withLine, which is the path that commits', () => {
    const committed = withLine({ windows: [server], messages: [] }, bundle(), 'kerd', [
      { id: 1, slug: 'azzurra' },
    ]);
    expect(committed.messages).toHaveLength(3);
    expect(committed.messages[0].windowId).toBe('azzurra/$server');
  });

  it('drops nothing it cannot place: no $server window, no digest', () => {
    const applied = applyLive(bundle(), [room()], 'kerd');
    expect(applied.rows).toBeUndefined();
    expect(applied.changed).toBe(false);
  });
});

describe("the reader's own modes", () => {
  const server = room({ id: 'azzurra/$server', name: '$server', kind: 'dm' });

  it('land in $server as one row naming them', () => {
    const applied = applyLive(
      {
        type: 'frame',
        event: 'event',
        payload: { kind: 'umode_changed', network_id: 1, modes: ['i', 'w'] },
      },
      [server, room({ networkId: 1 })],
      'kerd',
      [{ id: 1, slug: 'azzurra' }],
    );
    expect(applied.row?.windowId).toBe('azzurra/$server');
    expect(applied.row?.body).toContain('iw');
  });

  it('says nothing for the supported set: only one of the two is news', () => {
    const applied = applyLive(
      {
        type: 'frame',
        event: 'event',
        payload: {
          kind: 'supported_umodes_changed',
          network_id: 1,
          modes: ['i', 'w', 'o'],
        },
      },
      [server],
      'kerd',
      [{ id: 1, slug: 'azzurra' }],
    );
    expect(applied.row).toBeNull();
  });
});

describe('what the network advertises about itself', () => {
  const isupport = (over: Record<string, unknown> = {}) => ({
    type: 'frame' as const,
    event: 'event',
    payload: {
      kind: 'isupport_changed',
      network_id: 1,
      chanmodes_a: ['b', 'e', 'I'],
      chanmodes_b: ['k'],
      chanmodes_c: ['l'],
      chanmodes_d: ['i', 'm', 'n', 's', 't'],
      list_modes_queryable: ['b', 'e', 'I'],
      prefix: { o: '@', h: '%', v: '+' },
      prefix_order: ['o', 'h', 'v'],
      chantypes: ['#'],
      casemapping: 'ascii',
      maxlist: {},
      nicklen: 30,
      channellen: 50,
      topiclen: 300,
      network: 'Azzurra',
      frame_budget_base: 400,
      ...over,
    },
  });

  it('lands on every window of the network it names, and on no other', () => {
    const other = room({ id: 'blu/#tazzina', network: 'blu', networkId: 2 });
    const applied = applyLive(isupport(), [room(), other], 'kerd');
    expect(applied.changed).toBe(true);
    expect(applied.windows[0].isupport?.prefixOrder).toEqual(['o', 'h', 'v']);
    expect(applied.windows[1].isupport).toBeUndefined();
  });

  it('ranks by the advertised order: a narrow ircd has no founder', () => {
    const applied = applyLive(isupport(), [room()], 'kerd');
    const ranks = applied.windows[0].isupport?.prefixOrder ?? [];
    expect(ranks).toEqual(['o', 'h', 'v']);
    // With this table `~` is not a rank at all: the nick is plainly ranked,
    // where the wide default would have placed it first.
    expect(prefixOf(['@'], ['@', '%', '+'])).toBe('@');
    expect(prefixOf(['~'], ['@', '%', '+'])).toBe('');
  });

  it('drops a frame that is there and wrong, instead of half-reading it', () => {
    const applied = applyLive(isupport({ prefix_order: undefined }), [room()], 'kerd');
    expect(applied.changed).toBe(false);
    expect(applied.windows[0].isupport).toBeUndefined();
  });

  it('says nothing when the frame names a network no window is on', () => {
    const applied = applyLive(isupport({ network_id: 99 }), [room()], 'kerd');
    expect(applied.changed).toBe(false);
  });
});

describe('a server query answer', () => {
  const server = room({
    id: 'azzurra/$server',
    name: '$server',
    kind: 'dm',
    members: [],
  });

  it('lands in $server: a heading naming the source, then the server’s own lines', () => {
    const applied = applyLive(
      {
        type: 'frame',
        event: 'event',
        payload: {
          kind: 'server_reply',
          network: 'azzurra',
          source: 'motd',
          lines: ['- irc.example Message of the day -', '- be nice'],
        },
      },
      [server],
      'kerd',
    );
    const bodies = (applied.rows ?? []).map((row) => row.body);
    expect(bodies).toEqual([
      'MOTD: risposta del server',
      '- irc.example Message of the day -',
      '- be nice',
    ]);
    expect((applied.rows ?? []).every((row) => row.windowId === 'azzurra/$server')).toBe(true);
    // A block, not a line: the heading carries the time, the lines do not.
    expect(applied.rows?.[0].time).not.toBe('');
    expect(applied.rows?.[1].time).toBe('');
  });

  it('says nothing when there is no $server window to land in', () => {
    const applied = applyLive(
      {
        type: 'frame',
        event: 'event',
        payload: { kind: 'server_reply', network: 'azzurra', source: 'info', lines: ['a'] },
      },
      [room()],
      'kerd',
    );
    expect(applied.rows).toBeUndefined();
    expect(applied.row).toBeNull();
  });

  it('drops an answer with no source or no lines', () => {
    for (const payload of [
      { kind: 'server_reply', network: 'azzurra', source: '', lines: ['a'] },
      { kind: 'server_reply', network: 'azzurra', source: 'info', lines: [] },
      { kind: 'server_reply', network: 'azzurra', source: 'info' },
    ]) {
      const applied = applyLive({ type: 'frame', event: 'event', payload }, [server], 'kerd');
      expect(applied.rows).toBeUndefined();
    }
  });
});

describe('the network topology', () => {
  const server = room({ id: 'azzurra/$server', name: '$server', kind: 'dm', members: [] });

  it('is one row per node, in the order the ircd sent them', () => {
    const applied = applyLive(
      {
        type: 'frame',
        event: 'event',
        payload: {
          kind: 'links_bundle',
          network: 'azzurra',
          mask: null,
          entries: [
            { server: 'irc.example', linked_to: 'hub.example', hopcount: 0, description: 'the hub' },
            { server: 'leaf.example', linked_to: 'irc.example', hopcount: 1, description: null },
          ],
        },
      },
      [server],
      'kerd',
    );
    const bodies = (applied.rows ?? []).map((row) => row.body);
    expect(bodies).toEqual([
      'la rete vista da qui: 2 nodi (maschera *)',
      'irc.example → hub.example (0) the hub',
      // A missing description is not the word null; a missing hop is «—».
      'leaf.example → irc.example (1) ',
    ]);
    expect((applied.rows ?? []).every((row) => row.windowId === 'azzurra/$server')).toBe(true);
  });

  it('says so when the server hides the topology', () => {
    // A restricted network answers an empty bundle: silence would look like the
    // command was never sent.
    const applied = applyLive(
      {
        type: 'frame',
        event: 'event',
        payload: { kind: 'links_bundle', network: 'azzurra', mask: 'nothing', entries: [] },
      },
      [server],
      'kerd',
    );
    const bodies = (applied.rows ?? []).map((row) => row.body);
    expect(bodies).toEqual([
      'la rete vista da qui: 0 nodi (maschera nothing)',
      'il server non mostra la topologia (vuota o riservata)',
    ]);
  });
});

describe('the channel mode set', () => {
  it('replaces the snapshot on the window it names, by slug', () => {
    const applied = applyLive(
      {
        type: 'frame',
        event: 'event',
        payload: {
          kind: 'channel_modes_changed',
          network: 'azzurra',
          channel: '#tazzina',
          modes: { modes: ['n', 't', 'k'], params: { k: 'segreta' } },
        },
      },
      [room()],
      'kerd',
    );
    expect(applied.changed).toBe(true);
    expect(applied.windows[0].channelModes).toEqual({
      letters: ['n', 't', 'k'],
      params: { k: 'segreta' },
    });
  });

  it('reads an empty list as a modeless channel, not as unknown', () => {
    const applied = applyLive(
      {
        type: 'frame',
        event: 'event',
        payload: {
          kind: 'channel_modes_changed',
          network: 'azzurra',
          channel: '#tazzina',
          modes: { modes: [], params: {} },
        },
      },
      [room()],
      'kerd',
    );
    expect(applied.changed).toBe(true);
    expect(applied.windows[0].channelModes).toEqual({ letters: [], params: {} });
  });

  it('leaves a window on another network alone', () => {
    const other = room({ id: 'blu/#tazzina', network: 'blu', networkId: 2 });
    const applied = applyLive(
      {
        type: 'frame',
        event: 'event',
        payload: {
          kind: 'channel_modes_changed',
          network: 'azzurra',
          channel: '#tazzina',
          modes: { modes: ['n'], params: {} },
        },
      },
      [room(), other],
      'kerd',
    );
    expect(applied.windows[1].channelModes).toBeUndefined();
  });
});

describe('explicit away', () => {
  const server = room({ id: 'azzurra/$server', name: '$server', kind: 'dm', members: [] });

  it('says which side of the line the session is on, in $server', () => {
    const away = applyLive(
      {
        type: 'frame',
        event: 'event',
        payload: { kind: 'away_confirmed', network: 'azzurra', state: 'away' },
      },
      [server],
      'kerd',
    );
    expect(away.row?.windowId).toBe('azzurra/$server');
    expect(away.row?.body).toBe('sei assente');

    const back = applyLive(
      {
        type: 'frame',
        event: 'event',
        payload: { kind: 'away_confirmed', network: 'azzurra', state: 'present' },
      },
      [server],
      'kerd',
    );
    expect(back.row?.body).toBe('sei di nuovo presente');
  });

  it('ignores a state it does not know, and a network with no $server window', () => {
    for (const payload of [
      { kind: 'away_confirmed', network: 'azzurra', state: 'somewhere' },
      { kind: 'away_confirmed', network: 'azzurra' },
    ]) {
      expect(applyLive({ type: 'frame', event: 'event', payload }, [server], 'kerd').row).toBeNull();
    }
    const nowhere = applyLive(
      {
        type: 'frame',
        event: 'event',
        payload: { kind: 'away_confirmed', network: 'azzurra', state: 'away' },
      },
      [room()],
      'kerd',
    );
    expect(nowhere.row).toBeNull();
  });
});

describe('the window a network keeps for itself', () => {
  const server = room({ id: 'azzurra/$server', name: 'azzurra', kind: 'server', lastActivity: '' });

  const notice = (): LiveLine => ({
    type: 'frame',
    event: 'event',
    payload: {
      kind: 'message',
      message: {
        id: 9,
        network: 'azzurra',
        kind: 'notice',
        sender: 'irc.example',
        body: 'gateway down',
        server_time: 1795000000,
      },
    },
  });

  it('takes the row with no channel, which used to be thrown away', () => {
    const applied = applyLive(notice(), [room(), server], 'kerd');
    expect(applied.row?.windowId).toBe('azzurra/$server');
    expect(applied.row?.wire).toBe('notice');
  });

  it('throws it away when the network has no window of its own', () => {
    const applied = applyLive(notice(), [room()], 'kerd');
    expect(applied.row).toBeNull();
    expect(applied.changed).toBe(false);
  });
});
