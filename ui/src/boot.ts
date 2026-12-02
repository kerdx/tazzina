import type { GrappaWindow, Message } from './types';
import { phrase, phrased } from './phrased';
import { clockOf } from './displayPrefs';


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
