import { clockOf } from './displayPrefs';
import { phrased } from './phrased';
import { DEFAULT_RANKS } from './isupport';
import { settle } from './thread';
import type { GrappaWindow, Member, Message, Room } from './types';
import type { Roster } from './members';
import type { SettingsPush } from './settingsPush';
import type { Arriving, Lost } from './e2eTraffic';
import type { Bundle, ServerFacts } from './serverFacts';
import type { Scan } from './directoryScan';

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
  /** The windows this frame minted or reopened: each one owes a topic. */
  opened?: { network: string; window: string }[];
  frame?: RustFrame;
  /** Ids the session's scrollback ceiling forgot: the shell lets go of the same rows. */
  trimmed?: string[];
}

/** The prefix order a grappa network advertises, most senior first. */
export const RANKS = DEFAULT_RANKS;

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
  list: { nick: string; modes?: string[]; rank?: number }[],
  ranks: readonly string[] = RANKS,
): Member[] {
  const seen = new Map<string, Member>();
  for (const row of list) {
    if (!row?.nick) continue;
    const member: Member = { nick: row.nick, mode: prefixOf(row.modes, ranks) };
    // A member the session placed keeps its rung; one this file assembled has
    // none, and the rail says so instead of inventing one.
    if (typeof row.rank === 'number') member.rank = row.rank;
    seen.set(row.nick, member);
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
  /**
   * The ids the session forgot when the scrollback passed its ceiling.
   *
   * The room is the shell's array and the ceiling is Rust's (`core::thread`), because
   * the count has to include the page `/boot` brought. So the fold names what it let
   * go, and `withLine` drops exactly those.
   */
  trimmed?: string[];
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
  /** The windows that are new to the client: their topics are not subscribed yet. */
  opened?: { network: string; window: string }[];
  /**
   * A pairing push (§4g): a rendezvous offered to the account's other devices, the
   * doorbell that the other side posted message `seq` (the payload itself is a REST
   * read the two sides alone can make), or the close and its reason.
   */
  e2ePairing?:
    | { kind: 'offered'; rendezvousId: string; curve: string; expiresAt: string }
    | { kind: 'message'; rendezvousId: string; seq: number; from: string }
    | { kind: 'closed'; rendezvousId: string; reason: string };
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
   * channel, which is the only thing that can correct a client's own ledger. The
   * rows arrive ordered and runged, with the spans and the gate the window is
   * drawn with — this answer replaces a list whole, so it needs the same delivery
   * a window gets (`roster::with_roster`).
   */
  names?: {
    network: string;
    channel: string;
    members: Record<string, unknown>[];
    roster?: Roster;
  };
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
    // Pairing: three pushes, one field, distinguished by the tag the fold kept — the
    // doorbell carries no payload, and a pane that expected one would wait for a
    // message the server never sends on the socket.
    case 'pairing_offered':
      return field({
        e2ePairing: {
          kind: 'offered',
          rendezvousId: frame.rendezvousId as string,
          curve: frame.curve as string,
          expiresAt: frame.expiresAt as string,
        },
      } as Applied);
    case 'pairing_message':
      return field({
        e2ePairing: {
          kind: 'message',
          rendezvousId: frame.rendezvousId as string,
          seq: frame.seq as number,
          from: frame.from as string,
        },
      } as Applied);
    case 'pairing_closed':
      return field({
        e2ePairing: {
          kind: 'closed',
          rendezvousId: frame.rendezvousId as string,
          reason: frame.reason as string,
        },
      } as Applied);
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
    ...(rust.opened === undefined || rust.opened.length === 0 ? {} : { opened: rust.opened }),
    ...(rust.trimmed === undefined ? {} : { trimmed: rust.trimmed }),
  };
  return withFrame(base, rust.frame);
}

export function applyLive(line: LiveLine, windows: GrappaWindow[]): Applied {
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
    // A channel topic's join reply carries the window's snapshot (#267), and that
    // half is not read here any more: the relay folds it into an `applied` line
    // (`tazzina_core::state::join_reply`) that arrives beside the reply. What is
    // left of a reply in this shell is the refusal, which is a sentence.
    return untouched(windows);
  }

  // A raw frame is not this shell's business any more: Tauri and `/dev/stream` fold
  // it before sending, and a frame that arrived here unbounded is one no door will
  // ever send. Ignoring it is safer than a second, half-sized fold.
  return untouched(windows);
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
export function withLine(room: Room, line: LiveLine): Room {
  const applied = applyLive(line, room.windows);
  const rows = [...(applied.row ? [applied.row] : []), ...(applied.rows ?? [])];
  const forgotten = applied.trimmed ?? [];
  if (!applied.changed && rows.length === 0 && forgotten.length === 0) return room;
  const kept = forgotten.length === 0 ? room.messages : without(room.messages, forgotten);
  return {
    windows: applied.windows,
    messages: rows.reduce((messages, row) => settle(messages, row), kept),
  };
}

/** The room without the rows the session's ceiling let go. */
function without(messages: Message[], ids: string[]): Message[] {
  const gone = new Set(ids);
  const kept = messages.filter((message) => !gone.has(message.id));
  return kept.length === messages.length ? messages : kept;
}
