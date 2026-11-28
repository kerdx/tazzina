import type { GrappaWindow, Message } from './types';
import { currentLocale, t } from './i18n';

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

export interface Conversation {
  windows: GrappaWindow[];
  messages: Message[];
  nick: string | null;
}

/** Rows a human wrote. Everything else is a membership or state change. */
const SPEECH = new Set(['privmsg', 'notice', 'action']);

/** Kinds rendered as a centred system line, with the sentence they produce. */
type Meta = Record<string, unknown>;

const SYSTEM_LINE: Record<string, (sender: string, meta: Meta) => string> = {
  join: (sender) => t('rows.join', { sender }),
  part: (sender) => t('rows.part', { sender }),
  quit: (sender) => t('rows.quit', { sender }),
  nick_change: (sender) => t('rows.nickChange', { sender }),
  kick: (sender) => t('rows.kick', { sender }),
  // The letters and their arguments are the only content a mode row has; a row
  // that says merely "changed modes" makes `+v` indistinguishable from `+b`.
  mode: (sender, meta) => {
    const modes = typeof meta.modes === 'string' ? meta.modes.trim() : '';
    const args = Array.isArray(meta.args) ? meta.args.map(String).filter(Boolean) : [];
    const said = [modes, ...args].filter(Boolean).join(' ');
    return said ? t('rows.modeSet', { sender, said }) : t('rows.modeChanged', { sender });
  },
  topic: (sender) => t('rows.topicChanged', { sender }),
  server_event: (sender) => (sender ? `${sender}` : t('rows.serverEvent')),
};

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
  const line = SYSTEM_LINE[kind];
  const isSystem = line !== undefined || (!SPEECH.has(kind) && (row.body ?? '').trim() === '');

  if (isSystem) {
    return {
      id: String(row.id),
      windowId,
      author: '',
      time: clockOf(row.server_time),
      body: line ? line(sender, row.meta ?? {}) : sender,
      kind: 'system',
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
    if (left.lastActivity === right.lastActivity) return left.name.localeCompare(right.name);
    if (left.lastActivity === '') return 1;
    if (right.lastActivity === '') return -1;
    return right.lastActivity.localeCompare(left.lastActivity);
  });

  return { windows, messages, nick };
}
