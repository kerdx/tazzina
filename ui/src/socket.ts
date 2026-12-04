/**
 * The socket, as the UI sees it: one subscription, two transports.
 *
 * - **In the browser** the dev shell's relay does the network work and the
 *   webview speaks a `WebSocket` to it (`/dev/socket`).
 * - **In Tauri** the network is Rust, as it must be (grappa sends no CORS
 *   headers, and a `tauri://` origin cannot open a plain socket). The frames
 *   arrive through a `tauri::ipc::Channel`, which is the same JSON line per
 *   frame the relay produces — so `live.ts` has one input, not two.
 *
 * The channel protocol is three lines (`__TAURI_CHANNEL_MARKER__`, an id from
 * `transformCallback`, `__CHANNEL__:<id>`): importing `@tauri-apps/api` for that
 * would put 30 kB in a bundle for a webview that is never a browser.
 */

export interface Connection {
  /**
   * One line to the socket. `false` means there is no open socket to write to,
   * so the caller can say so instead of pretending the verb was sent.
   */
  send: (line: string) => boolean;
  close: () => void;
}

export type Status = 'open' | 'closed' | 'error';

export interface Target {
  server: string;
  token: string;
  user: string;
}

export interface Handlers {
  onLine: (line: unknown) => void;
  onStatus?: (status: Status) => void;
  /**
   * The socket opened **again** in the same session: it had opened once, went
   * away, and is back. The session now has a hole in it that only `/boot` can
   * fill, so the caller is told once per return and never at the first open.
   */
  onReopen?: () => void;
}

interface Internals {
  invoke?: (command: string, args?: Record<string, unknown>) => Promise<unknown>;
  transformCallback?: (callback: (data: unknown) => void, once?: boolean) => number;
}

function internals(): Internals | null {
  if (typeof window === 'undefined') return null;
  const found = (window as unknown as { __TAURI_INTERNALS__?: Internals }).__TAURI_INTERNALS__;
  return found?.invoke && found.transformCallback ? found : null;
}

/** The relay's URL: same origin as the page, token and account in the query. */
export function relayUrl(server: string, token: string, user: string): string {
  const origin =
    typeof window === 'undefined' ? 'ws://127.0.0.1:4173' : window.location.origin.replace(/^http/, 'ws');
  const query = new URLSearchParams({ server, token, user });
  return `${origin}/dev/socket?${query.toString()}`;
}

/** Backoff that doubles to 15 s: a dropped socket is a normal Tuesday on a phone. */
function openWebSocket(url: string, handlers: Handlers): Connection {
  let closed = false;
  let opened = false;
  let retry: ReturnType<typeof setTimeout> | null = null;
  let backoff = 500;
  let socket: WebSocket | null = null;

  const connect = () => {
    socket = new WebSocket(url);
    socket.onopen = () => {
      backoff = 500;
      handlers.onStatus?.('open');
      if (opened) handlers.onReopen?.();
      opened = true;
    };
    socket.onmessage = (event) => {
      try {
        const value: unknown = JSON.parse(event.data);
        // The relay speaks one frame per message today; an array is accepted so
        // the two transports keep one protocol, not two, the day it batches.
        if (Array.isArray(value)) {
          for (const frame of value) handlers.onLine(frame);
          return;
        }
        handlers.onLine(value);
      } catch {
        // A line that is not JSON is the relay's problem, never the reducer's.
      }
    };
    socket.onclose = () => {
      handlers.onStatus?.('closed');
      if (closed) return;
      retry = setTimeout(connect, backoff);
      backoff = Math.min(backoff * 2, 15_000);
    };
    socket.onerror = () => handlers.onStatus?.('error');
  };

  connect();
  return {
    send: (line) => {
      // A socket that is still opening has no buffer worth trusting: the relay
      // would take a verb before it joined any topic.
      if (socket === null || socket.readyState !== WebSocket.OPEN) return false;
      socket.send(line);
      return true;
    },
    close: () => {
      closed = true;
      if (retry) clearTimeout(retry);
      socket?.close();
    },
  };
}

