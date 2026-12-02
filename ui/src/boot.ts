import type { GrappaWindow, Message, Run } from './types';
import { currentLocale } from './i18n';
import { instantOf } from './displayPrefs';
import { systemLine } from './systemLine';

export interface WireRow {
  id: number;
  network: string;
  channel: string;
  server_time: number;
  kind?: string;
  sender?: string;
  body?: string | null;
  meta?: Record<string, unknown>;
  dm_with?: string | null;
  /** The body with the codes gone, and split into runs: resolved in Rust. */
  plain?: string;
  runs?: Run[];
}

/**
 * One network as `/boot` names it: the slug every window is keyed by, and the
 * integer the wire's user-topic events speak (`query_windows_list` keys its map
 * by it). The two travel together because nothing else can turn one into the
 * other — a network with no window has no other way to be named.
 */
export interface NetworkRef {
  id: number;
  slug: string;
}

export interface Conversation {
  windows: GrappaWindow[];
  messages: Message[];
  nick: string | null;
  networks: NetworkRef[];
}

/**
 * What the `boot` door answers: `/boot` already walked.
 *
 * The walk itself — which windows exist, what kind each one is, the network id
 * that only `/boot` holds, and the order of the list — is
 * `crates/tazzina-doors/src/boot_fold.rs::with_boot`, done on the trip the cold
 * start already pays for. A `server_event` with nothing to say is not here at
 * all: nothing to draw is not a row, and that is the session's rule (`readable`,
 * beside the walk), not the screen's.
 */
export interface BootAssembly {
  nick?: string | null;
  networks?: NetworkRef[];
  /** Sorted by `lastAt`, then by name without regard to case. */
  windows?: AssembledWindow[];
  /** The rows of each window, in the order the server keeps them. */
  rows?: Record<string, WireRow[]>;
}

export interface AssembledWindow {
  id: string;
  name: string;
  network: string;
  networkId?: number;
  kind: 'channel' | 'dm' | 'server';
  /** The `server_time` of the window's newest row, when it has one. */
  lastAt?: number;
}

/** Rows a human wrote. Everything else is a membership or state change. */
const SPEECH = new Set(['privmsg', 'notice', 'action']);

/**
 * The window a network talks to itself in.
 *
 * Not a name this client invented: the shell joins the channel topic called
 * `$server` for every network (`src-tauri/src/lib.rs`), grappa keeps `$server`
 * history under that key in `/boot`, and `live.ts` routes a network's own news
 * there. A window named after the network would receive none of it.
 */
export const SERVER_WINDOW = '$server';

/**
 * Whether a row is worth drawing.
 *
 * `server_event` is how the server records what happened to the connection, and
 * the row carries the server's own host with no text at all: drawn, it puts the
 * host's name in the network's window once per connect — and a year of reconnects
 * is a wall of the same line, with the connect-time MOTD buried thousands of rows
 * behind it. A row with nothing to say is not a message; everything else, text or
 * a kind `systemLine` can read, is kept.
 */
export function readableRow(row: WireRow): boolean {
  const kind = row.kind ?? '';
  if ((row.body ?? '').trim() !== '') return true;
  if (kind === 'server_event') return false;
  return SPEECH.has(kind) || systemLine(kind, row.sender ?? '', row.meta ?? {}) !== null;
}

