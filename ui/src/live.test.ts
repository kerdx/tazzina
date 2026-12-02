import { describe, expect, it } from 'vitest';
import { RANKS, adopt, applyLive, membersFrom, prefixOf, withLine } from './live';
import type { LiveLine, RustApplied } from './live';
import type { GrappaWindow, Message, Room } from './types';

/**
 * The net under the applier.
 *
 * `live.ts` is what the app reads `applied` through, and it is where the room's
 * behaviour lives today: rows appended without duplicates, an optimistic line
 * settled in place, a refusal attributed to its window, a stranger frame ignored.
 * It had a test for the member list and nothing else — which is too little
 * before anything moves it, because every one of these rules is a decision the
 * reader would notice going wrong (a doubled line, a message that jumps).
 */

const window = (over: Partial<GrappaWindow> = {}): GrappaWindow => ({
  id: 'azzurra/#tazzina',
  name: '#tazzina',
  network: 'azzurra',
  kind: 'channel',
  unread: 0,
  mention: false,
  muted: false,
  e2e: false,
  presence: null,
  lastActivity: '',
  members: [],
  ...over,
});

const row = (over: Partial<Message> = {}): Message => ({
  id: '1',
  windowId: 'azzurra/#tazzina',
  author: 'Sonic',
  time: '09:05',
  at: 1795000000000,
  body: 'buongiorno',
  own: false,
  kind: 'message',
  ...over,
});

const room = (over: Partial<Room> = {}): Room => ({
  windows: [window()],
  messages: [],
  ...over,
});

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
});

describe('adopt', () => {
  it('keeps the windows the fold gave, and says the clock of the one it dated', () => {
    const applied = adopt({
      windows: [window({ lastAt: 1795000120000 }), window({ id: 'a/b', name: 'b', lastActivity: 'ieri' })],
      changed: true,
    });
    expect(applied.windows[0].lastActivity).toMatch(/^\d{2}:\d{2}$/);
    // A window that already carries its clock is not re-dated here.
    expect(applied.windows[1].lastActivity).toBe('ieri');
    expect(applied.changed).toBe(true);
    expect(applied.row).toBeNull();
  });

  it('says a row the fold phrased, because the words and the clock are the reader’s', () => {
    const applied = adopt({
      windows: [window()],
      row: {
        id: '9',
        windowId: 'azzurra/#tazzina',
        author: '',
        time: '',
        at: undefined,
        body: '',
        kind: 'system',
        // One of the kinds the fold ships with an empty body: the sentence is
        // `phrased.ts`'s (a plain `join` is not here — that one is `systemLine`'s).
        event: { kind: 'window_invited', sender: '', meta: { inviter: 'Sonic' } },
      } as Message,
    });
    expect(applied.row?.body).toContain('Sonic');
    expect(applied.row?.body).toContain('#tazzina');
    // And the clock of a row with no instant of its own is this moment, not `''`.
    expect(applied.row?.time).toMatch(/^\d{2}:\d{2}$/);
  });

  it('carries a digest of the Rust fold into the field the components read', () => {
    const applied = adopt({
      windows: [window()],
      changed: false,
      frame: { kind: 'no_such_nick', network: 'azzurra', nick: 'pippo' },
    });
    expect(applied.noSuchNick).toEqual({ network: 'azzurra', nick: 'pippo' });
  });

  it('drops a digest this build does not know instead of guessing at it', () => {
    const applied = adopt({ windows: [], changed: false, frame: { kind: 'from_the_future' } });
    expect(applied).toEqual({ windows: [], row: null, changed: false });
  });

  it('hands a names answer over with the order and the rungs the door wrote', () => {
    // `/names` replaces one window's list whole, so the frame arrives decorated —
    // rows in the column's order each with its rung, and the spans the rail draws
    // with (`roster::with_roster`). The fold here only takes the tag off.
    const roster = { groups: [{ bucket: 'staff', from: 0, to: 1 }], names: [], menu: [] };
    const applied = adopt({
      windows: [window()],
      changed: false,
      frame: {
        kind: 'names',
        network: 'azzurra',
        channel: '#tazzina',
        members: [{ nick: 'alfa', modes: ['@'], rank: 2 }],
        roster,
      },
    });
    expect(applied.names?.members).toEqual([{ nick: 'alfa', modes: ['@'], rank: 2 }]);
    expect(applied.names?.roster).toEqual(roster);
    // The tag is the frame's, not the digest's.
    expect(applied.names).not.toHaveProperty('kind');
  });
});