function openIpc(target: Target, handlers: Handlers, api: Required<Internals>): Connection {
  // The shell re-dials on its own (the socket lives in Rust, and a channel
  // protocol run in the webview could not survive a `tauri://` page reload). It
  // says `{"type":"reopened"}` when a socket it had already opened is back, and
  // `{"type":"closed"}` when a run ends under a live session — the mirror of
  // the browser socket's `onclose`. Both are transport facts, not frames, so
  // they stop here — in `route`, with the frames.
  let up = false;
  const route = (frame: unknown) => {
    const type = (frame as { type?: unknown } | null)?.type;
    if (type === 'reopened') {
      up = true;
      handlers.onStatus?.('open');
      handlers.onReopen?.();
      return;
    }
    if (type === 'closed') {
      up = false;
      handlers.onStatus?.('closed');
      return;
    }
    handlers.onLine(frame);
  };
  const id = api.transformCallback((line) => {
    // The shell's channel does not deliver the frame as it is: `Channel<String>`
    // sends `line.to_string()`, and the bridge hands the callback either that
    // JSON string or an envelope `{index, message}` whose `message` is the same
    // string (measured in a real webview: `keys=message,index`). The browser's
    // socket delivers the same string as `event.data`. All three shapes are
    // unwrapped here, so the reducer always gets the frame object.
    let value: unknown = line;
    try {
      if (typeof value === 'string') {
        value = JSON.parse(value);
      } else if (value && typeof value === 'object') {
        const envelope = value as { message?: unknown; payload?: unknown };
        if (typeof envelope.message === 'string' && envelope.payload === undefined) {
          value = JSON.parse(envelope.message);
        }
      }
    } catch {
      return;
    }
    // The shell batches frames that were already buffered in one crossing, so
    // the webview wakes once per wakeup instead of once per frame: an array is
    // many frames, anything else is one.
    if (Array.isArray(value)) {
      value.forEach(route);
      return;
    }
    route(value);
  });
  const channel = {
    __TAURI_CHANNEL_MARKER__: true,
    id,
    toJSON: () => `__CHANNEL__:${id}`,
  };

  // The shell re-dials only a socket it has already opened: the first dial is
  // this side's, and when it fails `socket_start` returns an error and the Rust
  // supervisor was never spawned. A session that logged in on a bad minute then
  // stays deaf for as long as the window is open, with nothing on screen saying
  // so — no messages, no members, no topic. So the first dial is retried here,
  // with the same doubling backoff the browser path uses.
  let closed = false;
  let opened = false;
  let retry: ReturnType<typeof setTimeout> | null = null;
  let backoff = 500;

  const connect = () => {
    void api
      .invoke('socket_start', { ...target, on_line: channel })
      .then(() => {
        backoff = 500;
        up = true;
        handlers.onStatus?.('open');
        if (opened) handlers.onReopen?.();
        opened = true;
      })
      .catch(() => {
        handlers.onStatus?.('error');
        if (closed) return;
        retry = setTimeout(connect, backoff);
        backoff = Math.min(backoff * 2, 15_000);
      });
  };
  connect();

  return {
    send: (line) => {
      let value: unknown;
      try {
        value = JSON.parse(line);
      } catch {
        return false;
      }
      // `false` is the contract: no open socket, no pretend send — a verb
      // sent into a down shell is answered «il socket si è chiuso» into
      // nowhere, and the reader would believe it was sent.
      if (!up) return false;
      // Four control lines, four commands: a verb is a push on the user topic,
      // an `open` is a subscription to a window that did not exist at connect
      // time, and `watchlist` and `userhost` are the two pushes that answer — for
      // both, the `ref` is the caller's, because the reply has to come back to
      // the caller that is waiting for it.
      const control = value as {
        type?: string;
        network?: string;
        window?: string;
        action?: string;
        pattern?: string;
        network_id?: number;
        nick?: string;
        ref?: string;
      };
      const command =
        control.type === 'open'
          ? api.invoke('open', { network: control.network, window: control.window })
          : control.type === 'leave'
            ? api.invoke('leave', { network: control.network, window: control.window })
            : control.type === 'watchlist'
            ? api.invoke('watchlist_push', {
                action: control.action,
                pattern: control.pattern ?? null,
                reference: control.ref,
              })
            : control.type === 'userhost'
              ? api.invoke('userhost_ask', {
                  network_id: control.network_id,
                  nick: control.nick,
                  reference: control.ref,
                })
              : api.invoke('verb', { value });
      void command.catch(() => handlers.onStatus?.('error'));
      return true;
    },
    close: () => {
      closed = true;
      up = false;
      if (retry) clearTimeout(retry);
      void api.invoke('socket_stop');
    },
  };
}

export function openSocket(target: Target, handlers: Handlers): Connection {
  const api = internals();
  if (api) return openIpc(target, handlers, api as Required<Internals>);
  return openWebSocket(relayUrl(target.server, target.token, target.user), handlers);
}
