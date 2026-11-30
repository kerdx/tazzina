import { afterEach, describe, expect, it, vi } from 'vitest';
import { openSocket, relayUrl } from './socket';

describe('relayUrl', () => {
  it('carries the server and the token to the relay, never to the upstream', () => {
    const url = relayUrl('http://localhost:4000', 'tok en/+', 'tazzina');
    expect(url.startsWith('ws://')).toBe(true);
    expect(url).toContain('/dev/socket?');
    expect(url).toContain('token=tok+en%2F%2B');
    expect(url).toContain('user=tazzina');
    expect(url).toContain('server=http%3A%2F%2Flocalhost%3A4000');
  });
});

describe('openSocket in a browser', () => {
  it('answers "not yet" instead of dropping a verb on a socket that is opening', () => {
    // Outside Tauri there is no IPC, so this is the WebSocket path. Node has a
    // global WebSocket, so the connection really starts and really closes.
    const opened = openSocket(
      { server: 'http://localhost:4000', token: 't', user: 'tazzina' },
      { onLine: () => {} },
    );
    expect(typeof opened.send).toBe('function');
    expect(opened.send('{"type":"verb"}')).toBe(false);
    opened.close();
  });
});

describe('openSocket in Tauri', () => {
  const install = () => {
    let callback: ((data: unknown) => void) | null = null;
    const invoke = async () => undefined;
    (globalThis as { window?: unknown }).window = {
      __TAURI_INTERNALS__: {
        invoke,
        transformCallback: (cb: (data: unknown) => void) => {
          callback = cb;
          return 7;
        },
      },
    };
    return () => callback;
  };

  afterEach(() => {
    delete (globalThis as { window?: unknown }).window;
  });

  it('says the socket came back when the shell re-dials, and keeps the line out of the thread', async () => {
    // The socket lives in Rust: after a drop the shell re-dials and says
    // `{"type":"reopened"}`. That is a transport fact, not a frame — the reducer
    // must not see it, and the session must be told once so it can refill.
    const lines: unknown[] = [];
    let reopenings = 0;
    const callback = install();

    const opened = openSocket(
      { server: 'http://localhost:4000', token: 't', user: 'tazzina' },
      {
        onLine: (line) => lines.push(line),
        onReopen: () => {
          reopenings += 1;
        },
      },
    );
    await Promise.resolve();

    callback()?.({ type: 'reopened' });
    callback()?.({ type: 'frame', topic: 'grappa:user:tazzina', event: 'x', payload: {} });

    expect(reopenings).toBe(1);
    expect(lines).toHaveLength(1);
    opened.close();
  });

  it('parses the JSON string the shell sends, or every frame reaches the reducer as raw text', async () => {
    // `Channel<String>` on the Rust side sends `line.to_string()`: the callback
    // receives a string, and a string has no `.type` — without the parse, both
    // the `reopened` marker and every frame would pass through unread.
    const lines: unknown[] = [];
    const callback = install();

    const opened = openSocket(
      { server: 'http://localhost:4000', token: 't', user: 'tazzina' },
      { onLine: (line) => lines.push(line) },
    );
    await Promise.resolve();

    callback()?.(
      JSON.stringify({ type: 'frame', event: 'event', payload: { kind: 'topic_changed', network: 'azzurra', channel: '#a' } }),
    );
    callback()?.('not json at all');

    expect(lines).toHaveLength(1);
    expect((lines[0] as { payload?: { kind?: string } }).payload?.kind).toBe('topic_changed');
    opened.close();
  });

  it('unwraps the envelope the shell wraps a frame in, not just a bare string', async () => {
    // Measured in a real webview: the callback gets `{index, message}` with
    // `message` holding the frame as a JSON string. Passing that envelope to
    // the reducer left `payload` undefined and every frame was dropped.
    const lines: unknown[] = [];
    const callback = install();

    const opened = openSocket(
      { server: 'http://localhost:4000', token: 't', user: 'tazzina' },
      { onLine: (line) => lines.push(line) },
    );
    await Promise.resolve();

    const frame = { type: 'frame', event: 'event', payload: { kind: 'query_windows_list' } };
    callback()?.({ index: 3, message: JSON.stringify(frame) });

    expect(lines).toEqual([frame]);
    opened.close();
  });

  it('unfolds a batch as many frames, so one crossing is one wake', async () => {
    // A replay can buffer hundreds of frames while the reader is not looking:
    // the shell sends them as one array instead of one message each, and the
    // array is frames — never transport facts, which keep their own messages —
    // but every element goes through the same routing either way.
    const lines: unknown[] = [];
    const callback = install();

    const opened = openSocket(
      { server: 'http://localhost:4000', token: 't', user: 'tazzina' },
      { onLine: (line) => lines.push(line) },
    );
    await Promise.resolve();

    const first = { type: 'frame', event: 'a', payload: { kind: 'message' } };
    const second = { type: 'frame', event: 'b', payload: { kind: 'topic_changed' } };
    callback()?.(JSON.stringify([first, second]));
    callback()?.(JSON.stringify({ type: 'frame', event: 'c', payload: {} }));

    expect(lines).toEqual([
      first,
      second,
      { type: 'frame', event: 'c', payload: {} },
    ]);
    opened.close();
  });

  it('dials again when the first socket_start fails', async () => {
    // The shell re-dials only a socket it has already opened: a first dial that
    // failed left the session deaf for as long as the window stayed open — no
    // frames, no members, no topic — with nothing on screen saying so. Measured
    // on a session against a real grappa: logged in, `tazzina.server.last`
    // written, no socket at all and an empty topic book.
    vi.useFakeTimers();
    const calls: string[] = [];
    let attempts = 0;
    (globalThis as { window?: unknown }).window = {
      __TAURI_INTERNALS__: {
        invoke: async (command: string) => {
          calls.push(command);
          if (command !== 'socket_start') return undefined;
          attempts += 1;
          if (attempts === 1) throw new Error('socket rifiutato');
          return undefined;
        },
        transformCallback: () => 11,
      },
    };

    const statuses: string[] = [];
    const opened = openSocket(
      { server: 'http://localhost:4000', token: 't', user: 'tazzina' },
      {
        onLine: () => {},
        onStatus: (status) => statuses.push(status),
      },
    );

    await vi.advanceTimersByTimeAsync(0);
    expect(calls.filter((call) => call === 'socket_start')).toHaveLength(1);
    expect(statuses).toEqual(['error']);

    await vi.advanceTimersByTimeAsync(500);
    expect(calls.filter((call) => call === 'socket_start')).toHaveLength(2);
    expect(statuses).toEqual(['error', 'open']);

    opened.close();
    vi.useRealTimers();
  });

  it('answers "not yet" while the shell socket is down, instead of pretending', async () => {
    // The WS path refuses a verb while the socket is opening or gone, and the
    // IPC path must mean the same: a verb sent while the shell re-dials would
    // be answered «il socket si è chiuso» into nowhere, and the reader would
    // believe it was sent. The shell says `closed` when a run ends — the
    // mirror of the browser socket's `onclose` — and `send` honours it.
    vi.useFakeTimers();
    const verbs: unknown[] = [];
    let callback: ((data: unknown) => void) | null = null;
    (globalThis as { window?: unknown }).window = {
      __TAURI_INTERNALS__: {
        invoke: async (command: string, args?: Record<string, unknown>) => {
          if (command === 'verb') verbs.push((args?.value as { event?: string }).event);
          return undefined;
        },
        transformCallback: (cb: (data: unknown) => void) => {
          callback = cb;
          return 7;
        },
      },
    };
    // TypeScript keeps the `null` a `let` was born with even across the calls
    // that hand it a value: the indirection returns the declared type, the
    // same shape `install()` already hands back.
    const delivered = (): ((data: unknown) => void) | null => callback;

    const opened = openSocket(
      { server: 'http://localhost:4000', token: 't', user: 'tazzina' },
      { onLine: () => {} },
    );

    await vi.advanceTimersByTimeAsync(0);
    const line = JSON.stringify({
      type: 'verb',
      event: 'op',
      network: 1,
      payload: { channel: '#tazzina', nicks: ['pippo'] },
    });
    expect(opened.send(line)).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(verbs).toEqual(['op']);

    delivered()?.({ index: 7, message: JSON.stringify({ type: 'closed' }) });
    expect(opened.send(line)).toBe(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(verbs).toEqual(['op']);

    opened.close();
    vi.useRealTimers();
  });
});

describe('openSocket across a dropped relay', () => {
  /** A socket that only opens when the test says so. */
  class FakeSocket {
    static readonly OPEN = 1;
    static last: FakeSocket | null = null;
    readyState = 0;
    onopen: (() => void) | null = null;
    onclose: (() => void) | null = null;
    onerror: (() => void) | null = null;
    onmessage: ((event: { data: string }) => void) | null = null;
    constructor(public readonly url: string) {
      FakeSocket.last = this;
    }
    send() {}
    close() {
      this.readyState = 3;
      this.onclose?.();
    }
  }

  const realSocket = globalThis.WebSocket;

  afterEach(() => {
    globalThis.WebSocket = realSocket;
    vi.useRealTimers();
  });

  it('reports the first open as the session and the second as a reopen', () => {
    // The browser path: the relay dies, `openWebSocket` waits and dials again.
    // The first open is the session the door already booted; the second is a
    // socket that came back to a session with a hole in it.
    vi.useFakeTimers();
    globalThis.WebSocket = FakeSocket as unknown as typeof WebSocket;

    const statuses: string[] = [];
    let reopenings = 0;
    const opened = openSocket(
      { server: 'http://localhost:4000', token: 't', user: 'tazzina' },
      {
        onLine: () => {},
        onStatus: (status) => statuses.push(status),
        onReopen: () => {
          reopenings += 1;
        },
      },
    );

    FakeSocket.last?.onopen?.();
    expect(reopenings).toBe(0);

    FakeSocket.last?.close();
    vi.advanceTimersByTime(500);
    FakeSocket.last?.onopen?.();

    expect(statuses).toEqual(['open', 'closed', 'open']);
    expect(reopenings).toBe(1);
    opened.close();
  });
});
