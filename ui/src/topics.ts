import type { GrappaWindow } from './types';

/**
 * What a channel's topic was the last time the wire said it.
 *
 * `/boot` carries no topics and the API has no door to ask for one: a client
 * only learns a topic when the server pushes `topic_changed` (or a `topic` row
 * on the channel). That means a reload starts with nothing, and a channel that
 * is quiet shows no topic even though everybody else is looking at one.
 *
 * So the last answer is kept, per server, network and channel — the same habit
 * as a scrollback, and labelled in the UI as what it is: what the server said,
 * and when.
 */
export interface Topic {
  text: string;
  /** The nick the server named, without its `nick!user@host` tail. */
  by?: string;
  /** `set_at`, as the server spelled it. */
  at?: string;
}

/** server → `network/channel` → the last topic the wire carried. */
export type TopicBook = Record<string, Record<string, Topic>>;

/** Enough for a large account, small enough to stay a rounding error. */
const LIMIT = 400;

export const TOPIC_KEY = 'tazzina.topics';

/** IRC compares channel names without case, so the book does too. */
export function topicKey(network: string, channel: string): string {
  return `${network}/${channel.toLowerCase()}`;
}

export function nickOf(setBy: unknown): string | undefined {
  if (typeof setBy !== 'string' || setBy === '') return undefined;
  return setBy.split('!')[0];
}

/** Whatever is in storage, or an empty book: a cache is never worth a crash. */
export function parseBook(raw: string | null): TopicBook {
  if (raw === null || raw === '') return {};
  try {
    const value: unknown = JSON.parse(raw);
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};
    const book: TopicBook = {};
    for (const [server, entries] of Object.entries(value as Record<string, unknown>)) {
      if (typeof entries !== 'object' || entries === null || Array.isArray(entries)) continue;
      const kept: Record<string, Topic> = {};
      for (const [key, topic] of Object.entries(entries as Record<string, unknown>)) {
        if (typeof topic !== 'object' || topic === null) continue;
        const { text, by, at } = topic as Record<string, unknown>;
        if (typeof text !== 'string') continue;
        kept[key] = {
          text,
          ...(typeof by === 'string' ? { by } : {}),
          ...(typeof at === 'string' ? { at } : {}),
        };
      }
      book[server] = kept;
    }
    return book;
  } catch {
    return {};
  }
}

/**
 * The book with one topic written, and the oldest entries dropped.
 *
 * Immutable on purpose: the caller holds the book in a ref and swaps it, so a
 * frame that changes nothing writes nothing.
 */
export function withTopic(book: TopicBook, server: string, network: string, channel: string, topic: Topic): TopicBook {
  const key = topicKey(network, channel);
  const entries = { ...(book[server] ?? {}) };
  const previous = entries[key];
  if (
    previous &&
    previous.text === topic.text &&
    previous.by === topic.by &&
    previous.at === topic.at
  ) {
    return book;
  }
  entries[key] = topic;
  const keys = Object.keys(entries);
  const pruned: Record<string, Topic> =
    keys.length <= LIMIT
      ? entries
      : Object.fromEntries(keys.slice(keys.length - LIMIT).map((name) => [name, entries[name]]));
  return { ...book, [server]: pruned };
}

/**
 * Would a second `phx_join` be the only way to hear this window's topic?
 *
 * `undefined` is «nobody has said yet»; `''` is the server saying «no topic»,
 * which is an answer and must not be asked again. Only channels carry topics: a
 * DM's join reply never has one.
 *
 * Re-joining is what makes this worth asking: measured on grappa 1.7.0, a second
 * `phx_join` on a topic the socket already holds is answered `ok` and re-sends
 * the whole cold snapshot — `topic_changed` with `{text, set_by, set_at}`,
 * `members_seeded`, `joined` — so a snapshot lost in the connect-time burst can
 * be asked for again without a single HTTP request.
 */
export function needsTopicAsk(window: GrappaWindow | undefined): boolean {
  return window !== undefined && window.kind === 'channel' && window.topic === undefined;
}

export function knownTopic(book: TopicBook, server: string, network: string, channel: string): Topic | undefined {
  return book[server]?.[topicKey(network, channel)];
}

/**
 * Windows with what the book remembers, where the wire has said nothing.
 *
 * A topic the wire *did* carry wins, empty string included: `''` means «the
 * server says there is no topic», which is not the same fact as «nobody has
 * told me yet».
 */
export function withKnownTopics(
  windows: GrappaWindow[],
  server: string,
  book: TopicBook,
): GrappaWindow[] {
  let changed = false;
  const next = windows.map((window) => {
    if (window.kind !== 'channel' || window.topic !== undefined) return window;
    const remembered = knownTopic(book, server, window.network, window.name);
    if (!remembered) return window;
    changed = true;
    return {
      ...window,
      topic: remembered.text,
      ...(remembered.by === undefined ? {} : { topicBy: remembered.by }),
      ...(remembered.at === undefined ? {} : { topicAt: remembered.at }),
    };
  });
  return changed ? next : windows;
}

/** Which windows carry a topic the book does not already have. */
export function topicsToRemember(
  windows: GrappaWindow[],
  server: string,
  book: TopicBook,
): { network: string; channel: string; topic: Topic }[] {
  const missed: { network: string; channel: string; topic: Topic }[] = [];
  for (const window of windows) {
    if (window.kind !== 'channel' || window.topic === undefined) continue;
    const topic: Topic = {
      text: window.topic,
      ...(window.topicBy === undefined ? {} : { by: window.topicBy }),
      ...(window.topicAt === undefined ? {} : { at: window.topicAt }),
    };
    const previous = knownTopic(book, server, window.network, window.name);
    if (
      previous &&
      previous.text === topic.text &&
      previous.by === topic.by &&
      previous.at === topic.at
    ) {
      continue;
    }
    missed.push({ network: window.network, channel: window.name, topic });
  }
  return missed;
}
