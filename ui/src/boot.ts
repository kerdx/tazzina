import type { GrappaWindow, Message, Run } from './types';
import { phrase, phrased } from './phrased';
import { clockOf, instantOf } from './displayPrefs';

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
  /**
   * Every row the reader has, shaped by the fold — `state::row_to_message`, the same
   * function the socket path uses — in the order the server keeps them per window.
   *
   * A row arrives with its `event` and, when the server's words *are* the row, its
   * `body`; the sentence and the clock are written by `phrased` at render, in the
   * reader's language and locale.
   */
  messages?: Message[];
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

/**
 * The window a network talks to itself in.
 *
 * Not a name this client invented: the shell joins the channel topic called
 * `$server` for every network (`src-tauri/src/lib.rs`), grappa keeps `$server`
 * history under that key in `/boot`, and `live.ts` routes a network's own news
 * there. A window named after the network would receive none of it.
 */
export const SERVER_WINDOW = '$server';

/** Rows a human wrote. Everything else is a membership or state change. */
const SPEECH = new Set(['privmsg', 'notice', 'action']);

/** The name of a window from its id: `azzurra/#tazzina` is `#tazzina`. */
export function nameOf(windowId: string): string {
  return windowId.slice(windowId.indexOf('/') + 1);
}

/**
 * A wire row shaped for a thread, or `null` when it has nothing to say.
 *
 * `/boot` does not come through here any more: the fold shapes its rows
 * (`state::row_to_message`) and this machine writes the sentence. Two doors still
 * answer with the server's own rows — the history page and the echo of a send — and
 * shaping them needs the session's nick, which only the fold holds. Until those two
 * answer messages, this is that half, and it mirrors `state::row_to_message` line for
 * line: if the two ever disagree, this function is the one that is wrong.
 */
export function rowMessage(
  row: WireRow,
  windowId: string,
  nick: string | null,
): Message | null {
  const kind = row.kind ?? '';
  const sender = row.sender ?? '';
  const body = row.body ?? '';
  const base = { id: String(row.id), windowId, at: instantOf(row.server_time) };

  // `server_event` is where the server files its own words: there is no sentence to
  // compose, the text *is* the row (measured: `history '$server'` on a live grappa —
  // the 36 rows of the MOTD, sender `ergo.test`, kind `server_event`).
  if (kind === 'server_event' && body.trim() !== '') {
    return { ...base, author: '', time: '', body, kind: 'system', wire: kind };
  }
  if (!SPEECH.has(kind) && body.trim() === '') {
    // A `server_event` with no text is the host's name once per reconnect: nothing to
    // draw, and the fold drops it before it is ever a row.
    if (kind === 'server_event') return null;
    const event = { kind, sender, meta: (row.meta ?? {}) as Record<string, unknown> };
    // The catalogue is the only thing that can say whether an empty body has a
    // sentence: a row with nothing to draw is not a row.
    if (phrase(event) === null) return null;
    return phrased({ ...base, author: '', time: '', body: '', kind: 'system', event });
  }
  return {
    ...base,
    author: sender,
    time: '',
    body,
    own: nick !== null && sender === nick,
    kind: 'message',
    // An empty kind is not a wire word worth carrying.
    ...(kind !== '' && kind !== 'privmsg' ? { wire: kind } : {}),
    // Both come from the fold (`tazzina_doors::with_mirc`): the webview draws the runs
    // and copies the plain text, and never parses a control code itself.
    ...(row.plain === undefined ? {} : { plain: row.plain }),
    ...(row.runs === undefined ? {} : { runs: row.runs }),
  };
}

/**
 * The assembled `/boot` → the conversation list and the threads behind it.
 *
 * Shaping only: every decision (which windows, their order, which rows, and the shape
 * of each row) came back from `with_boot`. What is written here is the half the
 * catalogue owns — the sentence of a system row and the clock of every row, in the
 * reader's language and locale — and the one rule that needs that catalogue: a row
 * with an empty body and an event nobody can phrase is not a row.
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
  for (const row of assembly.messages ?? []) {
    const name = row.windowId.slice(row.windowId.indexOf('/') + 1);
    const said = row.body === '' ? phrase(row.event, name) : null;
    // Nothing to draw is not a row: `server_event` with no text never reaches here (the
    // fold drops it), and an empty body whose kind the catalogue cannot phrase is the
    // same silence wearing another name.
    if (row.body === '' && row.event !== undefined && said === null) continue;
    messages.push(phrased(row, name));
  }

  return { windows, messages, nick, networks: (assembly.networks ?? []) as NetworkRef[] };
}
