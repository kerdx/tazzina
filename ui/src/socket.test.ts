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
