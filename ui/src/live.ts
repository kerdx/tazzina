/**
 * The live half: one socket, one reducer.
 *
 * The webview never speaks Phoenix. `tazzina-serve` owns the framing, joins the
 * user topic plus every channel topic (messages arrive only on the channel
 * topic) and relays each frame as one JSON line. On this side a frame becomes
 * either a row in a window or a change to its member list — and that mapping is
 * a pure function, so it is testable without a browser or a server.
 */
import { clockOf, readableRow, rowToMessage, SERVER_WINDOW } from './boot';
import { phrased } from './phrased';
import { t } from './i18n';
import type { NetworkRef, WireRow } from './boot';
import type { GrappaWindow, Member, Message, Room, WindowState } from './types';
import { nickOf } from './topics';
import { DEFAULT_RANKS, foldIsupport, ranksOf } from './isupport';
import { bundleOf, factsOf } from './serverFacts';
import type { Bundle, ServerFacts } from './serverFacts';
import { scanOf } from './directoryScan';
import type { Scan } from './directoryScan';
import { pushOf } from './settingsPush';
import type { SettingsPush } from './settingsPush';
import { severityOf } from './severity';
import { arrivingOf, droppedOf, lostOf } from './e2eTraffic';
import type { Arriving, Lost } from './e2eTraffic';
import { progressLine, resultLine } from './recover';
import { settle } from './thread';

export interface LiveLine {
  type: 'ready' | 'frame' | 'reply' | 'error' | 'applied';
  topic?: string;
  event?: string;
  payload?: unknown;
  message?: string;
  /** A frame already folded by the Rust session (`core::state`), taken as it is. */
  applied?: RustApplied;
}

/**
 * The fold's answer, as Rust writes it (`tazzina_core::window::Applied`).
 *
 * The two shapes are one shape: same window list, same row, same digests — except
 * that Rust keeps the digest under a tagged `frame` instead of spreading it over
 * twenty optional fields, and that its rows carry an `event` and an empty body
 * (the sentence is i18n and the clock is the reader's). `adopt` puts both back.
 */
export interface RustFrame {
  kind: string;
  [field: string]: unknown;
}

export interface RustApplied {
  windows?: GrappaWindow[];
  row?: Message;
  rows?: Message[];
  changed?: boolean;
  severed?: boolean;
  badge?: number;
  counts?: boolean;
  ownNick?: { networkId?: number; nick: string };
  networkState?: Applied['networkState'];
  progress?: Applied['progress'];
  networksChanged?: boolean;
  archiveChanged?: Applied['archiveChanged'];
  keepNick?: Applied['keepNick'];
  watch?: Record<string, unknown>;
  dcc?: Record<string, unknown>;
  opened?: { network: string; window: string };
  frame?: RustFrame;
}

/** The prefix order a grappa network advertises, most senior first. */
export const RANKS = DEFAULT_RANKS;

/**
 * The five frames that say a channel exists, and are therefore the only ones
 * allowed to create a window. Everything else is a fact *about* a window, and a
 * fact with nothing to be about is dropped rather than turned into an empty row.
 */
const WINDOW_STATES = new Set([
  'window_pending',
  'window_invited',
  'joined',
  'join_failed',
  'kicked',
]);

/**
 * The most senior sigil in `modes`, by the network's own order when it has one.
 *
 * A member's modes arrive as sigils the server already resolved (`@`, `~`), so
 * the only question is which of several wins: that is rank, and rank is the
 * network's to say. Before the 005 it is [`RANKS`], wide enough to place a
 * founder, and a network that advertises a narrower set narrows this with it.
 */
export function prefixOf(modes: string[] | undefined, ranks: readonly string[] = RANKS): string {
  for (const rank of ranks) if (modes?.includes(rank)) return rank;
  return '';
}

/** `{nick, modes: ["@"]}` → `{nick, mode: "@"}`, dropping a nick twice named. */
export function membersFrom(
  list: { nick: string; modes?: string[] }[],
  ranks: readonly string[] = RANKS,
): Member[] {
  const seen = new Map<string, Member>();
  for (const row of list) {
    if (!row?.nick) continue;
    seen.set(row.nick, { nick: row.nick, mode: prefixOf(row.modes, ranks) });
  }
  return [...seen.values()];
}

/**
 * The four counters and the rank, folded onto a window as `WindowCounts.t()`.
 *
 * One shape, two carriers: the `window_counts` event (pushed per message, after
 * the server coalesces a burst) and the **join reply** of a channel topic, which
 * carries the same snapshot for free at subscribe time. Same reader, so the two
 * can never disagree about what a count is.
 */
export function foldCounts(counters: Record<string, unknown>): Partial<GrappaWindow> {
  const mentions = Number(counters.mentions ?? 0);
  return {
    unread: Number(counters.messages ?? 0),
    mentions,
    mention: mentions > 0,
    severity: severityOf(counters.severity),
  };
}

