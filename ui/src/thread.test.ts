import { describe, expect, it } from 'vitest';
import {
  appendRow,
  dropRow,
  dropWindow,
  markRead,
  newestId,
  oldestId,
  nextCursor,
  optimisticRow,
  realId,
  settle,
  threadPage,
  trimThread,
  withUnread,
} from './thread';
import type { GrappaWindow, Message } from './types';

const said = (id: string, windowId = 'azzurra/#tazzina'): Message => ({
  id,
  windowId,
  author: 'vjt',
  time: '13:25',
  body: `riga ${id}`,
});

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

describe('ids', () => {
  it('takes a row id only when the server minted it', () => {
    expect(realId(said('61'))).toBe(61);
    expect(realId(said('local-1720000000000-abcd'))).toBe(null);
    expect(realId(said('0'))).toBe(null);
  });

  it('points the cursor at the newest row of that window, not of the thread', () => {
    const messages = [said('10'), said('11', 'azzurra/#altra'), said('12')];
    expect(newestId(messages, 'azzurra/#tazzina')).toBe(12);
    expect(oldestId(messages, 'azzurra/#tazzina')).toBe(10);
    // A thread whose only rows are local ones has nothing to point at.
    expect(newestId([said('local-1')], 'azzurra/#tazzina')).toBe(null);
  });
});

describe('threadPage', () => {
  const row = (id: number, body: string) => ({
    id,
    network: 'azzurra',
    channel: '#tazzina',
    server_time: 1795000000,
    kind: 'privmsg',
    sender: 'vjt',
    body,
  });

  it('reverses the page: the server answers newest first, a thread reads oldest first', () => {
    const page = threadPage([row(30, 'c'), row(29, 'b'), row(28, 'a')], 'azzurra/#tazzina', 'vjt');
    expect(page.map((message) => message.body)).toEqual(['a', 'b', 'c']);
  });

  it('drops a row the thread already holds, however the page was asked for', () => {
    const held = [said('30'), said('31')];
    const page = threadPage(
      [row(31, 'già vista'), row(30, 'già vista'), row(29, 'nuova')],
      'azzurra/#tazzina',
      'vjt',
      held,
    );
    expect(page.map((message) => message.body)).toEqual(['nuova']);
  });
});

describe('unread state', () => {
  it('folds the server counters onto their windows, and leaves the others alone', () => {
    const windows = [window_(), window_({ id: 'azzurra/#altra', name: '#altra', unread: 4 })];
    const updated = withUnread(windows, {
      unread_counts: { azzurra: { '#tazzina': { messages: 3, mentions: 1 } } },
    });
    expect(updated[0].unread).toBe(3);
    expect(updated[0].mention).toBe(true);
    // Absence is not zero: a window the server did not count keeps its number.
    expect(updated[1].unread).toBe(4);
  });

  it('drops the window you left, and its rows with it', () => {
    const room = {
      windows: [window_({ id: 'a' }), window_({ id: 'b' })],
      messages: [said('1', 'a'), said('2', 'b')],
    };
    const after = dropWindow(room.windows, room.messages, 'a');
    expect(after.windows.map((window) => window.id)).toEqual(['b']);
    // The transcript is not thrown away anywhere: grappa archives what you
    // leave, and the archive pane is where it is read.
    expect(after.messages.map((message) => message.id)).toEqual(['2']);
  });

  it('clears exactly one window when it is opened', () => {
    const windows = [
      window_({ unread: 3, mention: true }),
      window_({ id: 'azzurra/#altra', name: '#altra', unread: 4 }),
    ];
    const read = markRead(windows, 'azzurra/#tazzina');
    expect(read[0].unread).toBe(0);
    expect(read[0].mention).toBe(false);
    expect(read[1].unread).toBe(4);
  });
});

describe('the echo of your own message', () => {
  it('appends it once, and drops the copy the socket sends later', () => {
    const echo = said('70');
    const afterEcho = appendRow([said('69')], echo);
    expect(afterEcho.map((message) => message.id)).toEqual(['69', '70']);

    // Same row, second time: the channel topic's copy of what the 201 said.
    expect(appendRow(afterEcho, said('70'))).toHaveLength(2);
  });

  it('keys the duplicate on the window too: two windows may carry the same id', () => {
    const held = [said('70', 'azzurra/#a')];
    expect(appendRow(held, said('70', 'azzurra/#b'))).toHaveLength(2);
  });

  it('appends nothing when the server answered 202 with no row', () => {
    expect(appendRow([said('1')], null)).toHaveLength(1);
  });
});

