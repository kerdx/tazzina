import type { Isupport } from './isupport';
import type { Roster } from './members';
import type { UmodeRow } from './umodes';

export type WindowKind = 'channel' | 'dm' | 'server';

/**
 * What the user topic says about a window (§4). `pending` and `invited` are
 * windows that exist and are not in; `failed` and `kicked` are windows that were
 * in and are not; `joined` is the only state that carries traffic.
 */
export type WindowState = 'pending' | 'joined' | 'failed' | 'invited' | 'kicked' | 'closed';

/**
 * How urgent a window's unread tail is, high to low — `WindowCounts.severity/0`,
 * a closed set the server computes (`mention` beats `message` beats `event`
 * beats `none`). The colour of a badge is this, never a sum this client made up.
 */
export type Severity = 'mention' | 'message' | 'event' | 'none';

export interface Member {
  nick: string;
  /** IRC mode prefix (`@`, `+`, `%`, `~`), or '' for a plain member. */
  mode: string;
  /**
   * Where the prefix places this member on the window's ladder, highest is 0.
   * Present only on a list the session ordered (`roster::decorate`): a list the
   * webview assembled itself has no rung, and the rail then draws one column
   * without headings rather than guess one.
   */
  rank?: number;
}

export interface GrappaWindow {
  id: string;
  name: string;
  network: string;
  /** `/boot`'s numeric id: the WS verbs are keyed by it, the REST paths by the slug. */
  networkId?: number;
  kind: WindowKind;
  /** Absent until the wire says anything; `''` is «the server says: none». */
  topic?: string;
  /** The topic with the codes gone, and split into runs: the frame's, resolved. */
  topicPlain?: string;
  topicRuns?: Run[];
  /**
   * The network's ranks, highest first, and its channel-mode letters with the
   * kind each belongs to — both resolved in the fold (`crates/tazzina-core/src/
   * isupport.rs`) and delivered with the window. Before the 005 they are absent,
   * and every reader treats that as «the network has not spoken».
   */
  ranks?: string[];
  modes?: ModeLetter[];
  /** Who set it, and when, as the server spelled it. */
  topicBy?: string;
  topicAt?: string;
  unread: number;
  /** At least one unread row names the reader: `severity === 'mention'`. */
  mention: boolean;
  /** `window_counts.mentions`, exact below the server's scan cap — what `@N` counts. */
  mentions?: number;
  /** The server's own verdict on the unread tail; `none` when it is read up. */
  severity?: Severity;
  muted: boolean;
  e2e: boolean;
  pinned?: boolean;
  presence?: 'online' | 'offline' | null;
  /**
   * The nick **this network** knows the session by.
   *
   * One account can be on two networks under two names, so «is this row mine» and «what
   * may I do here» are questions per network (`state::OwnNicks`). The rust side stamps it
   * on every window it hands out; a window that predates that has only the session's nick.
   */
  ownNick?: string;
  lastActivity: string;
  /** The same instant as `lastActivity`, in ms: what the list sorts on. */
  lastAt?: number;
  /** Absent for a window that came from `/boot` before any state event. */
  state?: WindowState;
  /**
   * What the network advertised about itself (`isupport_changed`), shared by
   * every window on it because the facts are the network's: rank order, mode
   * letters, symbol sigils. Absent until the 005 lands, which is why every
   * reader falls back to the wide default instead of answering nothing.
   */
  isupport?: Isupport;
  /**
   * The channel's own mode set, as `channel_modes_changed` reports it: the
   * letters that are ON and the value each one carries (`k` a key, `l` a limit).
   * Absent until the 324 snapshot after JOIN, and `[]` is a real answer — a
   * modeless channel — which is why this is not the same thing as undefined.
   */
  channelModes?: { letters: string[]; params: Record<string, string | null> };
  /**
   * When the channel was made, as `channel_created` reports it: the 329's ISO 8601
   * UTC string, kept verbatim. Absent for a query or a network window, and absent
   * until the server sends the 329 — which is not the same as «made today».
   */
  channelCreatedAt?: string;
  /**
   * Our own user modes, per network, as `umode_changed` reports the set that is
   * **on**. Landed on the `$server` window because they are the network's, not a
   * channel's, and because that is where «i tuoi modi» is drawn.
   */
  umodes?: string[];
  /**
   * The letters the network says it would accept (`supported_umodes_changed`).
   * Absent until it says so: the dialog then shows only the modes we are in,
   * rather than a list of guesses.
   */
  supportedUmodes?: string[];
  members: Member[];
  /**
   * The roster as the session ordered it (`tazzina_doors::roster`): the members in
   * the column's order, the three headings as spans of that order, the `NAMES`
   * reading, and the member menu's policy. Absent on a window the seam has not
   * visited — a window with nobody in it, or one whose list the webview rewrote.
   */
  roster?: Roster;
  /**
   * The user-mode switches the network offered, each with the state it is in: the
   * two facts the wire keeps apart, resolved in `roster::umode_rows`.
   */
  umodeRows?: UmodeRow[];
}