export interface Applied {
  windows: GrappaWindow[];
  /** A row to append, when the frame was traffic rather than state. */
  row: Message | null;
  /**
   * More than one row at once: a digest is a block, not a line — the heading,
   * the mentions, and the note that the server's scan hit its cap.
   */
  rows?: Message[];
  changed: boolean;
  /** `/me`'s badge, when the server pushed a count instead of a row. */
  badge?: number;
  /**
   * A `window_counts` frame landed. It carries one window's counters and no
   * badge, so the caller re-reads `/me` once the burst is over: the subject's
   * total is a sum only the server can make.
   */
  counts?: boolean;
  /** The bearer was severed (§6): the caller goes back to the door. */
  severed?: boolean;
  /** A `/whowas` answer: the nick asked about, and the bundle as grappa sent it. */
  whowas?: { target: string; bundle: Record<string, unknown> };
  /**
   * One of the four user-topic pushes that carry a setting (§4d/§4d-bis): the
   * folded value, with `null` kept as the meaning it is. The settings pane draws it
   * when it is open; a missing key is not a push (`settingsPush.ts`).
   */
  settingsPush?: SettingsPush;
  /** A `/banlist` answer: the channel, the type-A letter, and the rows it holds. */
  banlist?: { channel: string; mode: string; entries: Record<string, unknown>[] };
  /**
   * `e2e_incoming`: a multi-line `pkmsg`/`msg` is on its way (`§4l`). An
   * announcement, not a message: it says a `msgid` will arrive and nothing about
   * what it says, so it is folded as state — the network's own «something is
   * coming» — and closed by the message itself or by a `_lost`.
   */
  e2eArriving?: Arriving;
  /** `e2e_incoming_lost`: that announcement is withdrawn, and nothing more. */
  e2eLost?: Lost;
  /**
   * `e2e_message`: an encrypted message became whole. Its **body** needs the
   * crypto engine, which this build does not run yet, but its identity is enough
   * to close the announcement that preceded it — and leaving that open for ever
   * is the one thing §4l forbids.
   */
  e2eWhole?: { network: string; fromDid: string; msgid: string };
  /**
   * `e2e_request`/`e2e_request_gone`: **the consent table moved** (`CLIENT_PROTOCOL.md`
   * §4i). The frame carries one row, or the id of one that went, and nothing here
   * tries to reconstruct the table from it: the states are derived
   * (`expired` is never stored), an answer is not replayed, and the only thing a
   * pushed row can honestly say to a client that did not ask is «re-read it».
   */
  e2eRequest?: { network: string; id: number; gone: boolean };
  /**
   * `session_identity_changed`: the NickServ verdict for **this** account on one
   * network — `{network_id, account, identified}` — pushed at the join and
   * whenever Services answers (§4). `identified` is the gate the server itself
   * reads, so it is the one this client draws: a `+r` the ircd did not confirm is
   * exactly the misreading the frame exists to prevent.
   */
  identity?: { networkId: number; account: string | null; identified: boolean };
  /**
   * `presence_error`: the network's watch list is at its cap (`{network_id,
   * reason: "list_full", detail}`, §5e). The REST add answers the same fact with
   * a `422 list_full` where the click was, so this is the word for the case the
   * click was not here — a list filled from another device — and it is folded as
   * a per-network **state**, not a row: the dot for a nick nobody tracks would
   * otherwise stay grey for ever with no explanation.
   */
  presenceError?: { networkId: number; detail: string };
  /**
   * The operator's own block moved (`server_settings_changed`, §8b/§8e): the
   * auto-away default, the upload caps, the host aliases. A native client writes
   * none of it — every key has a door of its own — so the frame is a fact to
   * draw, and the pane that shows the numbers draws this one.
   */
  serverFacts?: ServerFacts;
  /** `bundle_hash`: the front-end bundle the server serves, `{hash, version}`. */
  bundle?: Bundle;
  /**
   * `no_such_nick`: a nick somebody wrote to is not on the network
   * (`CLIENT_PROTOCOL.md` §4j, v54). The 401 itself is kept by the server as a
   * `notice` row in the open query, so this frame is the word a client needs
   * **when it holds no row for the nick** — an encrypted conversation, which
   * lives in the client only, and a window the server cannot write into.
   */
  noSuchNick?: { network: string; nick: string };
  /**
   * A `/LIST` scan of one network reported on itself: `directory_progress`,
   * `directory_complete` or `directory_failed`, all on the **user** topic and
   * named by slug. None of them carries rows — the snapshot is `GET …/directory`
   * — so the pane that asked for a scan is where this lands.
   */
  directory?: { network: string; scan: Scan };
  /**
   * `invite_ack`: the 341 behind an `INVITE` this client sent (`CLIENT_PROTOCOL.md`
   * §9, `session_wire.ex::invite_ack/3`). Not persisted and not replayed: the
   * server says the invitation was *accepted by the ircd*, which is all it can
   * say — whether the peer took it is a `JOIN` that arrives as an ordinary row.
   * The three strings are kept as sent: the channel is the window the
   * confirmation belongs to, and the peer is who to name.
   */
  inviteAck?: { network: string; channel: string; peer: string };
  /** A refused verb, for the caller to show in the window it belongs to. */
  error?: string;
  /**
   * The window whose subscription the server refused, when the refusal was a
   * `phx_join` reply rather than a verb's answer.
   *
   * A channel topic names its window (`grappa:user:u/network:x/channel:#y`), the
   * user topic does not: the second case carries no `window`, and the caller has
   * to say it somewhere a reader will look, because a refused user topic means no
   * counters, no `query_windows_list` and no window state at all.
   */
  refused?: { network?: string; window?: string };
  /** A window that is new to the client: its topic is not subscribed yet. */
  opened?: { network: string; window: string };
  /** A `/WHOIS` answer: the caller draws it where the question was asked. */
  whois?: { target: string; bundle: Record<string, unknown> };
  /**
   * A peer avatar that finished caching while its card was already open: the
   * `avatar_url` route `whois_avatar_ready` carries, for a card that is a row
   * in a thread rather than a window.
   */
  peerAvatar?: { network: string; nick: string; route: string };
  /**
   * A credential's `connection_state` moved: the slug and the state `/networks`
   * would answer with, so a badge can say `parked` before the round trip.
   */
  networkState?: { slug: string; state: string; reason: string | null; nick: string | null };
  /** Transient connect progress (`connecting` / `connected`), for the badge only. */
  progress?: { slug: string; state: 'connecting' | 'connected' };
  /**
   * The attached-network set or the channel set moved (`network_attached`,
   * `network_detached`, `channels_changed`). Neither payload carries the answer:
   * the client re-reads `/boot` and `/networks`.
   */
  networksChanged?: boolean;
  /** A credential's `keep_nick` moved, for the settings checkbox to stay true. */
  keepNick?: { slug: string; keepNick: boolean };
  /**
   * The archive listing moved: `archive_changed` names the network, and
   * `archive_purged` adds the target it dropped. A pane that is open re-reads
   * `GET …/archive`; nothing else has anything to do with it.
   */
  archiveChanged?: { slug: string; target: string | null };
  /**
   * A `/names` answer (`names_reply`): the roster the server holds for one
   * channel, which is the only thing that can correct a client's own ledger.
   */
  names?: { network: string; channel: string; members: Record<string, unknown>[] };
  /**
   * A `/WHO` answer: the target asked about (a channel, or a mask) and the
   * roster it holds. A set, not a person, so it is drawn as one row per member.
   */
  who?: { target: string; users: Record<string, unknown>[] };
  /**
   * A `/LUSERS` answer: the network's tally. Only the integer fields are kept —
   * `kind` and `network` travel in the same object, and a client that rendered
   * every key would print them as if they were counts.
   */
  lusers?: { network: string; counts: Record<string, number> };
  /**
   * A watch-list event (`notify_list`, `presence_snapshot`,
   * `presence_changed`), raw: the caller folds it with `foldWatch`, because
   * the state is keyed by network id and only the app holds the id → slug
   * pairs. These events carry no channel, so they never reach a window.
   */
  watch?: Record<string, unknown>;
  /**
   * Our own nick changed on a network (`own_nick_changed`, by **id**).
   *
   * The nick is what decides whether a row is ours, so it belongs to the app
   * and not to a window — and it must be able to change without restarting the
   * socket the way a new `stage` identity would.
   */
  ownNick?: { networkId: number; nick: string };
  /**
   * A DCC offer that arrived, or one that resolved, raw: the caller folds it with
   * `dcc.ts::foldDcc`, because where a banner goes is a window (§4b) and this
   * reducer does not mint windows.
   */
  dcc?: Record<string, unknown>;
}

const untouched = (windows: GrappaWindow[]): Applied => ({ windows, row: null, changed: false });

export interface Topic {
  user: string;
  network?: string;
  window?: string;
}

/**
 * `grappa:user:vjt/network:azzurra/channel:#tazzina` → its three names.
 *
 * The client needs it because two of the pushes it must act on do not name their
 * window: `read_cursor_set` carries no `channel` at all, `window_counts` carries
 * a `channel` but no `network`. The topic is where both facts are, so it is read
 * rather than guessed. Mirrors `tazzina_core::event::parse_topic`.
 */
export function parseTopic(topic: string | undefined): Topic | null {
  if (!topic?.startsWith('grappa:user:')) return null;
  const rest = topic.slice('grappa:user:'.length);
  const slash = rest.indexOf('/');
  const user = slash === -1 ? rest : rest.slice(0, slash);
  if (user === '') return null;
  const parsed: Topic = { user };
  for (const segment of slash === -1 ? [] : rest.slice(slash + 1).split('/')) {
    if (segment.startsWith('network:')) parsed.network = segment.slice('network:'.length);
    else if (segment.startsWith('channel:')) parsed.window = segment.slice('channel:'.length);
  }
  return parsed;
}

