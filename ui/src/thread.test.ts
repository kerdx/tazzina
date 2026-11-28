import { describe, expect, it } from 'vitest';
import { appendRow, markRead, newestId, oldestId, realId, threadPage, withUnread } from './thread';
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
