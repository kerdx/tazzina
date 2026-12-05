import { describe, expect, it } from 'vitest';
import {
  appendRow,
  capLocal,
  isOnlyCopy,
  drawableRows,
  dropRow,
  dropRows,
  dropWindow,
  markRead,
  newestId,
  oldestId,
  nextCursor,
  optimisticRow,
  realId,
  settle,
  lineCopies,
  mergePage,
  withoutSealedTwins,
  withPage,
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

describe('mergePage', () => {
  it('keeps the order the door wrote: oldest first, no reversing here', () => {
    const page = mergePage([said('28'), said('29'), said('30')], 'azzurra/#tazzina');
    expect(page.map((message) => message.id)).toEqual(['28', '29', '30']);
  });

  it('drops a row the thread already holds, however the page was asked for', () => {
    const held = [said('30'), said('31')];
    const page = mergePage([said('29'), said('30'), said('31')], 'azzurra/#tazzina', held);
    expect(page.map((message) => message.id)).toEqual(['29']);
  });

  it('does not let a row in one window hide the same id in another', () => {
    const held = [said('30', 'azzurra/#altra')];
    expect(mergePage([said('30')], 'azzurra/#tazzina', held)).toHaveLength(1);
  });
});

describe('withoutSealedTwins', () => {
  const sealed = (id: string, msgid: string): Message => ({
    id,
    windowId: 'azzurra/#cifrata',
    author: '',
    time: '',
    body: '',
    kind: 'system',
    event: { kind: 'e2e_sealed', sender: 'pippo', meta: { msgid } },
  });
  const plain = (msgid: string): Message => ({
    id: `e2e-pippo-${msgid}`,
    windowId: 'azzurra/#cifrata',
    author: 'pippo',
    time: '13:25',
    body: 'ciao',
    kind: 'message',
    event: { kind: 'e2e_plain', sender: 'pippo', meta: { msgid } },
  });

  it('draws the plaintext instead of the cipher it was made from', () => {
    const page = withoutSealedTwins([sealed('41', 'abc'), sealed('42', 'def')], [plain('abc')]);
    expect(page.map((row) => row.id)).toEqual(['42']);
  });

  it('keeps a sealed row this device could not open, which is a fact and not a gap', () => {
    expect(withoutSealedTwins([sealed('41', 'abc')], [])).toHaveLength(1);
    // And a local row that is not a decrypted line pairs with nothing.
    expect(withoutSealedTwins([sealed('41', 'abc')], [said('7')])).toHaveLength(1);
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

  it('draws one copy of the reader’s own line, whichever door carried it', () => {
    // The optimistic row lives in `local` and the server's in the room, so `settle` cannot
    // see both: without this the line was drawn twice until the REST answer landed, and
    // the copy the reader had already read jumped position.
    const optimistic = optimisticRow('azzurra/#tazzina', 'tazzina', 'ciao a tutti', '13:25');
    const echoed: Message = {
      ...said('99'),
      author: 'Tazzina',
      body: 'ciao a tutti',
      kind: 'message',
      own: true,
    };
    expect(drawableRows([], [optimistic])).toHaveLength(1);
    expect(drawableRows([echoed], [optimistic])).toHaveLength(1);
    expect(drawableRows([echoed], [optimistic])[0].id).toBe('99');
    // A card is not speech and never hides behind one.
    const card: Message = { ...mine('nota'), kind: 'system' };
    expect(drawableRows([echoed], [card])).toHaveLength(2);
    expect(lineCopies([echoed], optimistic)).toBe(1);
    expect(lineCopies([echoed], optimisticRow('azzurra/#tazzina', 'anna', 'ciao a tutti', '13:26'))).toBe(0);

    // The same words a second time are a second line: the count, not membership, is
    // what tells the copies apart — a set hid the new one until the echo landed, and
    // reported a failed second send as delivered.
    const twice = [...drawableRows([echoed], [optimistic])];
    expect(twice).toHaveLength(1);
    const again = optimisticRow('azzurra/#tazzina', 'tazzina', 'ciao a tutti', '13:27');
    expect(drawableRows([echoed], [optimistic, again])).toHaveLength(2);
    expect(lineCopies([echoed], again)).toBe(1);
  });

  it('lets the page in front of what it holds, and keeps what it does not', () => {
    // A row that landed while the request was in flight is newer than anything the page
    // carries; replacing the thread with the page threw it away.
    const held = [said('9'), said('10')];
    const page = [said('7'), said('8'), said('9')];
    const other = said('5', 'azzurra/#altro');
    const merged = withPage([...held, other], 'azzurra/#tazzina', page);
    expect(merged.filter((row) => row.windowId === 'azzurra/#tazzina').map((row) => row.id)).toEqual([
      '7',
      '8',
      '9',
      '10',
    ]);
    // Another window's rows are the room's business, not this page's.
    expect(merged.some((row) => row.id === '5')).toBe(true);
  });

  it('takes the page as this window’s rows, even when the caller hands in a room', () => {
    // The caller paints the cache it kept, and the cache is one array for every
    // window: a page copied in whole put another thread's lines in front of this one,
    // and the same id was then drawn twice.
    const room = [said('5', 'azzurra/#altro'), said('9')];
    const cached = [said('7'), said('8'), said('5', 'azzurra/#altro')];
    const merged = withPage(room, 'azzurra/#tazzina', cached);
    const ids = merged.map((row) => row.id);
    expect(ids.filter((id) => id === '5')).toHaveLength(1);
    expect(merged.filter((row) => row.windowId === 'azzurra/#tazzina').map((r) => r.id)).toEqual([
      '7',
      '8',
      '9',
    ]);
  });

  it('forgets the rows a page named, and nothing else', () => {
    // The session's scrollback ceiling (`core::thread`) names what it let go, on a frame
    // (`applied.trimmed`) and on a page (`page.trimmed`): the webview can only drop what
    // it is told about, or it grows by every page ever read.
    const thread = [said('1'), said('2'), said('3')];
    expect(dropRows(thread, ['1', '3']).map((row) => row.id)).toEqual(['2']);
    // An empty list is not a new array: a change that changes nothing is not a render.
    expect(dropRows(thread, [])).toBe(thread);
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

describe('the client\'s own rows, and their ceiling', () => {
  const card = (id: string, windowId = 'azzurra/#tazzina'): Message => ({
    id: `local-${id}`,
    windowId,
    author: '',
    time: '13:25',
    body: 'un biglietto',
    kind: 'system',
    event: { kind: 'whois', sender: 'vjt', meta: {} },
  });
  const refusal = (id: string, windowId = 'azzurra/#tazzina'): Message => ({
    id: `local-${id}`,
    windowId,
    author: '',
    time: '13:25',
    body: 'rifiutato: not_cached',
    kind: 'system',
  });
  const typed = (id: string, windowId = 'azzurra/#tazzina'): Message => ({
    id: `local-${id}`,
    windowId,
    author: 'tazzina',
    time: '13:25',
    body: 'una riga che il server non ha ancora risposto',
    own: true,
    kind: 'message',
  });
  const decrypted = (id: string, windowId = 'azzurra/#tazzina'): Message => ({
    id: `e2e-${id}`,
    windowId,
    author: 'vjt',
    time: '13:25',
    body: 'in chiaro',
    kind: 'message',
    event: { kind: 'e2e_plain', sender: 'vjt', meta: { msgid: id } },
  });

  it('drops the oldest cards and notes of a window past the ceiling', () => {
    const rows = [card('a'), card('b'), refusal('c'), card('d')];
    expect(capLocal(rows, 2).map((row) => row.id)).toEqual(['local-c', 'local-d']);
  });

  it('keeps the line typed but not answered, whatever the count', () => {
    // A `202` carries no row: there is no server copy to bring it back.
    const rows = [typed('a'), card('b'), card('c'), card('d')];
    expect(capLocal(rows, 1).map((row) => row.id)).toEqual(['local-a', 'local-d']);
  });

  it('keeps a line decrypted here, because grappa holds the cipher', () => {
    const rows = [decrypted('m1'), card('b'), card('c')];
    expect(capLocal(rows, 0).map((row) => row.id)).toEqual(['e2e-m1']);
  });

  it('counts the ceiling per window', () => {
    const rows = [card('a'), card('b', 'azzurra/#altro'), card('c'), card('d')];
    expect(capLocal(rows, 2).map((row) => row.id)).toEqual([
      'local-b',
      'local-c',
      'local-d',
    ]);
  });

  it('hands back the same array when nothing has to go', () => {
    const rows = [card('a'), card('b')];
    expect(capLocal(rows, 2)).toBe(rows);
  });

  it('says which rows are the only copy of something', () => {
    expect(isOnlyCopy(typed('a'))).toBe(true);
    expect(isOnlyCopy(decrypted('m1'))).toBe(true);
    expect(isOnlyCopy(card('b'))).toBe(false);
    expect(isOnlyCopy(refusal('c'))).toBe(false);
  });
});

describe('a page landing on a thread that already holds rows', () => {
  const row = (id: number, windowId = 'azzurra/#tazzina'): Message => ({
    id: String(id),
    windowId,
    author: 'vjt',
    time: '13:25',
    body: `riga ${id}`,
  });

  it('keeps a row the page does not carry above it when the row is older', () => {
    // The reader paged back yesterday, then a newest page landed: what the thread
    // holds is not «newer by construction», and appending it drew yesterday's block
    // under today's line.
    const held = [row(10), row(100)];
    expect(withPage(held, 'azzurra/#tazzina', [row(100)]).map((m) => m.id)).toEqual([
      '10',
      '100',
    ]);
  });

  it('puts a row the page does not carry last when it really is newer', () => {
    const held = [row(100), row(101)];
    expect(withPage(held, 'azzurra/#tazzina', [row(100)]).map((m) => m.id)).toEqual([
      '100',
      '101',
    ]);
  });

  it('keeps another window\'s rows, without inventing a second copy', () => {
    const held = [row(10), row(7, 'azzurra/#altro'), row(100)];
    const merged = withPage(held, 'azzurra/#tazzina', [row(100)]);
    expect(merged.map((m) => m.id).sort()).toEqual(['10', '100', '7']);
    expect(merged.filter((m) => m.windowId === 'azzurra/#altro')).toHaveLength(1);
  });

  it('hands back the same array when the page changes nothing', () => {
    const held = [row(100)];
    expect(withPage(held, 'azzurra/#tazzina', [row(100)])).toBe(held);
  });
});