/** A window the client learns about from an event rather than from `/boot`. */
export function blankWindow(network: string, name: string): GrappaWindow {
  return {
    id: `${network}/${name}`,
    name,
    network,
    kind: /^[#&]/.test(name) ? 'channel' : 'dm',
    unread: 0,
    mention: false,
    muted: false,
    e2e: false,
    presence: null,
    lastActivity: '',
    members: [],
  };
}

/**
 * One relayed JSON line → the windows it changes.
 *
 * A `:mode` row is the authority on who holds which prefix: `meta.member_modes`
 * carries the *resulting* sigils per nick, so `/halfop alice` is applied from the
 * server's answer and never guessed from the letters we asked for.
 */

/**
 * A digest the fold named, put under the field the components read.
 *
 * The tagged union is Rust's shape, not the room's: a whois is `applied.whois`
 * in every component that draws one, and keeping that name is what lets the fold
 * move without a rewrite of the panes that show what it found.
 */
function withFrame(applied: Applied, frame: RustFrame | undefined): Applied {
  if (frame === undefined) return applied;
  const field = (value: object): Applied => ({ ...applied, ...value });
  // The tag is the frame's, not the digest's: `applied.names` is a roster, not a
  // roster that also says which frame it came from.
  const rest = Object.fromEntries(Object.entries(frame).filter(([key]) => key !== 'kind'));
  switch (frame.kind) {
    case 'whois':
      return field({ whois: { target: frame.target as string, bundle: frame.bundle } });
    case 'whowas':
      return field({ whowas: { target: frame.target as string, bundle: frame.bundle } });
    case 'names':
      return field({ names: rest } as Applied);
    case 'who':
      return field({ who: rest } as Applied);
    case 'lusers':
      return field({ lusers: rest } as Applied);
    case 'setting':
      return field({ settingsPush: frame.push } as Applied);
    case 'banlist':
      return field({ banlist: rest } as Applied);
    case 'identity':
      return field({ identity: rest } as Applied);
    case 'presence_error':
      return field({ presenceError: rest } as Applied);
    case 'bundle':
      return field({ bundle: rest as unknown as Applied['bundle'] } as Applied);
    case 'server_facts':
      return field({ serverFacts: frame.facts } as Applied);
    case 'no_such_nick':
      return field({ noSuchNick: rest } as Applied);
    case 'directory':
      return field({ directory: rest } as Applied);
    case 'invite_ack':
      return field({ inviteAck: rest } as Applied);
    case 'e2e_request':
      return field({ e2eRequest: rest } as Applied);
    case 'e2e_whole':
      return field({ e2eWhole: rest } as Applied);
    case 'e2e_arriving':
      return field({ e2eArriving: frame.arriving } as Applied);
    case 'e2e_lost':
      return field({ e2eLost: frame.lost } as Applied);
    case 'peer_avatar':
      return field({ peerAvatar: rest } as Applied);
    default:
      // A digest this build does not know is not drawn: the fold is where the
      // reading rules live, and a shell that guessed at the fields would be a
      // second copy of them.
      return applied;
  }
}

/**
 * The Rust fold's answer, in the shape the components already read.
 *
 * The windows come as they are — the fold is the authority on them — and the
 * rows are phrased here, because that is the half of a row that belongs to the
 * reader's language and clock.
 */
export function adopt(rust: RustApplied): Applied {
  // The `lastActivity` clock is the reader's: the fold ships the instant, and only
  // the shell knows which language and which `time_format` say it.
  const windows = (rust.windows ?? []).map((window) =>
    window.lastActivity === '' && window.lastAt !== undefined
      ? { ...window, lastActivity: clockOf(window.lastAt) }
      : window,
  );
  const nameOf = (id: string): string =>
    windows.find((window) => window.id === id)?.name ??
    (id.split('/').slice(1).join('/') || id);
  const base: Applied = {
    windows,
    row: rust.row ? phrased(rust.row, nameOf(rust.row.windowId)) : null,
    changed: rust.changed === true,
    ...(rust.rows === undefined
      ? {}
      : { rows: rust.rows.map((row) => phrased(row, nameOf(row.windowId))) }),
    ...(rust.severed === undefined ? {} : { severed: rust.severed }),
    ...(rust.badge === undefined ? {} : { badge: rust.badge }),
    ...(rust.counts === undefined ? {} : { counts: rust.counts }),
    ...(rust.ownNick === undefined
      ? {}
      : { ownNick: { networkId: rust.ownNick.networkId ?? 0, nick: rust.ownNick.nick } }),
    ...(rust.networkState === undefined ? {} : { networkState: rust.networkState }),
    ...(rust.progress === undefined ? {} : { progress: rust.progress }),
    ...(rust.networksChanged === undefined ? {} : { networksChanged: rust.networksChanged }),
    ...(rust.archiveChanged === undefined ? {} : { archiveChanged: rust.archiveChanged }),
    ...(rust.keepNick === undefined ? {} : { keepNick: rust.keepNick }),
    ...(rust.watch === undefined ? {} : { watch: rust.watch }),
    ...(rust.dcc === undefined ? {} : { dcc: rust.dcc }),
    ...(rust.opened === undefined ? {} : { opened: rust.opened }),
  };
  return withFrame(base, rust.frame);
}

export function applyLive(
  line: LiveLine,
  windows: GrappaWindow[],
  nick: string | null,
  /** `/boot`'s id → slug pairs: the wire names a network by number, a window
   * by slug, and nothing else in the room carries both. */
  networks?: NetworkRef[],
): Applied {
  if (line.type === 'error') return untouched(windows);

  // A door that folds for us (Tauri, `tazzina-serve`) sends the answer, not the
  // frame. Nothing here re-reads it: the fold is the authority, and two folds of
  // the same frame would double every count.
  if (line.type === 'applied' && line.applied) return adopt(line.applied);

  if (line.type === 'reply') {
    const reply = line.payload as
      | { status?: string; response?: { error?: string; window_counts?: Record<string, unknown> } }
      | undefined;
    const token = reply?.response?.error;
    if (reply?.status === 'error' && token) {
      // A rejected reply is either a verb's answer or a refused subscription. The
      // topic it was on says which: a channel topic names the window, so the
      // caller can put the refusal in it. Silently dropping this is how a window
      // that will never speak again looks exactly like a quiet one.
      const where = parseTopic(line.topic);
      return {
        ...untouched(windows),
        error: token,
        refused: where
          ? {
              ...(where.network === undefined ? {} : { network: where.network }),
              ...(where.window === undefined ? {} : { window: where.window }),
            }
          : {},
      };
    }
    // A channel topic's join reply carries the window's snapshot (#267): the
    // counters and the rank, at subscribe time, for one frame this client used to
    // drop because it read replies only for refusals. No request — a reconnect
    // re-subscribes everything it draws, so the badges are seeded by the same
    // joins that carry the traffic.
    const counters = reply?.response?.window_counts;
    const where = parseTopic(line.topic);
    if (reply?.status === 'ok' && counters && where?.network && where.window) {
      const folded = where.window.toLowerCase();
      const at = windows.findIndex(
        (window) => window.network === where.network && window.name.toLowerCase() === folded,
      );
      if (at < 0) return untouched(windows);
      const copy = windows.slice();
      copy[at] = { ...copy[at], ...foldCounts(counters) };
      return { windows: copy, row: null, changed: true, counts: true };
    }
    return untouched(windows);
  }

  const payload = line.payload as Record<string, unknown> | undefined;
  if (!payload) return untouched(windows);
  if (payload.kind === 'message') return applyRow(payload, windows, nick);
  return applyEvent(line, payload, windows, networks);
}

/**
 * One frame into the room as it stands — the update that counts.
 *
 * `applyLive` reads the windows it is handed, so a caller that keeps a copy
 * beside React can lose a frame: two frames that land before a render both start
 * from the same windows, and the second silently undoes the first. That is how a
 * re-join stayed «in corso» for good — `window_pending` then `joined`, the first
 * answer overwritten by the second because neither saw the other. Deriving from
 * the room React is about to commit makes the order on the wire the order on the
 * screen.
 */
export function withLine(
  room: Room,
  line: LiveLine,
  nick: string | null,
  networks?: NetworkRef[],
): Room {
  const applied = applyLive(line, room.windows, nick, networks);
  const rows = [...(applied.row ? [applied.row] : []), ...(applied.rows ?? [])];
  if (!applied.changed && rows.length === 0) return room;
  return {
    windows: applied.windows,
    messages: rows.reduce((messages, row) => settle(messages, row), room.messages),
  };
}

/** One `message` row → its window. The row's own `kind` is the axis that matters. */
function applyRow(
  payload: Record<string, unknown>,
  windows: GrappaWindow[],
  nick: string | null,
): Applied {

  const row = payload.message as WireRow | undefined;
  // A row with no channel is the server talking about itself — a notice before the
  // first join, a `server_event`. Its window is the one the network owns, which is
  // the only place those lines are not thrown away. The ones with nothing to say
  // (a bare `server_event`, whose only content is the server's host) are not drawn
  // at all: `readableRow` says which.
  if (row && !row.channel) {
    if (!readableRow(row)) return untouched(windows);
    const server = windows.findIndex(
      (window) => window.kind === 'server' && window.network === row.network,
    );
    if (server < 0) return untouched(windows);
    return { ...untouched(windows), row: rowToMessage(row, windows[server].id, nick) };
  }
  if (!row?.channel) return untouched(windows);

  // A DM row is addressed to *our own* nick with the peer in `dm_with`, while
  // the window is named after the peer: that match has to come first or every
  // private message would look for a window called like us.
  const name = row.dm_with ?? row.channel;
  // IRC names are case-insensitive and the wire carries the peer's spelling:
  // a window opened by typing `/query pluto` is the conversation `Pluto` talks
  // to, and folding one side only would drop every line of it.
  const folded = name.toLowerCase();
  const at = windows.findIndex(
    (window) =>
      window.name.toLowerCase() === folded && (!row.network || window.network === row.network),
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

  // Our own PART ends the window, whoever typed it: the session is out of the
  // channel, and grappa has archived it, so the row has no thread to be read in.
  // Drawn as `state: 'left'` (the older rule) it stayed in the list — a window
  // nothing can be written to — until the next cold boot dropped it `/boot`-wise.
  if (row.kind === 'part' && nick !== null && row.sender === nick) {
    return {
      windows: windows.filter((window) => window.id !== target.id),
      row: null,
      changed: true,
    };
  }

  switch (row.kind) {
    case 'privmsg':
    case 'action': {
      appended = rowToMessage(row, target.id, nick);
      // The sortable stamp follows the printed clock: the list is ordered by
      // what a human just read, not by when the client happened to paint it.
      next.lastAt = row.server_time;
      next.lastActivity = clockOf(row.server_time ?? Date.now());
      changed = true;
      break;
    }
    case 'join': {
      const who = row.sender;
      if (who && !target.members.some((member) => member.nick === who)) {
        const mode = prefixOf(meta.modes ? [meta.modes] : [], ranksOf(target.isupport));
        next.members = [...target.members, { nick: who, mode }];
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
    // A message row's kind, not a push event: §9 lists `nick_change` as one of
    // the values of `message.kind`. The old spelling here was `nick`, which
    // never matched a row and left the member list with a name nobody has.
    case 'nick_change': {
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
        const ranks = ranksOf(target.isupport);
        next.members = [
          ...target.members.map((member) =>
            listed.has(member.nick)
              ? { ...member, mode: prefixOf(became[member.nick], ranks) }
              : member,
          ),
          // A mode row can name somebody the seeded list did not have.
          ...Object.keys(became)
            .filter((who) => !target.members.some((member) => member.nick === who))
            .map((who) => ({ nick: who, mode: prefixOf(became[who], ranks) })),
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

/**
 * One push, other than a message row.
 *
 * Window state (`joined`, `join_failed`, `kicked`, `window_pending`,
 * `window_invited`) arrives on the **user** topic; the counters, the seed and the
 * cursor arrive per channel. Both are handled here because on the wire they are
 * the same `"event"` frame — only the topic and the `kind` differ.
 */
function applyEvent(
  line: LiveLine,
  payload: Record<string, unknown>,
  windows: GrappaWindow[],
  networks?: NetworkRef[],
): Applied {
  const kind = typeof payload.kind === 'string' ? payload.kind : '';
  const topic = parseTopic(line.topic);
  const network =
    typeof payload.network === 'string' ? payload.network : (topic?.network ?? undefined);
  const name =
    typeof payload.channel === 'string' ? payload.channel : (topic?.window ?? undefined);

  if (kind === 'web_session_severed') {
    return { ...untouched(windows), severed: true };
  }
  if (kind === 'connection_state_changed') {
    // The credential's state moved, and the payload carries the row `/networks`
    // would answer with (`Networks.Wire.connection_state_changed_event/5`): the
    // slug twice (`network_slug` and `network.slug`), the new state in `to`, the
    // reason, and the live nick in `network.nick`. Folded rather than re-read
    // because a badge that waits for a round trip shows the old state for as
    // long as the network takes to answer.
    const row =
      payload.network !== null && typeof payload.network === 'object'
        ? (payload.network as Record<string, unknown>)
        : {};
    const slug =
      typeof payload.network_slug === 'string'
        ? payload.network_slug
        : typeof row.slug === 'string'
          ? row.slug
          : '';
    const state = typeof payload.to === 'string' ? payload.to : '';
    if (slug === '' || state === '') return untouched(windows);
    return {
      ...untouched(windows),
      networkState: {
        slug,
        state,
        reason: typeof payload.reason === 'string' ? payload.reason : null,
        nick: typeof row.nick === 'string' ? row.nick : null,
      },
    };
  }
  if (kind === 'connection_progress') {
    // Transient: «connecting» and then «connected», for the badge only. It is not
    // a `connection_state_changed` and carries no state — the state arrives on
    // its own event, and a client that stored this one would report a link as a
    // credential.
    const state = typeof payload.state === 'string' ? payload.state : '';
    if (network === undefined || (state !== 'connecting' && state !== 'connected')) {
      return untouched(windows);
    }
    return { ...untouched(windows), progress: { slug: network, state } };
  }
  if (kind === 'network_attached' || kind === 'network_detached' || kind === 'channels_changed') {
    // Three frames with one instruction in the contract: re-read the surfaces
    // that own the answer. `network_attached`/`network_detached` carry a
    // `network_slug` but explicitly **no state** (a detach is not a transition),
    // and `channels_changed` carries nothing at all — the attached set and the
    // channel set are facts only `/boot` and `/networks` have.
    return { ...untouched(windows), networksChanged: true };
  }
  if (kind === 'archive_changed' || kind === 'archive_purged') {
    // The archive is a listing, not a window: `archive_changed` carries only the
    // network slug and `archive_purged` adds the target it dropped, so the
    // instruction is «read `/archive` again» — a pane that is open refetches, a
    // pane that is closed has nothing to do.
    const slug = typeof payload.network_slug === 'string' ? payload.network_slug : '';
    if (slug === '') return untouched(windows);
    return {
      ...untouched(windows),
      archiveChanged: {
        slug,
        target: typeof payload.target === 'string' ? payload.target : null,
      },
    };
  }
  if (kind === 'keep_nick_changed') {
    // One boolean, and it belongs to the credential rather than to a window: the
    // settings pane holds the same value in a checkbox, and a change made from
    // another client must not leave that box lying.
    const slug = typeof payload.network_slug === 'string' ? payload.network_slug : '';
    if (slug === '' || typeof payload.keep_nick !== 'boolean') return untouched(windows);
    return { ...untouched(windows), keepNick: { slug, keepNick: payload.keep_nick } };
  }
  if (kind === 'isupport_changed') {
    // The network's own facts, and they are the network's: the frame names it by
    // id, so every window on it takes the table at once. A frame that is there
    // and wrong is dropped whole rather than half-read — a guessed PREFIX would
    // rank members of a network the client only thinks it knows.
    const table = foldIsupport(payload);
    const id = typeof payload.network_id === 'number' ? payload.network_id : null;
    if (table === null || id === null) return untouched(windows);
    let changed = false;
    const next = windows.map((window) => {
      if (window.networkId !== id) return window;
      changed = true;
      return { ...window, isupport: table };
    });
    if (!changed) return untouched(windows);
    return { windows: next, row: null, changed: true };
  }
  if (kind === 'notify_list' || kind === 'presence_snapshot' || kind === 'presence_changed') {
    // The watch list and its presence ride the user topic, not a window's:
    // hand the payload up raw and let the app fold it (it holds the
    // network-id → slug pairs the REST calls need).
    return { ...untouched(windows), watch: payload };
  }
  if (kind === 'dcc_offer' || kind === 'dcc_offer_resolved') {
    // A consent prompt, on the user topic, held by the session until somebody
    // answers or the hold runs out (§4b). It is NOT window state: the caller
    // files it under the window the payload names (`dcc.ts`), and the banner has
    // to come down on the resolution whatever this client clicked, because the
    // decision may have been taken on another device.
    return { ...untouched(windows), dcc: payload };
  }
  if (kind === 'own_nick_changed') {
    // Our own nick moved — a `/nick`, a `POST …/nick`, or NickServ regaining it
    // for us. Measured (`tests/live_nick.rs`): `{kind, network_id, nick}` on the
    // user topic, the network by **id** and not by slug. Hand it up rather than
    // folding it here: the nick is the app's, not a window's — it is what decides
    // «is this row mine» in every window at once.
    const id = typeof payload.network_id === 'number' ? payload.network_id : null;
    const nick = typeof payload.nick === 'string' ? payload.nick : '';
    if (id === null || nick === '') return untouched(windows);
    return { ...untouched(windows), ownNick: { networkId: id, nick } };
  }
  if (kind === 'whois_bundle') {
    // No window of its own: the answer names a person, and the caller knows
    // which window asked. `target` is the nick asked about, RAW.
    const target = typeof payload.target === 'string' ? payload.target : '';
    if (target === '') return untouched(windows);
    return { ...untouched(windows), whois: { target, bundle: payload } };
  }
  if (kind === 'whois_avatar_ready') {
    // A patch for a card that is already on screen, not a card of its own: the
    // avatar was still being fetched when the `/WHOIS` was answered, so this is
    // the same person arriving a second time with one field more. `avatar_url`
    // is a PATH (`/networks/:id/peer_avatar/:slug`) and it names the network
    // **id**, so it is carried as it came and never rebuilt from a slug.
    const network = typeof payload.network === 'string' ? payload.network : '';
    const nick = typeof payload.nick === 'string' ? payload.nick : '';
    const route = typeof payload.avatar_url === 'string' ? payload.avatar_url : '';
    if (network === '' || nick === '' || route === '') return untouched(windows);
    return { ...untouched(windows), peerAvatar: { network, nick, route } };
  }
  if (kind === 'whowas_bundle') {
    // Same shape as a whois with one field fewer (`wire.ex`): `not_found` is
    // the 406 answer, and every historical field is nil then.
    const target = typeof payload.target === 'string' ? payload.target : '';
    if (target === '') return untouched(windows);
    return { ...untouched(windows), whowas: { target, bundle: payload } };
  }
  if (kind === 'names_reply') {
    // `/names` asked the server, and this is the ONE ephemeral answer the whole
    // 353/366 burst drains into (`SessionWire.names_reply/3`): the channel, and
    // the roster as the server has it — not as this client remembers it. It is
    // the only way the list gets corrected, because the socket carries changes
    // and never corrections.
    const channel = typeof payload.channel === 'string' ? payload.channel : '';
    if (network === undefined || channel === '') return untouched(windows);
    const members = Array.isArray(payload.members)
      ? (payload.members.filter(
          (row) => row !== null && typeof row === 'object',
        ) as Record<string, unknown>[])
      : [];
    return { ...untouched(windows), names: { network, channel, members } };
  }
  if (kind === 'who_reply') {
    // Ephemeral, on the user topic: a roster, never scrollback upstream. The
    // client draws it where the question was asked, one row per member.
    const target = typeof payload.target === 'string' ? payload.target : '';
    if (target === '') return untouched(windows);
    const users = Array.isArray(payload.users)
      ? (payload.users.filter((row) => row !== null && typeof row === 'object') as Record<
          string,
          unknown
        >[])
      : [];
    return { ...untouched(windows), who: { target, users } };
  }
  if (kind === 'lusers_bundle') {
    // Twelve integers, and the whole network's tally in one frame. Every key
    // that is not a number (`kind`, `network`) is not a count.
    const counts: Record<string, number> = {};
    for (const [key, value] of Object.entries(payload)) {
      if (typeof value === 'number') counts[key] = value;
    }
    if (Object.keys(counts).length === 0) return untouched(windows);
    const slug = typeof payload.network === 'string' ? payload.network : (network ?? '');
    return { ...untouched(windows), lusers: { network: slug, counts } };
  }
  if (
    kind === 'auto_away_debounce_changed' ||
    kind === 'auto_away_reason_changed' ||
    kind === 'quit_part_reason_changed' ||
    kind === 'away_nick_suffix_changed'
  ) {
    // Four settings the operator edits elsewhere, pushed so a second device learns
    // about the change. The value rides in the frame's own field, `null` included —
    // that is the whole rule (§4d) — and `pushOf` refuses a frame whose key is
    // missing rather than reading it as a clear.
    const pushed = pushOf(kind, payload);
    if (pushed === null) return untouched(windows);
    return { ...untouched(windows), settingsPush: pushed };
  }
  if (kind === 'banlist_bundle') {
    // `mode` is additive (#1251): a pre-#1251 server sends `b`'s rows and no
    // field, so an absent letter is the ban list, never a different one.
    const channel = typeof payload.channel === 'string' ? payload.channel : '';
    if (channel === '') return untouched(windows);
    const entries = Array.isArray(payload.entries)
      ? (payload.entries.filter((row) => row !== null && typeof row === 'object') as Record<
          string,
          unknown
        >[])
      : [];
    const mode = typeof payload.mode === 'string' && payload.mode !== '' ? payload.mode : 'b';
    return { ...untouched(windows), banlist: { channel, mode, entries } };
  }
  if (kind === 'session_identity_changed') {
    const id = typeof payload.network_id === 'number' ? payload.network_id : null;
    if (id === null) return untouched(windows);
    const account = typeof payload.account === 'string' ? payload.account : null;
    // `identified` is a boolean on the wire; a server that sent a word here would
    // be one this build does not know, and guessing `true` would be the worst of
    // the two mistakes.
    const identified = payload.identified === true;
    return { ...untouched(windows), identity: { networkId: id, account, identified } };
  }
  if (kind === 'presence_error') {
    // `reason` is a closed set with one member (`session_wire.ex` guards it), so
    // anything else is a server this build does not know and is dropped.
    const id = typeof payload.network_id === 'number' ? payload.network_id : null;
    const detail = typeof payload.detail === 'string' ? payload.detail : '';
    if (id === null || detail === '' || payload.reason !== 'list_full') {
      return untouched(windows);
    }
    return { ...untouched(windows), presenceError: { networkId: id, detail } };
  }
  if (kind === 'bundle_hash') {
    // The bundle the server serves its own webview — not this shell's version,
    // and not compared to it. Shown as a fact, because a client that announced a
    // number it does not load would be claiming a build that is not running.
    const bundle = bundleOf(payload);
    if (bundle === null) return untouched(windows);
    return { ...untouched(windows), bundle };
  }
  if (kind === 'server_settings_changed') {
    return { ...untouched(windows), serverFacts: factsOf(payload) };
  }
  if (kind === 'no_such_nick') {
    const nick = typeof payload.nick === 'string' ? payload.nick : '';
    if (nick === '') return untouched(windows);
    const slug = typeof payload.network === 'string' ? payload.network : (network ?? '');
    return { ...untouched(windows), noSuchNick: { network: slug, nick } };
  }
  if (
    kind === 'directory_progress' ||
    kind === 'directory_complete' ||
    kind === 'directory_failed'
  ) {
    // A scan is a background job the server reports on, three times, on the user
    // topic. The frames carry no rows and no page: the pane keeps its own list
    // and re-reads `GET …/directory` when the scan says it is over, which is why
    // nothing here touches `windows`.
    const scan = scanOf(payload);
    if (scan === null) return untouched(windows);
    const slug = typeof payload.network === 'string' ? payload.network : (network ?? '');
    return { ...untouched(windows), directory: { network: slug, scan } };
  }
  if (kind === 'invite_ack') {
    // The 341 is not on the wire at all: grappa's channel answers an `INVITE`
    // verb with this frame on the **user** topic, named by slug, so the window it
    // is about is spelled in the payload rather than carried by the topic. It is
    // the server saying «sent», which is all it can say — whether the peer took it
    // is a `JOIN` that arrives as an ordinary row.
    const channel = typeof payload.channel === 'string' ? payload.channel : '';
    const peer = typeof payload.peer === 'string' ? payload.peer : '';
    if (channel === '' || peer === '') return untouched(windows);
    const slug = typeof payload.network === 'string' ? payload.network : (network ?? '');
    return { ...untouched(windows), inviteAck: { network: slug, channel, peer } };
  }
  if (kind === 'e2e_request' || kind === 'e2e_request_gone') {
    // Consent, folded as a **notification** and not as state: the table is a REST
    // read on purpose (`GET /networks/:slug/e2e/requests` answers with no session
    // and is not replayed), and the five states include one the server derives. So
    // the frame says which row changed and the pane re-reads, rather than a client
    // growing a second copy of the table's rules.
    const slug = typeof payload.network === 'string' ? payload.network : (network ?? '');
    const request =
      payload.request !== null && typeof payload.request === 'object'
        ? (payload.request as Record<string, unknown>)
        : null;
    const id = typeof request?.id === 'number' ? request.id : payload.id;
    if (typeof id !== 'number') return untouched(windows);
    return {
      ...untouched(windows),
      e2eRequest: { network: slug, id, gone: kind === 'e2e_request_gone' },
    };
  }
  if (kind === 'peer_away') {
    // A bare 301 for a peer we messaged, once, with no "back" on the wire: the
    // peer's away text is all the server ever says, and §9a makes the absence
    // of a back row the signal. So it lands as one row in the conversation it
    // concerns — a banner that never clears would claim more than the wire can
    // retract, and a channel has no row to clear it from.
    const peer = typeof payload.peer === 'string' ? payload.peer : '';
    const message = typeof payload.message === 'string' ? payload.message : '';
    if (peer === '' || message === '') return untouched(windows);
    const lower = peer.toLowerCase();
    const target =
      windows.find(
        (window) =>
          window.network === network &&
          window.kind === 'dm' &&
          window.name.toLowerCase() === lower,
      ) ?? windows.find((window) => window.network === network && window.name === SERVER_WINDOW);
    if (!target) return untouched(windows);
    return {
      windows,
      changed: false,
      row: {
        id: `local-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        windowId: target.id,
        author: '',
        time: clockOf(Date.now()),
        at: Date.now(),
        body: t('live.peerAway', { peer, message }),
        kind: 'system',
      },
    };
  }
  if (kind === 'mentions_bundle') {
    // What arrived while you were away. The server pushes it when you come
    // back, per network, as one flat list: each row names its own window
    // (`dm_with` else `channel`) and muted conversations are already dropped
    // upstream, so there is nothing to filter here. It lands in `$server`,
    // which is the window a network's own news already uses.
    const target = windows.find(
      (window) => window.network === network && window.name === SERVER_WINDOW,
    );
    if (!target) return untouched(windows);
    const stamp = (value: unknown): string => {
      const when = typeof value === 'string' ? Date.parse(value) : Number.NaN;
      return Number.isFinite(when) ? clockOf(when) : '';
    };
    const list = Array.isArray(payload.messages) ? payload.messages : [];
    const rows: Message[] = [
      {
        id: `mentions-${Date.now()}-head`,
        windowId: target.id,
        author: '',
        time: stamp(payload.away_ended_at),
        body: t('live.mentionsHeading', {
          from: stamp(payload.away_started_at),
          to: stamp(payload.away_ended_at),
          n: list.length,
        }),
        kind: 'system',
      },
    ];
    list.forEach((entry, index) => {
      const message = (entry ?? {}) as Record<string, unknown>;
      const where =
        typeof message.dm_with === 'string' ? message.dm_with : String(message.channel ?? '');
      const sender = typeof message.sender === 'string' ? message.sender : '';
      const body =
        typeof message.body === 'string' ? message.body : t('live.mentionsNoBody');
      if (where === '' || sender === '') return;
      rows.push({
        id: `mentions-${Date.now()}-${String(message.id ?? index)}`,
        windowId: target.id,
        author: '',
        time: typeof message.server_time === 'number' ? clockOf(message.server_time) : '',
        body: t('live.mentionsRow', { where, sender, body }),
        kind: 'system',
      });
    });
    if (payload.truncated === true) {
      // A cap the server hit is a fact the reader needs: "that is all" and "that
      // is all I looked at" are different sentences.
      rows.push({
        id: `mentions-${Date.now()}-more`,
        windowId: target.id,
        author: '',
        time: '',
        body: t('live.mentionsTruncated'),
        kind: 'system',
      });
    }
    return { ...untouched(windows), rows };
  }
  if (kind === 'away_confirmed') {
    // Upstream's word on an explicit away: `{network (slug), state: present|away}`.
    // It carries no reason — that is what the client sent — so the row says which
    // side of the line the session is on, in `$server`, where a network's own news
    // already lands.
    const state = typeof payload.state === 'string' ? payload.state : '';
    if (state !== 'present' && state !== 'away') return untouched(windows);
    const target = windows.find(
      (window) => window.network === network && window.name === SERVER_WINDOW,
    );
    if (!target) return untouched(windows);
    return {
      windows,
      changed: false,
      row: {
        id: `away-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        windowId: target.id,
        author: '',
        time: clockOf(Date.now()),
        at: Date.now(),
        body: state === 'away' ? t('live.awaySet') : t('live.awayBack'),
        kind: 'system',
      },
    };
  }
  if (kind === 'e2e_message') {
    const network = typeof payload.network === 'string' ? payload.network : '';
    const fromDid = typeof payload.from_did === 'string' ? payload.from_did : '';
    const msgid = typeof payload.msgid === 'string' ? payload.msgid : '';
    if (network === '' || fromDid === '' || msgid === '') return untouched(windows);
    return { ...untouched(windows), e2eWhole: { network, fromDid, msgid } };
  }
  if (kind === 'e2e_incoming' || kind === 'e2e_incoming_lost') {
    // The two halves of one announcement: a multi-line encrypted message is
    // announced on its first line and taken back if it never becomes whole. No
    // rows either way — a thread that grew a line per announcement would be
    // narrating its own plumbing — so both are state the network's header shows.
    const arriving = arrivingOf(payload);
    const lost = lostOf(payload);
    if (arriving !== null) return { ...untouched(windows), e2eArriving: arriving };
    if (lost !== null) return { ...untouched(windows), e2eLost: lost };
    return untouched(windows);
  }
  if (kind === 'e2e_send_dropped') {
    // The only word a reader ever gets about a message the server accepted and
    // then lost: `202` means accepted, not delivered (§4f). It lands in the
    // network's `$server`, where a connection's own news already goes, and names
    // the peer and the `msgid` the send answered with.
    const dropped = droppedOf(payload);
    if (dropped === null) return untouched(windows);
    const target = windows.find(
      (window) => window.network === dropped.network && window.name === SERVER_WINDOW,
    );
    if (!target) return untouched(windows);
    return {
      windows,
      changed: false,
      row: {
        id: `e2e-dropped-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        windowId: target.id,
        author: '',
        time: clockOf(Date.now()),
        at: Date.now(),
        body: t('live.e2eDropped', {
          target: dropped.target === '' ? '?' : dropped.target,
          msgid: dropped.msgid,
          reason: dropped.reason,
        }),
        kind: 'system',
      },
    };
  }
  if (kind === 'recover_progress' || kind === 'recover_result') {
    // Ghost recovery (#581): the verb acks at once and the sequence arrives as
    // rows — one per step, then one terminal outcome. The network is named by
    // **slug**, like the other user-topic facts, and the rows belong in that
    // network's `$server`, where a connection's own news already lands.
    if (typeof payload.network !== 'string') return untouched(windows);
    const target = windows.find(
      (window) => window.network === payload.network && window.name === SERVER_WINDOW,
    );
    if (!target) return untouched(windows);
    const body = kind === 'recover_progress' ? progressLine(payload) : resultLine(payload);
    if (body === null) return untouched(windows);
    return {
      windows,
      changed: false,
      row: {
        id: `recover-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        windowId: target.id,
        author: '',
        time: clockOf(Date.now()),
        at: Date.now(),
        body,
        kind: 'system',
      },
    };
  }
  if (kind === 'channel_modes_changed') {
    // The channel's own mode set, on the **channel** topic and named by slug —
    // the two exceptions in one event. It replaces the previous snapshot (the
    // 324 after a JOIN and every later change come through here), and an empty
    // list is a real answer: a modeless channel, not «unknown».
    const channel = typeof payload.channel === 'string' ? payload.channel : '';
    const raw = payload.modes;
    if (channel === '' || raw === null || typeof raw !== 'object') return untouched(windows);
    const modes = raw as { modes?: unknown; params?: unknown };
    if (!Array.isArray(modes.modes)) return untouched(windows);
    const letters = modes.modes.filter((letter): letter is string => typeof letter === 'string');
    const params: Record<string, string | null> = {};
    if (modes.params !== null && typeof modes.params === 'object') {
      for (const [letter, value] of Object.entries(modes.params as Record<string, unknown>)) {
        params[letter] = typeof value === 'string' ? value : null;
      }
    }
    const folded = channel.toLowerCase();
    let changed = false;
    const next = windows.map((window) => {
      if (window.network !== network || window.name.toLowerCase() !== folded) return window;
      changed = true;
      return { ...window, channelModes: { letters, params } };
    });
    if (!changed) return untouched(windows);
    return { windows: next, row: null, changed: true };
  }
  if (kind === 'channel_created') {
    // The 329 for a window: on the **channel** topic, named by **slug**, like the
    // mode set next door. Kept as the string the server sent — the day is read off
    // it (`channelCreated.ts`), because re-rendering an ISO `Z` in the reader's zone
    // would move a channel made at 23:30 UTC to the next day.
    const channel = typeof payload.channel === 'string' ? payload.channel : '';
    const created = typeof payload.created_at === 'string' ? payload.created_at : '';
    if (channel === '' || created === '') return untouched(windows);
    const folded = channel.toLowerCase();
    let changed = false;
    const next = windows.map((window) => {
      if (window.network !== network || window.name.toLowerCase() !== folded) return window;
      changed = true;
      return { ...window, channelCreatedAt: created };
    });
    if (!changed) return untouched(windows);
    return { windows: next, row: null, changed: true };
  }
  if (kind === 'links_bundle') {
    // The network's mesh, ephemeral on the user topic and keyed by the slug: a
    // topology is a set of nodes, so it is one row per server, in the order the
    // ircd sent them. A restricted network answers an empty bundle — hiding the
    // topology is a legitimate answer — so the empty case has to say something
    // rather than leave the window silent.
    const target = windows.find(
      (window) => window.network === network && window.name === SERVER_WINDOW,
    );
    if (!target) return untouched(windows);
    const entries = Array.isArray(payload.entries)
      ? (payload.entries.filter(
          (entry) => entry !== null && typeof entry === 'object',
        ) as Record<string, unknown>[])
      : [];
    const mask = typeof payload.mask === 'string' && payload.mask !== '' ? payload.mask : null;
    const stamp = clockOf(Date.now());
    const heading: Message = {
      id: `links-${Date.now()}-head`,
      windowId: target.id,
      author: '',
      time: stamp,
      body: t('live.linksHeading', { n: entries.length, mask: mask ?? '*' }),
      kind: 'system',
    };
    const rows: Message[] =
      entries.length === 0
        ? [
            heading,
            {
              id: `links-${Date.now()}-empty`,
              windowId: target.id,
              author: '',
              time: '',
              body: t('live.linksEmpty'),
              kind: 'system',
            },
          ]
        : [
            heading,
            ...entries.map((entry, index) => ({
              id: `links-${Date.now()}-${index}`,
              windowId: target.id,
              author: '',
              time: '',
              body: t('live.linksRow', {
                server: String(entry.server ?? ''),
                linked_to: typeof entry.linked_to === 'string' ? entry.linked_to : '—',
                hops: typeof entry.hopcount === 'number' ? String(entry.hopcount) : '—',
                description: typeof entry.description === 'string' ? entry.description : '',
              }),
              kind: 'system' as const,
            })),
          ];
    return { ...untouched(windows), rows };
  }
  if (kind === 'server_reply') {
    // A `/info`, `/version`, `/motd` or `/admin` answer: ephemeral, on the user
    // topic, and it names its network by **slug** (the one event of the family
    // that does). The lines are the server's own text in wire order — never
    // re-flowed here, because a MOTD's shapes are the network's, not ours — and
    // they land in `$server`, the window a network's own news already uses.
    const source = typeof payload.source === 'string' ? payload.source : '';
    const lines = Array.isArray(payload.lines)
      ? payload.lines.filter((line): line is string => typeof line === 'string')
      : [];
    if (source === '' || lines.length === 0) return untouched(windows);
    const target = windows.find(
      (window) => window.network === network && window.name === SERVER_WINDOW,
    );
    if (!target) return untouched(windows);
    const stamp = clockOf(Date.now());
    const rows: Message[] = [
      {
        id: `server-reply-${Date.now()}-head`,
        windowId: target.id,
        author: '',
        time: stamp,
        body: t('live.serverReply', { source: source.toUpperCase() }),
        kind: 'system',
      },
      ...lines.map((line, index) => ({
        id: `server-reply-${Date.now()}-${index}`,
        windowId: target.id,
        author: '',
        time: '',
        body: line,
        kind: 'system' as const,
      })),
    ];
    return { ...untouched(windows), rows };
  }
  if (kind === 'umode_changed' || kind === 'supported_umodes_changed') {
    // Our own modes, per network, on the user topic: `umode_changed` is what is
    // set now, `supported_umodes_changed` what the network would accept. The
    // event names the network by **id**, so `/boot`'s id → slug pairs are what
    // turn it into the window's network.
    const id = typeof payload.network_id === 'number' ? payload.network_id : null;
    const slug =
      (id === null ? undefined : networks?.find((ref) => ref.id === id)?.slug) ?? network;
    const target = windows.find(
      (window) => window.network === slug && window.name === SERVER_WINDOW,
    );
    const modes = Array.isArray(payload.modes)
      ? payload.modes.filter((mode): mode is string => typeof mode === 'string')
      : [];
    if (!target) return untouched(windows);
    // Both events land on the window, because the umode dialog needs both: the
    // supported list to know which switches exist and this one to know which are
    // on. Neither is a message, so `changed` is what makes them redraw.
    if (kind === 'supported_umodes_changed') {
      return {
        windows: windows.map((window) =>
          window.id === target.id ? { ...window, supportedUmodes: modes } : window,
        ),
        row: null,
        changed: true,
      };
    }
    return {
      windows: windows.map((window) =>
        window.id === target.id ? { ...window, umodes: modes } : window,
      ),
      changed: false,
      row: {
        id: `umode-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        windowId: target.id,
        author: '',
        time: clockOf(Date.now()),
        at: Date.now(),
        body: t('live.umode', { modes: modes.join('') }),
        kind: 'system',
      },
    };
  }
  if (kind === 'query_windows_list') {
    // The open conversations, pushed at every join and after every open or
    // close (`Grappa.QueryWindows.Wire`). Measured on the local grappa:
    // `{windows: {"1": [{network_id: 1, target_nick: "pluto", opened_at: …}]}}`
    // — the map is keyed by the network's **numeric id as a string**, and the
    // entry repeats it in `network_id` beside the nick, `target_nick`. There is
    // no `kind` to filter on: this list holds conversations only.
    const listed = (payload.windows ?? {}) as Record<string, unknown>;
    // A window's id is `slug/name` (§5l), and the list names networks by
    // number: the pairs `/boot` gave (`Conversation.networks`) are the only
    // thing that turns one into the other. A window's own `networkId` is the
    // second door, because a list pushed before `/boot` was read still names a
    // network the first window already knows.
    const slugOf = (id: number): string | null => {
      for (const network of networks ?? []) if (network.id === id) return network.slug;
      for (const window of windows) if (window.networkId === id) return window.network;
      return null;
    };
    const copy = windows.slice();
    // What the server says it holds, as `slug\u0000folded nick`: the list is the
    // whole set and not a delta, so both directions are readable off it.
    const held = new Set<string>();
    for (const [key, entries] of Object.entries(listed)) {
      if (!Array.isArray(entries)) continue;
      for (const entry of entries as { network_id?: unknown; target_nick?: unknown }[]) {
        const target = typeof entry?.target_nick === 'string' ? entry.target_nick : '';
        if (target === '') continue;
        const lower = target.toLowerCase();
        const id = typeof entry?.network_id === 'number' ? entry.network_id : Number(key);
        // A key that is not a number is a slug: an older server named the
        // network instead of numbering it, and the name is used as it stands.
        const slug = Number.isFinite(id) ? slugOf(id) : key;
        if (slug === null || slug === '') continue;
        held.add(`${slug}\u0000${lower}`);
        // The list carries the peer's canonical spelling, and a window opened
        // by typing the nick is the same conversation: fold, or the list mints
        // a twin for every nick with an uppercase letter.
        if (copy.some((window) => window.network === slug && window.name.toLowerCase() === lower))
          continue;
        // The id travels with the window: the next push about this
        // conversation is a verb keyed by it.
        copy.push({
          ...blankWindow(slug, target),
          ...(Number.isFinite(id) ? { networkId: id } : {}),
        });
      }
    }
    // The other direction, which is what a second device makes visible: a
    // conversation the list no longer carries was closed, and this client is
    // the one that had not heard. It is **closed**, not dropped — the very
    // thing `/close` does to the same row here (`thread.ts::markClosed`): the
    // scrollback stays readable and the menu offers `/query` to reopen it.
    //
    // Two windows are left alone. One already closed has nothing to learn. One
    // with no row at all was minted a moment ago by a `/query` typed in this
    // window, and the push that follows that verb is what will carry it: closing
    // it would be the client undoing the reader's own click.
    let changed = copy.length !== windows.length;
    const next = copy.map((window) => {
      if (window.kind !== 'dm') return window;
      const key = `${window.network}\u0000${window.name.toLowerCase()}`;
      if (held.has(key)) {
        if (window.state !== 'closed') return window;
        // Reopened: `/query nick` here, or the same on another device.
        const reopened = { ...window };
        delete reopened.state;
        changed = true;
        return reopened;
      }
      if (window.state === 'closed' || window.lastActivity === '') return window;
      changed = true;
      return { ...window, state: 'closed' as WindowState };
    });
    if (!changed) return untouched(windows);
    return { windows: next, row: null, changed: true };
  }
  if (!network || !name) return untouched(windows);

  // The topic's channel segment is folded ASCII-lowercase while `/boot` keeps
  // the server's spelling, so the match folds too: a cursor read on another
  // device for `#Tazzina` must clear *that* window, not mint a lowercase twin.
  const folded = name.toLowerCase();
  const at = windows.findIndex(
    (window) => window.network === network && window.name.toLowerCase() === folded,
  );
  // #976: the invite was refused — here or on another device — and the window it
  // drew is gone, not emptied: a declined invite lands in no state at all, and a
  // greyed pseudo-row is the very line the reader just took away. A window that
  // already joined is not an invite, and stays.
  if (kind === 'window_invite_declined') {
    if (at < 0 || windows[at].state !== 'invited') return untouched(windows);
    return {
      windows: windows.filter((_, index) => index !== at),
      row: null,
      changed: true,
    };
  }
  // A frame about a window nobody holds is dropped. Only the five window states
  // below may *create* a window, because only they mean «this channel exists
  // now»: a late `window_counts`, `members_seeded` or `topic_changed` for a
  // channel just parted used to materialise it again out of `blankWindow` — the
  // row came back with nothing in it but the name and 0 users, which is a window
  // the reader had already taken out of the list.
  if (at < 0 && !WINDOW_STATES.has(kind)) return untouched(windows);
  const base = at >= 0 ? windows[at] : blankWindow(network, name);
  const next = { ...base };
  let changed = false;
  let counts = false;
  let row: Message | null = null;
  const say = (body: string) => {
    row = {
      id: `local-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      windowId: base.id,
      author: '',
      time: clockOf(Date.now()),
      at: Date.now(),
      body,
      kind: 'system',
    };
  };

  switch (kind) {
    // The five window states. They are the only way a channel that is not in
    // `/boot` can appear: a join is asked for, then drawn when accepted.
    case 'window_pending':
    case 'window_invited':
    case 'joined':
    case 'join_failed':
    case 'kicked': {
      const state = typeof payload.state === 'string' ? payload.state : kind;
      next.state = state as WindowState;
      changed = true;
      if (kind === 'join_failed') {
        const reason = typeof payload.reason === 'string' ? payload.reason : t('live.refused');
        const numeric = payload.numeric === undefined ? '' : ` (${String(payload.numeric)})`;
        say(t('live.joinFailed', { name, reason, numeric }));
      }
      if (kind === 'kicked') {
        const by = typeof payload.by === 'string' ? payload.by : t('live.someone');
        const reason = typeof payload.reason === 'string' && payload.reason ? `: ${payload.reason}` : '';
        say(t('live.kicked', { by, name, reason }));
      }
      if (kind === 'window_invited') {
        const inviter = typeof payload.inviter === 'string' ? payload.inviter : t('live.someone');
        say(t('live.invited', { inviter, name }));
      }
      break;
    }
    case 'members_seeded': {
      const members = Array.isArray(payload.members) ? payload.members : [];
      next.members = membersFrom(members as { nick: string; modes?: string[] }[]);
      changed = true;
      break;
    }
    case 'window_counts': {
      // The server's own snapshot (#267): the counts AND the severity, which is
      // what a badge's colour means. «One boolean» was this client's summary of
      // four numbers the server had already ranked.
      Object.assign(next, foldCounts(payload));
      changed = true;
      counts = true;
      break;
    }
    case 'read_cursor_set': {
      // Read somewhere (this device or another): the window is read up to that
      // id, and the badge is the number the server just counted.
      next.unread = 0;
      next.mention = false;
      next.mentions = 0;
      next.severity = 'none';
      changed = true;
      break;
    }
    case 'topic_changed': {
      const topicPayload = payload.topic as
        | { text?: string; set_by?: unknown; set_at?: unknown }
        | undefined;
      next.topic = topicPayload?.text ?? '';
      // `set_by` arrives as a mask after a re-join (`tazzina!~u@host`): the nick
      // is the only part a reader recognises.
      const by = nickOf(topicPayload?.set_by);
      const at = typeof topicPayload?.set_at === 'string' ? topicPayload.set_at : undefined;
      if (by === undefined) delete next.topicBy;
      else next.topicBy = by;
      if (at === undefined) delete next.topicAt;
      else next.topicAt = at;
      changed = true;
      break;
    }
    default:
      return untouched(windows);
  }

  if (!changed) return untouched(windows);
  const copy = windows.slice();
  if (at >= 0) copy[at] = next;
  else copy.push(next);
  const badge =
    kind === 'read_cursor_set' ? Number(payload.badge_count ?? 0) : undefined;
  // A window the client had never seen: the relay joined its topics at connect
  // time, so it has to be told about this one or it would never carry a line.
  const opened =
    at < 0 && (kind === 'window_pending' || kind === 'joined' || kind === 'window_invited')
      ? { network, window: name }
      : undefined;
  return {
    windows: copy,
    row,
    changed: true,
    ...(counts ? { counts } : {}),
    ...(badge === undefined ? {} : { badge }),
    ...(opened === undefined ? {} : { opened }),
  };
}
