/**
 * The live half: one socket, one reducer.
 *
 * The webview never speaks Phoenix. `tazzina-serve` owns the framing, joins the
 * user topic plus every channel topic (messages arrive only on the channel
 * topic) and relays each frame as one JSON line. On this side a frame becomes
 * either a row in a window or a change to its member list — and that mapping is
 * a pure function, so it is testable without a browser or a server.
 */
import { clockOf, rowToMessage } from './boot';
import type { WireRow } from './boot';
import type { GrappaWindow, Member, Message } from './types';

export interface LiveLine {
  type: 'ready' | 'frame' | 'reply' | 'error';
  topic?: string;
  event?: string;
  payload?: unknown;
  message?: string;
}

/** The prefix order a grappa network advertises, most senior first. */
export const RANKS = ['~', '&', '@', '%', '+'] as const;

export function prefixOf(modes: string[] | undefined): string {
  for (const rank of RANKS) if (modes?.includes(rank)) return rank;
  return '';
}

/** `{nick, modes: ["@"]}` → `{nick, mode: "@"}`, dropping a nick twice named. */
export function membersFrom(list: { nick: string; modes?: string[] }[]): Member[] {
  const seen = new Map<string, Member>();
  for (const row of list) {
    if (!row?.nick) continue;
    seen.set(row.nick, { nick: row.nick, mode: prefixOf(row.modes) });
  }
  return [...seen.values()];
}

export function socketUrl(server: string, token: string, user: string): string {
  const origin =
    typeof window === 'undefined' ? 'ws://127.0.0.1:4173' : window.location.origin.replace(/^http/, 'ws');
  const query = new URLSearchParams({ server, token, user });
  return `${origin}/dev/socket?${query.toString()}`;
}

export interface Applied {
  windows: GrappaWindow[];
  /** A row to append, when the frame was traffic rather than state. */
  row: Message | null;
  changed: boolean;
}

const untouched = (windows: GrappaWindow[]): Applied => ({ windows, row: null, changed: false });

/**
 * One relayed JSON line → the windows it changes.
 *
 * A `:mode` row is the authority on who holds which prefix: `meta.member_modes`
 * carries the *resulting* sigils per nick, so `/halfop alice` is applied from the
 * server's answer and never guessed from the letters we asked for.
 */
export function applyLive(
  line: LiveLine,
  windows: GrappaWindow[],
  nick: string | null,
): Applied {
  if (line.type === 'error') return untouched(windows);
  const payload = line.payload as Record<string, unknown> | undefined;
  if (!payload || payload.kind !== 'message') return untouched(windows);

  const row = payload.message as WireRow | undefined;
  if (!row?.channel) return untouched(windows);

  const at = windows.findIndex(
    (window) => window.name === row.channel && (!row.network || window.network === row.network),
  );
  if (at < 0) return untouched(windows);

  const target = windows[at];
  const next = { ...target };
  let changed = false;
  let appended: Message | null = null;
  const meta = (row.meta ?? {}) as {
    args?: string[];
    member_modes?: Record<string, string[]>;
    modes?: string;
  };

  switch (row.kind) {
    case 'privmsg':
    case 'action': {
      appended = rowToMessage(row, target.id, nick);
      next.lastActivity = clockOf(row.server_time ?? Date.now());
      changed = true;
      break;
    }
    case 'join': {
      const who = row.sender;
      if (who && !target.members.some((member) => member.nick === who)) {
        next.members = [...target.members, { nick: who, mode: prefixOf(meta.modes ? [meta.modes] : []) }];
        changed = true;
      }
      break;
    }
    case 'part':
    case 'quit': {
      const who = meta.args?.[0] ?? row.sender;
      if (who && target.members.some((member) => member.nick === who)) {
        next.members = target.members.filter((member) => member.nick !== who);
        changed = true;
      }
      break;
    }
    case 'kick': {
      const who = meta.args?.[0];
      if (who && target.members.some((member) => member.nick === who)) {
        next.members = target.members.filter((member) => member.nick !== who);
        changed = true;
      }
      break;
    }
    case 'nick': {
      const who = row.sender;
      const to = meta.args?.[0];
      if (who && to) {
        next.members = target.members.map((member) =>
          member.nick === who ? { ...member, nick: to } : member,
        );
        changed = true;
      }
      break;
    }
    case 'mode': {
      // The server says what a member holds *now*; taking the requested letters
      // instead would put a `@` on a nick the ircd refused.
      const became = meta.member_modes ?? {};
      if (Object.keys(became).length > 0) {
        const listed = new Set(Object.keys(became));
        next.members = [
          ...target.members.map((member) =>
            listed.has(member.nick) ? { ...member, mode: prefixOf(became[member.nick]) } : member,
          ),
          // A mode row can name somebody the seeded list did not have.
          ...Object.keys(became)
            .filter((who) => !target.members.some((member) => member.nick === who))
            .map((who) => ({ nick: who, mode: prefixOf(became[who]) })),
        ];
        changed = true;
      }
      break;
    }
    case 'topic': {
      next.topic = row.body ?? '';
      changed = true;
      break;
    }
    default:
      break;
  }

  if (!changed) return untouched(windows);
  const copy = windows.slice();
  copy[at] = next;
  return { windows: copy, row: appended, changed: true };
}

/** A live connection: write a control line, or end the session. */
export interface Live {
  /**
   * One line to the relay. `false` means the socket is between reconnects, so
   * the caller can say so instead of pretending the verb was sent.
   */
  send: (data: string) => boolean;
  close: () => void;
}

/**
 * The socket, as a subscription. Returns the handle the caller owns the lifetime
 * with (a session, or unmount).
 */
export function openLive(
  url: string,
  handlers: {
    onLine: (line: LiveLine) => void;
    onStatus?: (status: 'open' | 'closed' | 'error') => void;
  },
): Live {
  let closed = false;
  let retry: ReturnType<typeof setTimeout> | null = null;
  let backoff = 500;
  let socket: WebSocket | null = null;

  const connect = () => {
    socket = new WebSocket(url);
    socket.onopen = () => {
      backoff = 500;
      handlers.onStatus?.('open');
    };
    socket.onmessage = (event) => {
      try {
        handlers.onLine(JSON.parse(event.data) as LiveLine);
      } catch {
        // A line that is not JSON is the relay's problem, never the reducer's.
      }
    };
    socket.onclose = () => {
      handlers.onStatus?.('closed');
      if (closed) return;
      // Reconnect with a backoff that doubles to 15 s: a dropped socket is a
      // normal Tuesday on a phone, and a hot loop is not.
      retry = setTimeout(connect, backoff);
      backoff = Math.min(backoff * 2, 15_000);
    };
    socket.onerror = () => handlers.onStatus?.('error');
  };

  connect();
  return {
    send: (data) => {
      // A socket that is still opening has no buffer worth trusting: the relay
      // would take a verb before it joined any topic.
      if (socket === null || socket.readyState !== WebSocket.OPEN) return false;
      socket.send(data);
      return true;
    },
    close: () => {
      closed = true;
      if (retry) clearTimeout(retry);
      socket?.close();
    },
  };
}