describe('applyLive', () => {
  it('takes a line the fold already answered, and folds nothing twice', () => {
    const applied = adopt({
      windows: [window({ unread: 3 })],
      row: row({ id: '42' }),
      changed: true,
    } as RustApplied);
    const line: LiveLine = { type: 'applied', applied: { windows: applied.windows, row: applied.row ?? undefined } };
    const out = applyLive(line, [window()]);
    expect(out.windows[0].unread).toBe(3);
    expect(out.row?.id).toBe('42');
  });

  it('answers a raw frame with nothing at all: no door sends one any more', () => {
    // The comment in `applyLive` says it plainly — a second, half-sized fold would
    // double every count — and this is the test that keeps the sentence true.
    const out = applyLive({ type: 'frame', topic: 'grappa:channel:azzurra/#tazzina', event: 'message', payload: {} }, [window()]);
    expect(out.changed).toBe(false);
    expect(out.row).toBeNull();
    expect(out.windows).toHaveLength(1);
  });

  it('puts a refused subscription in the window the topic named', () => {
    const line: LiveLine = {
      type: 'reply',
      topic: 'grappa:user:vjt/network:azzurra/channel:#tazzina',
      payload: { status: 'error', response: { error: 'forbidden' } },
    };
    const out = applyLive(line, [window()]);
    expect(out.error).toBe('forbidden');
    expect(out.refused).toEqual({ network: 'azzurra', window: '#tazzina' });
    expect(out.changed).toBe(false);
  });

  it('does not read a subscription’s counters here: the relay folds them', () => {
    // #267's snapshot arrives beside the reply as its own `applied` line, folded by
    // `tazzina_core::state::join_reply`. Reading it twice is what this pins against.
    const line: LiveLine = {
      type: 'reply',
      topic: 'grappa:user:vjt/network:azzurra/channel:#tazzina',
      payload: { status: 'ok', response: { window_counts: { messages: 12, mentions: 2 } } },
    };
    const out = applyLive(line, [window()]);
    expect(out.changed).toBe(false);
    expect(out.windows[0].unread).toBe(0);
  });

  it('treats a transport error as news it does not draw', () => {
    const out = applyLive({ type: 'error', message: 'socket chiuso' }, [window()]);
    expect(out.changed).toBe(false);
    expect(out.windows).toHaveLength(1);
  });
});

describe('withLine', () => {
  const applied = (row?: Message, rows?: Message[], changed = true): LiveLine => ({
    type: 'applied',
    applied: { windows: [window()], changed, ...(row ? { row } : {}), ...(rows ? { rows } : {}) },
  });

  it('appends the line the fold settled', () => {
    const next = withLine(room(), applied(row({ id: '7', body: 'ciao' })));
    expect(next.messages.map((message) => message.body)).toEqual(['ciao']);
  });

  it('does not draw the same id twice, which is what a reconnect used to do', () => {
    const first = withLine(room(), applied(row({ id: '7' })));
    const again = withLine(first, applied(row({ id: '7' })));
    expect(again.messages).toHaveLength(1);
  });

  it('settles an optimistic line in place instead of moving it under the reader’s eye', () => {
    const optimistic = row({ id: 'local-1', body: 'ciao a tutti', own: true });
    const before = room({ messages: [row({ id: '2', body: 'prima' }), optimistic] });
    const next = withLine(before, applied(row({ id: '99', body: 'ciao a tutti', own: true })));
    expect(next.messages.map((message) => message.id)).toEqual(['2', '99']);
    // The optimistic row is gone, not doubled: one line, in the place it was sent.
    expect(next.messages.filter((message) => message.body === 'ciao a tutti')).toHaveLength(1);
  });

  it('keeps the order of a batch, and applies every line in it', () => {
    const next = withLine(room(), applied(undefined, [row({ id: '1' }), row({ id: '2' })]));
    expect(next.messages.map((message) => message.id)).toEqual(['1', '2']);
  });

  it('lets go of the rows the session’s ceiling named, and of nothing else', () => {
    // The cap lives in Rust (`core::thread`) because the count has to include the page
    // `/boot` brought; what arrives here is the list of ids it forgot.
    const start = room({
      messages: [row({ id: '1' }), row({ id: '2' }), row({ id: '3' })],
    });
    const line: LiveLine = {
      type: 'applied',
      applied: { windows: [window()], changed: false, row: row({ id: '4' }), trimmed: ['1', '2'] },
    };
    const next = withLine(start, line);
    expect(next.messages.map((message) => message.id)).toEqual(['3', '4']);
  });

  it('answers the same room when the frame changed nothing, so React does not re-render', () => {
    const before = room();
    expect(withLine(before, applied(undefined, undefined, false))).toBe(before);
    expect(withLine(before, { type: 'error', message: 'x' })).toBe(before);
  });
});