describe('the line you just typed', () => {
  const mine = (body: string, id = 'local-1-a'): Message => ({
    ...said(id),
    id,
    author: 'tazzina',
    body,
    own: true,
    kind: 'message',
  });

  it('is drawn with a local id, before any server row', () => {
    const drawn = optimisticRow('azzurra/#tazzina', 'tazzina', 'ciao', '15:39');
    expect(drawn.id.startsWith('local-')).toBe(true);
    expect(drawn.own).toBe(true);
    expect(drawn.kind).toBe('message');
    expect(drawn.body).toBe('ciao');
  });

  it('is replaced in place by the server row, not appended twice', () => {
    // `202` leaves the optimistic row alone; the socket echo is the row that
    // confirms it, and it must land where the reader is already looking.
    const thread = [said('1'), mine('ciao'), said('3')];
    const confirmed = { ...said('42'), author: 'Tazzina', body: 'ciao ' };
    const next = settle(thread, confirmed);
    expect(next.map((row) => row.id)).toEqual(['1', '42', '3']);
    expect(next[1].body).toBe('ciao ');
  });

  it('leaves the thread alone when no row came back', () => {
    const thread = [mine('ciao')];
    expect(settle(thread, null)).toBe(thread);
  });

  it('drops the server row when the same id is already there', () => {
    const thread = [said('7')];
    const again = settle(thread, { ...said('7'), body: 'altro' });
    expect(again).toBe(thread);
  });

  it('appends a row that nobody drew optimistically', () => {
    const thread = [said('1')];
    const next = settle(thread, { ...said('2'), author: 'Sonic' });
    expect(next.map((row) => row.id)).toEqual(['1', '2']);
  });

  it('never mistakes a system line for the message the reader sent', () => {
    const system: Message = { ...mine('ciao'), id: 'local-9-z', kind: 'system' };
    const next = settle([system], { ...said('42'), author: 'tazzina', body: 'ciao' });
    expect(next.map((row) => row.id)).toEqual(['local-9-z', '42']);
  });

  it('takes a failed send back out of the thread', () => {
    const thread = [said('1'), mine('ciao'), said('3')];
    expect(dropRow(thread, 'local-1-a').map((row) => row.id)).toEqual(['1', '3']);
  });
});

describe('the read cursor', () => {
  it('is written the first time a window has nothing sent yet', () => {
    expect(nextCursor(new Map(), 'azzurra/#tazzina', 42)).toBe(42);
  });

  it('is not written twice for the same row', () => {
    const sent = new Map([['azzurra/#tazzina', 42]]);
    expect(nextCursor(sent, 'azzurra/#tazzina', 42)).toBe(null);
  });

  it('never goes backwards: the server keeps the maximum anyway', () => {
    const sent = new Map([['azzurra/#tazzina', 42]]);
    expect(nextCursor(sent, 'azzurra/#tazzina', 40)).toBe(null);
  });

  it('moves when a newer row lands in the window being read', () => {
    const sent = new Map([['azzurra/#tazzina', 42]]);
    expect(nextCursor(sent, 'azzurra/#tazzina', 43)).toBe(43);
  });

  it('says nothing about a window with no server row', () => {
    expect(nextCursor(new Map(), 'azzurra/#tazzina', null)).toBe(null);
  });
});

describe('the ceiling on a thread', () => {
  const rows = (count: number, windowId = 'azzurra/#tazzina') =>
    Array.from({ length: count }, (_, index) => said(String(index + 1), windowId));

  it('leaves a thread under the ceiling alone, same array', () => {
    const messages = rows(3);
    expect(trimThread(messages, 3)).toBe(messages);
  });

  it('drops the oldest rows past the ceiling and keeps the order', () => {
    const kept = trimThread(rows(5), 3);
    expect(kept.map((message) => message.id)).toEqual(['3', '4', '5']);
  });

  it('counts the ceiling per window, not over the whole room', () => {
    const messages = [
      said('1'),
      said('1', 'azzurra/#altro'),
      said('2'),
      said('2', 'azzurra/#altro'),
      said('3'),
      said('3', 'azzurra/#altro'),
    ];
    const kept = trimThread(messages, 2);
    expect(kept.map((message) => `${message.windowId}:${message.id}`)).toEqual([
      'azzurra/#tazzina:2',
      'azzurra/#altro:2',
      'azzurra/#tazzina:3',
      'azzurra/#altro:3',
    ]);
  });

  it('trims nothing when no single window is over the ceiling', () => {
    const messages = [said('1'), said('1', 'azzurra/#altro'), said('2'), said('2', 'azzurra/#altro')];
    expect(trimThread(messages, 2)).toBe(messages);
  });
});