/** Unix seconds today; some deployments stamp milliseconds. Both work. */
export function clockOf(serverTime: number): string {
  if (!Number.isFinite(serverTime) || serverTime <= 0) return '';
  const millis = serverTime > 1e12 ? serverTime : serverTime * 1000;
  // Both languages read the clock as 24 hours here: `en-GB` keeps `09:05`
  // rather than the American `9:05 AM`, which would not fit the row.
  const tag = currentLocale() === 'en' ? 'en-GB' : 'it-IT';
  return new Date(millis).toLocaleTimeString(tag, {
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function rowToMessage(row: WireRow, windowId: string, nick: string | null): Message {
  const sender = row.sender ?? '';
  const kind = row.kind ?? '';
  const own = nick !== null && sender === nick;
  const meta = (row.meta ?? {}) as Record<string, unknown>;

  // `server_event` is where the server files its own words: the connect-time MOTD
  // arrives here, one row per line, with the server's host as `sender` and the
  // line in `body` (measured: `history '$server'` on a live grappa — the 36 rows
  // of the MOTD, sender `ergo.test`, kind `server_event`). There is no sentence to
  // compose for it: the text *is* the row. Reading it through `systemLine` put the
  // host's name on screen once per MOTD line and threw the words away, which is
  // why the window looked like a wall of `ruby.azzurra.chat` and never showed a
  // MOTD.
  if (kind === 'server_event' && (row.body ?? '').trim() !== '') {
    return {
      id: String(row.id),
      windowId,
      author: '',
      time: clockOf(row.server_time),
      at: instantOf(row.server_time),
      body: row.body ?? '',
      kind: 'system',
      wire: kind,
    };
  }

  const line = systemLine(kind, sender, meta);
  const isSystem = line !== null || (!SPEECH.has(kind) && (row.body ?? '').trim() === '');

  if (isSystem) {
    return {
      id: String(row.id),
      windowId,
      author: '',
      time: clockOf(row.server_time),
      at: instantOf(row.server_time),
      body: line ?? sender,
      kind: 'system',
      // The sentence above is a snapshot in the language of this moment. The
      // event it came from is what `MessageList` re-reads when the reader
      // switches language; a bare sender has nothing to re-read.
      ...(line !== null ? { event: { kind, sender, meta } } : {}),
    };
  }

  return {
    id: String(row.id),
    windowId,
    author: sender,
    time: clockOf(row.server_time),
    at: instantOf(row.server_time),
    body: row.body ?? '',
    // Both come from the fold (`tazzina_doors::with_mirc`): the webview draws the
    // runs and copies the plain text, and never parses a control code itself.
    ...(row.plain === undefined ? {} : { plain: row.plain }),
    ...(row.runs === undefined ? {} : { runs: row.runs }),
    own,
    // An unknown kind with text is shown as text: dropping it would hide a
    // message because this build had not heard of its spelling yet.
    kind: 'message',
    // The wire's own word travels with the row. A notice is not something somebody
    // in the channel said — the server says it, or a client answers with it — and
    // `MessageList` draws it as a line instead of a bubble.
    ...(kind !== '' && kind !== 'privmsg' ? { wire: kind } : {}),
  };
}

/**
 * The assembled `/boot` → the conversation list and the threads behind it.
 *
 * Shaping only: every decision (which windows, their order, which rows) came
 * back from `with_boot`. What is written here is what only this machine can say —
 * the clock of each row in the reader's locale (`clockOf`) and the sentence of a
 * system row in their language (`systemLine`, inside `rowToMessage`).
 */
export function conversationFrom(assembly: BootAssembly): Conversation {
  const nick = assembly.nick ?? null;
  const windows: GrappaWindow[] = (assembly.windows ?? []).map((window) => ({
    id: window.id,
    name: window.name,
    network: window.network,
    ...(window.networkId === undefined ? {} : { networkId: window.networkId }),
    kind: window.kind,
    // No unread count and no member is invented here: they are `/me`'s and the
    // roster's, and a badge on a window nobody has read is a lie with a colour.
    unread: 0,
    mention: false,
    muted: false,
    e2e: false,
    presence: null,
    lastActivity: window.lastAt === undefined ? '' : clockOf(window.lastAt),
    ...(window.lastAt === undefined ? {} : { lastAt: window.lastAt }),
    members: [],
  }));

  const messages: Message[] = [];
  for (const [windowId, rows] of Object.entries(assembly.rows ?? {})) {
    for (const row of rows) if (readableRow(row)) messages.push(rowToMessage(row, windowId, nick));
  }

  return { windows, messages, nick, networks: (assembly.networks ?? []) as NetworkRef[] };
}
