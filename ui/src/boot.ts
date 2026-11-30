import type { GrappaWindow, Message } from './types';
import { currentLocale } from './i18n';
import { systemLine } from './systemLine';

/**
 * The `/boot` payload, spelled as the server's generated types spell it
 * (`BootJSONBootJson`, `NetworksWireChannelJson`, `ScrollbackWireT` in
 * grappa's `cicchetto/src/lib/wireTypes.ts`). Field names are not a guess:
 * that file is generated from the Elixir wire modules.
 */
export interface WireChannel {
  name: string;
  joined?: boolean;
  source?: string | null;
}

export interface WireNetwork {
  /** Present on `/boot`; the REST paths use `slug`, the WS verbs this. */
  id?: number;
  slug: string;
  nick?: string;
  connection_state?: string | null;
  connection?: { server?: string; port?: number; tls?: boolean; registered?: boolean } | null;
}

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
}

export interface WireBoot {
  networks?: WireNetwork[] | WireNetwork | null;
  channels?: Record<string, WireChannel[]> | null;
  heads?: Record<string, Record<string, WireRow[]>> | null;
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

/** Rows a human wrote. Everything else is a membership or state change. */
const SPEECH = new Set(['privmsg', 'notice', 'action']);

const isWindowName = (name: string) => /^[#&]/.test(name);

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

function networkList(boot: WireBoot): WireNetwork[] {
  const networks = boot.networks;
  if (!networks) return [];
  return Array.isArray(networks) ? networks : [networks];
}

export function rowToMessage(row: WireRow, windowId: string, nick: string | null): Message {
  const sender = row.sender ?? '';
  const kind = row.kind ?? '';
  const own = nick !== null && sender === nick;
  const meta = (row.meta ?? {}) as Record<string, unknown>;
  const line = systemLine(kind, sender, meta);
  const isSystem = line !== null || (!SPEECH.has(kind) && (row.body ?? '').trim() === '');

  if (isSystem) {
    return {
      id: String(row.id),
      windowId,
      author: '',
      time: clockOf(row.server_time),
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
    body: row.body ?? '',
    own,
    // An unknown kind with text is shown as text: dropping it would hide a
    // message because this build had not heard of its spelling yet.
    kind: 'message',
  };
}

/**
 * `/boot` → the conversation list and the threads behind it.
 *
 * Deliberately total: a payload missing `heads`, or a channel with no history,
 * yields a window with an empty thread rather than an exception. Unread counts
 * and read cursors are not here — they are `/me`'s job, and inventing them
 * would put a badge on a window nobody has read.
 */
export function conversationsFromBoot(boot: WireBoot): Conversation {
  const networks = networkList(boot);
  const nick = networks.find((network) => network.nick)?.nick ?? null;
  const channels = boot.channels ?? {};
  const heads = boot.heads ?? {};

  const slugs = Array.from(
    new Set([...networks.map((n) => n.slug), ...Object.keys(channels), ...Object.keys(heads)]),
  );

  const windows: GrappaWindow[] = [];
  const messages: Message[] = [];
  const refs: NetworkRef[] = [];
  for (const network of networks) {
    if (typeof network.id === 'number') refs.push({ id: network.id, slug: network.slug });
  }

  for (const slug of slugs) {
    const network = networks.find((entry) => entry.slug === slug);
    const declared = channels[slug] ?? [];
    const history = heads[slug] ?? {};
    const names = new Set<string>(declared.map((channel) => channel.name));

    // A DM has no channel entry: it exists because it has history.
    for (const target of Object.keys(history)) {
      if (!isWindowName(target) && !names.has(target)) names.add(target);
    }

    for (const name of names) {
      const id = `${slug}/${name}`;
      const rows = history[name] ?? [];
      const last = rows[rows.length - 1];
      const isChannel = isWindowName(name);

      windows.push({
        id,
        name,
        network: slug,
        ...(network?.id === undefined ? {} : { networkId: network.id }),
        kind: isChannel ? 'channel' : 'dm',
        unread: 0,
        mention: false,
        muted: false,
        e2e: false,
        presence: null,
        lastActivity: last ? clockOf(last.server_time) : '',
        ...(last ? { lastAt: last.server_time } : {}),
        members: [],
      });

      for (const row of rows) messages.push(rowToMessage(row, id, nick));
    }

  }

  windows.sort((left, right) => {
    // §4.6: the order is `lastAt` (the row's `server_time`), never the printed
    // clock — 23:59 yesterday must not outrank 00:01 today, which a sort on
    // the printed `HH:MM` cannot even see. The tie-break matches
    // `settings.ts::orderWindows`.
    const at = (right.lastAt ?? 0) - (left.lastAt ?? 0);
    return at !== 0 ? at : left.name.localeCompare(right.name, 'it', { sensitivity: 'base' });
  });

  return { windows, messages, nick, networks: refs };
}