export type MessageKind = 'message' | 'system';

export interface Attachment {
  kind: 'image' | 'file' | 'audio';
  name: string;
  meta: string;
  /** Rendered aspect ratio for an inline preview, e.g. 16 / 10. */
  ratio?: number;
}

/**
 * The event a system line was drawn from.
 *
 * The text in `Message.body` is a snapshot: it is written in the language that
 * was active when the row arrived. Keeping the event lets a thread re-read its
 * own system lines in the language the reader speaks now.
 */
export interface MessageEvent {
  kind: string;
  sender: string;
  meta?: Record<string, unknown>;
}

/**
 * One stretch of a body with the attributes that apply to it.
 *
 * Resolved in Rust (`crates/tazzina-core/src/mirc.rs`) and delivered with the row:
 * the webview draws runs, it does not parse control codes. A colour is already a
 * `#rrggbb`, or absent when the sender meant "the reader's own ink".
 */
export interface Run {
  text: string;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strikethrough: boolean;
  monospace: boolean;
  reverse: boolean;
  fg?: string;
  bg?: string;
}

/** One channel-mode letter this network has, as the fold classified it. */
export interface ModeLetter {
  letter: string;
  kind: 'a' | 'b' | 'c' | 'd';
  takesArgument: boolean;
}

export interface Message {
  id: string;
  windowId: string;
  author: string;
  /** The clock as it was first drawn; a row with `at` is re-rendered from it. */
  time: string;
  /**
   * The row's own instant, in epoch ms — `server_time` × 1000.
   *
   * Kept because the clock format is a **preference** (`time_format` / `hm` or
   * `hms`, and `date_format`): a row whose clock was frozen into a string when it
   * was built cannot answer a reader who moves the setting.
   */
  at?: number;
  body: string;
  /** The body with the codes gone — for copy, quote and the menu. */
  plain?: string;
  /** The body split into styled stretches, as the fold resolved it. */
  runs?: Run[];
  own?: boolean;
  kind?: MessageKind;
  e2e?: boolean;
  mention?: boolean;
  replyTo?: { author: string; body: string };
  /** Present on a system row that came from the wire, never on a local notice. */
  event?: MessageEvent;
  /**
   * The kind the server spelled, when it is not a `privmsg`: `notice` for the
   * server's own words or a client's answer, `action` for a `/me`. Absent on a
   * plain line and on anything this client drew itself.
   */
  wire?: string;
  attachment?: Attachment;
}

/**
 * The screen's own state: the windows in the list and the rows behind them.
 *
 * It lives here because three modules read it — the live reducer builds it, the
 * reconnect merge folds into it, and `App` holds it — and a shape declared twice
 * is a shape that drifts.
 */
export interface Room {
  windows: GrappaWindow[];
  messages: Message[];
}

export interface Identity {
  server: string;
  /** The nick a network shows, used to tell our own rows from the others'. */
  nick: string;
  /** The name the user topic carries: the account's, or `visitor:<id>`. */
  topicUser: string;
  version: string;
  protocol: number;
}
