import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Chat } from './components/Chat';
import { DirectoryDialog } from './components/DirectoryDialog';
import type { Scan } from './directoryScan';
import { Onboarding } from './components/Onboarding';
import { ArchiveDialog } from './components/ArchiveDialog';
import {
  boot as fetchBoot,
  roomPage,
  peerAvatar as fetchPeerAvatar,
  displayPrefs as fetchDisplayPrefs,
  commandCount,
  messageCount as fetchMessageCount,
  meTheme,
  notice as sendNotice,
  logout,
  probe,
  notify as raiseNotification,
  setLocale as tellShell,
  join as joinChannel,
  rejoin as rejoinChannel,
  members as fetchMembers,
  me as fetchMe,
  part as partChannel,
  readCursor,
  sendMessage,
  uploadFile,
  notifyAdd,
  notifyRemove,
  declineInvite,
  aliases as aliasesOf,
  e2eEngine,
  slashCommands as fetchSlashCommands,
  slashParse,
  compose,
} from './api';
import { fileToB64 } from './upload';
import { emptyWatch, foldWatch, isWatched } from './watch';
import type { WatchState } from './watch';
import { NO_OFFERS } from './dcc';
import { avatarKey, dataUrlOf, pruneAvatars } from './avatars';
import { applyDisplayPrefs, DEFAULT_DISPLAY_PREFS, setLivePrefs } from './displayPrefs';
import { applyServerTheme, variablesOf } from './serverTheme';
import type { DisplayPrefs } from './displayPrefs';
import type { DccState } from './dcc';
import { applyLive, blankWindow, membersFrom, withLine } from './live';
import { movesRoster } from './members';

import { storage } from './storage';
import type { E2eLine } from './e2eLines';
import { conversationFrom, SERVER_WINDOW } from './boot';
import type { NetworkRef } from './boot';
import { mergeBoot } from './resync';
import {
  TOPIC_KEY,
  parseBook,
  topicsToRemember,
  withKnownTopics,
  withTopic,
} from './topics';
import type { TopicBook } from './topics';
import { LAST_KEY, openingServer } from './serverBook';
import { lettersFor } from './banlist';
import { announce, resolve } from './e2eTraffic';
import type { Arrivals } from './e2eTraffic';
import { answerOf } from './highlights';
import type { Answer } from './highlights';
import { openSocket } from './socket';
import {
  capLocal,
  drawableRows,
  dropRow,
  dropRows,
  dropWindow,
  markClosed,
  markRead,
  newestId,
  nextCursor,
  oldestId,
  optimisticRow,
  pageExhausted,
  settle,
  mergePage,
  lineCopies,
  withPage,
  withoutSealedTwins,
  withUnread,
} from './thread';
import type { Connection } from './socket';
import {
  DISPLAY_KEY,
  applyScales,
  neighbourOf,
  drawnWindows,
  readDisplay,
  serialiseDisplay,
} from './settings';
import { LOCALE_KEY, currentLocale, initialLocale, setLocale, t } from './i18n';
import { isChannelName, sameName } from './isupport';
import type { Locale } from './i18n';
import type { Display } from './settings';

import type { AliasTable } from './alias';
import { withText } from './slash';
import type { Slash } from './slash';
import { notificationOf, shouldNotify } from './notify';
import { answerOf as hostAnswerOf, askLine, hostMask } from './userhost';
import type { Answer as HostAnswer } from './userhost';
import { hostKey, whoisHost, whoisSummary } from './whois';
import { LUSERS_SECTIONS, systemLine } from './systemLine';
import type { SettingsPush } from './settingsPush';
import type { Bundle, ServerFacts } from './serverFacts';
import { closingLine, visibilityLine } from './presence';
import { lusersTarget } from './lusersTarget';
import { THEME_KEY, applyStyle, applyTheme, initialTheme, styleOfTheme, themeMeta } from './theme';
import type { Theme } from './theme';
import type { GrappaWindow, Identity, Message, Room } from './types';

type Stage =
  | { at: 'door' }
  | {
      at: 'chat';
      identity: Identity;
      note: string;
      token?: string;
    };

function clock(): string {
  // 24 hours in both languages: `en-GB` keeps `09:05`, and a row has the width
  // for that, not for `9:05 AM`.
  const tag = currentLocale() === 'en' ? 'en-GB' : 'it-IT';
  return new Date().toLocaleTimeString(tag, { hour: '2-digit', minute: '2-digit' });
}

/** A lookup answer, drawn as a row of the thread (`STATE` §4.12): built from the
 * event, never from a cooked sentence, so a language switch re-reads it. */
function answerRow(
  windowId: string,
  suffix: string,
  kind: string,
  sender: string,
  meta: Record<string, unknown>,
): Message {
  return {
    id: `local-${Date.now()}-${suffix}`,
    windowId,
    author: '',
    time: clock(),
    body: systemLine(kind, sender, meta) ?? sender,
    kind: 'system',
    event: { kind, sender, meta },
  };
}

/** A line the client writes itself — never a message, and shaped like one so the
 * thread can say "questa non è partita" instead of nothing. */
function systemRow(windowId: string, body: string): Message {
  return {
    id: `local-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    windowId,
    author: '',
    time: clock(),
    body,
    kind: 'system',
  };
}

export function App() {
  const [theme, setTheme] = useState<Theme>(() =>
    initialTheme({
      fromUrl: new URLSearchParams(window.location.search).get('theme'),
      stored: storage.getItem(THEME_KEY),
      prefersDark: window.matchMedia('(prefers-color-scheme: dark)').matches,
    }),
  );
  // The list's order and shape: read before the first paint, written on every
  // change, so a reload keeps what a reader chose.
  const [display, setDisplay] = useState<Display>(() => {
    // A display stored before the palette and the grammar were split has no `style`:
    // the palette the reader chose is the only evidence of the look they had, so
    // `macos-*` reads as Apple's grammar and `irssi-*` as the terminal — nobody's
    // screen changes under them on the upgrade (`theme.ts::styleOfTheme`).
    const palette = initialTheme({ stored: storage.getItem(THEME_KEY) });
    return readDisplay(storage.getItem(DISPLAY_KEY), styleOfTheme(palette));
  });
  // The language the app speaks. Read before the first paint, and written back
  // on every change, like the theme: the door must already be translated.
  const [locale, setLocaleState] = useState<Locale>(() =>
    initialLocale({
      fromUrl: new URLSearchParams(window.location.search).get('lang'),
      stored: storage.getItem(LOCALE_KEY),
      fromBrowser: navigator.language,
    }),
  );
  // The default entry is what the door opens on, not the last address used:
  // somebody with two servers asked for one of them to be the one it starts on.
  const [server, setServer] = useState(() => openingServer(display.startup));
  const [stage, setStage] = useState<Stage>({ at: 'door' });
  const [room, setRoom] = useState<Room>({ windows: [], messages: [] });
  /**
   * The rows this client wrote itself: cards, refusals, the line the reader just
   * typed before the server answered for it.
   *
   * They are kept apart from the server's because they are not the archive's: no
   * `room_page` will ever answer them back, and a page that replaced
   * `room.messages` would take them with it. Written *now*, so their place in a
   * thread is after the server's rows — which is also what keeps them at the
   * bottom while «carica i precedenti» prepends above them.
   */
  const [local, setLocal] = useState<Message[]>([]);
  /**
   * The pages this session has already drawn, one per window.
   *
   * The room holds one window's page (`room_page`), so without this a click on a
   * window the reader just left is a round trip to the archive before a single row
   * appears — which is what «i messaggi vengono caricati molto lenti» was. A cached
   * page paints at once and the request that follows only corrects it.
   *
   * Bounded by the same ceiling as everything else: a page is 50 rows, and a session
   * that has opened forty windows holds forty pages, not the archive.
   */
  const pages = useRef(new Map<string, Message[]>());
  /** Windows whose page is being asked for, so a fast double click asks once. */
  const paging = useRef(new Set<string>());
  /**
   * Let go of everything this client keeps per window: its own rows, its cached page, its
   * read cursor and whether its scrollback ran out.
   *
   * The window id is `network/#name`, so a channel left and joined again has **the same
   * id**: whatever a cache kept under it came back as a lie about the visit before.
   */
  const forgetWindow = useCallback((windowId: string) => {
    setLocal((current) => current.filter((row) => row.windowId !== windowId));
    cursors.current.delete(windowId);
    pages.current.delete(windowId);
    memberAge.current.delete(windowId);
    rosterEpoch.current.delete(windowId);
    setNoOlder((current) => {
      if (!(windowId in current)) return current;
      const next = { ...current };
      delete next[windowId];
      return next;
    });
  }, []);

  const keepLocal = useCallback(
    (rows: Message[]) => setLocal((current) => capLocal([...current, ...rows])),
    [],
  );
  const forgetLocal = useCallback(
    (id: string) => setLocal((current) => dropRow(current, id)),
    [],
  );
  /** `/me`'s badge: the number the server counts, not one this client adds up. */
  const [badge, setBadge] = useState(0);
  /**
   * The server's display preferences, held as state so a change redraws the
   * thread: the clock format is read at render time (`displayPrefs.formatClock`),
   * and the store alone would change nothing already on screen.
   */
  const [prefs, setPrefs] = useState<DisplayPrefs>(DEFAULT_DISPLAY_PREFS);
  /** Whether the server has ever stored a display map for this subject. */
  const [prefsPersisted, setPrefsPersisted] = useState(false);
  /** Windows whose older page is being fetched, so the thread can say so. */
  const [loadingOlder, setLoadingOlder] = useState<string | null>(null);
  /** Windows whose scrollback has run out: no more «carica i precedenti». */
  const [noOlder, setNoOlder] = useState<Record<string, boolean>>({});
  /**
   * How many rows each window holds, as `GET …/messages/count?after=0` counts
   * them (§5e). The count goes through the same filter the pages do, so the
   * remainder after subtracting what the thread holds is the number of rows
   * «Carica i precedenti» would still bring — a fact where a short page was a
   * guess. Read per window and refreshed with each page back.
   */
  const [totals, setTotals] = useState<Record<string, number>>({});
  /** The channel directory pane is open. */
  const [directoryOpen, setDirectoryOpen] = useState(false);
  /** Which network it was opened from: the row that asked, not a guess. */
  const [directoryNetwork, setDirectoryNetwork] = useState<string | null>(null);
  /**
   * The `/LIST` scan of that network, as the three pushes report it.
   *
   * A scan is a background job whose only word is those frames — `POST …/refresh`
   * answers `202` and nothing else — so the pane reads its progress from here,
   * and the counter below is what makes it re-read the snapshot when the scan is
   * over.
   */
  const [directoryScan, setDirectoryScan] = useState<Scan>({ status: 'idle' });
  const [directorySignal, setDirectorySignal] = useState(0);
  /**
   * The network the pane is on, for the socket handler.
   *
   * The handler is bound once per session, so it cannot read the state above: it
   * compares the push's slug against this ref and drops the news of a scan the
   * pane is not showing.
   */
  const directoryNetworkRef = useRef<string | null>(null);
  /** The archive pane is open: what a network keeps and no longer shows. */
  const [archiveOpen, setArchiveOpen] = useState(false);
  /**
   * Bumped by `archive_changed`/`archive_purged`: the pane re-reads the listing.
   *
   * A counter rather than the payload, because the pane wants one thing from the
   * news — read `/archive` again — and two purges in a row are two reads. The
   * target rides along only so a purge of the row under the cursor can be told
   * apart from a listing that grew.
   */
  const [archiveSignal, setArchiveSignal] = useState(0);
  /**
   * The protocol the server speaks, or null while the probe is in flight.
   *
   * Read once per session from the public `/api/config`: a feature whose event
   * only exists above a floor must not be drawn on a server below it, or the
   * shell offers a button that can never be answered. `null` keeps every gate
   * open — an unknown protocol is not an old one (`protocol.ts`).
   */
  const [protocol, setProtocol] = useState<number | null>(null);
  /** Routes whose avatar has been asked for already, so a rerender asks once. */
  const avatarAsked = useRef(new Set<string>());
  /** The socket the composer writes verbs to; null between sessions. */
  const connection = useRef<Connection | null>(null);
  /**
   * The room as the socket handler must see it.
   *
   * A frame arrives outside React's render cycle, and the handler is bound once
   * per session; reading `room` from the closure would apply every event to the
   * windows as they were at connect time.
   */
  const latest = useRef<Room>({ windows: [], messages: [] });
  /**
   * `/boot`'s id → slug pairs, kept beside the room.
   *
   * The wire names a network by number (`query_windows_list` keys its map by
   * it) and a window by slug, and a network with no window at all has no other
   * way to be named. They arrive with the door's boot and again on every
   * resync, so a DM on a network the boot only half-filled can still land.
   */
  const networks = useRef<NetworkRef[]>([]);
  /** A window the app just created and wants shown; `seq` re-fires on a repeat. */
  const [focus, setFocus] = useState<{ id: string; seq: number } | null>(null);
  const focusSeq = useRef(0);
  /** The window the last verb was asked from, for a refusal that names none. */
  const lastVerb = useRef<GrappaWindow | null>(null);
  /**
   * The window each **question** was asked from, by the verb that asks it.
   *
   * A reply names a person or a channel, never the window the reader typed in — so the
   * answer has to remember it. One shared «last verb» was not that memory: a `/kick` sent
   * after a `/whois` moved the card into the wrong thread, and filed the host under the
   * wrong network, which a later «banna host» then sent to the wire as a stranger's mask.
   */
  const askedFrom = useRef<Record<string, GrappaWindow | null>>({});
  /**
   * The encrypted messages on their way, per network (§4l).
   *
   * State and not rows: an announcement is about plumbing, and a thread that
   * grew a line per announcement would be narrating it. It is closed by the
   * message that lands or by a `_lost`, and what the header shows is the count.
   */
  const [arrivals, setArrivals] = useState<Arrivals>({});
  /**
   * The last `/who` answer, kept until it is closed.
   *
   * `who_reply` is an ephemeral frame: the server keeps nothing, and the table
   * is the whole of it. The rows still land in the thread where the question was
   * asked; this is the same roster with the columns a `/who` actually has.
   */
  const [whoAnswer, setWhoAnswer] = useState<{
    target: string;
    users: Record<string, unknown>[];
  } | null>(null);
  /**
   * The host of every nick a WHOIS has answered for, keyed `network/nick`.
   * A ban mask needs it, and a member list never carries it: `banhost` and
   * `kickban` are grey until this map knows the machine.
   */
  const [hosts, setHosts] = useState<Record<string, string>>({});
  /**
   * Every peer avatar the server has, drawn as a data URL and keyed by the
   * **route** the wire named (`/networks/:id/peer_avatar/:slug`).
   *
   * By route and not by nick: two networks can hold a peer of the same name, and
   * the route is what the server's own cache is keyed by. Asked once per route —
   * a `404` is the ordinary answer for a peer that never answered a CTCP AVATAR,
   * so a miss is forgotten and a later `whois_avatar_ready` may try again.
   */
  const [peerAvatars, setPeerAvatars] = useState<Record<string, string>>({});
  /**
   * The live state of each network, keyed by slug — what the socket last said.
   *
   * `connection_state_changed` carries the row `/networks` would answer with, so
   * the badge moves on the event instead of on a round trip; `connection_progress`
   * adds the transient `connecting` that no state event has. `/boot` is a
   * snapshot, so this map is the only place a park taken on another device shows
   * without a reload.
   */
  const [netStates, setNetStates] = useState<Record<string, string>>({});
  /** A credential's `keep_nick`, as the socket last reported it. */
  // Every `e2e_request`/`e2e_request_gone` bumps this. The consent table is a REST
  // read by design, so the fold's whole job is to say «re-read it» — a counter is
  // the smallest honest form of that, and the pane re-reads only while it is open.
  const [consentPing, setConsentPing] = useState(0);
  // The last setting another device changed, as the fold handed it over: `null` is a
  // value there (§4d), which is why this is not a diff to merge but a statement to
  // draw.
  const [settingsPush, setSettingsPush] = useState<SettingsPush | null>(null);
  /**
   * What the server says about itself: the operator's block (`server_settings_changed`)
   * and the front-end bundle it serves (`bundle_hash`). Neither is written here —
   * every key of the block has a door of its own — so both are facts the settings
   * pane draws, and the pane keeps its own read for the case no push has landed.
   */
  const [serverFacts, setServerFacts] = useState<ServerFacts | null>(null);
  /**
   * `presence_error` by network id: the server's own word that its tracking list
   * is full. A state, not a row — the watchlist pane draws it beside the network
   * it concerns, because the nick whose dot never lights is the row that needs it.
   */
  const [watchErrors, setWatchErrors] = useState<Record<string, string>>({});
  /**
   * The NickServ verdict per network **slug**, as `session_identity_changed`
   * reports it. Keyed by slug rather than by the frame's numeric id because the
   * window header reads it, and a window knows its network by name.
   */
  const [identities, setIdentities] = useState<
    Record<string, { account: string | null; identified: boolean }>
  >({});
  const [bundle, setBundle] = useState<Bundle | null>(null);
  const [keepNick, setKeepNick] = useState<{ slug: string; keepNick: boolean } | undefined>(
    undefined,
  );
  /**
   * The watch lists and their presence, pushed on the user topic
   * (`notify_list`, `presence_snapshot`, `presence_changed`) and keyed by
   * network id: the socket is the live truth, the REST list is only the
   * write path's answer, so a cold boot still costs two requests.
   */
  const [watch, setWatch] = useState<WatchState>(emptyWatch);
  /** The watch state as the callbacks see it, without re-creating them per push. */
  const watchRef = useRef<WatchState>(emptyWatch);
  watchRef.current = watch;
  /**
   * The nick we are, as the wire last said it.
   *
   * Not `stage.identity.nick`: that one is read at the door and is part of what
   * the socket effect is built from, so changing it would tear the connection
   * down. A rename (`own_nick_changed`, `POST …/nick`, NickServ regaining it for
   * us) must change the nick without reconnecting — and this is what decides
   * «is this row mine» in every window, so it is state (the screen) with a ref
   * beside it (the socket handler, which is bound once per session).
   */
  const [ownNick, setOwnNick] = useState<string | null>(null);
  const ownNickRef = useRef<string | null>(null);
  /**
   * The DCC offers the session is holding, keyed by window id.
   *
   * An offer is not window state (`CLIENT_PROTOCOL.md` §4b): it is filed under
   * the window the payload names and it never mints one. The socket pushes it
   * once and the resolution once, so this map is fed by `dcc.ts::foldDcc` and by
   * nothing else — a banner that stayed up after a decision taken on another
   * device would be a button whose answer is `404 not_held`.
   */
  const [offers, setOffers] = useState<DccState>(NO_OFFERS);
  /**
   * The offers as the door last answered them, and the queue that keeps two folds
   * in the order the frames arrived: the fold is Rust's (`compose.rs::fold_dcc`),
   * so it is a round trip, and an answer applied out of order would draw a banner
   * whose decision has already happened.
   */
  const offersRef = useRef<DccState>(NO_OFFERS);
  const dccChain = useRef<Promise<void>>(Promise.resolve());
  /**
   * The nick we are, for the callbacks that build a row.
   *
   * A function and not a value: these callbacks outlive the render they were
   * made in, and a rename lands between two of them.
   */
  const selfNick = () =>
    ownNickRef.current ?? (stage.at === 'chat' ? stage.identity.nick : '');
  /**
   * The nick **this window's** network knows the session by.
   *
   * `selfNick()` is one string for the account, and a session can be attached to several
   * networks at once: a row drawn with another network's nick belongs to somebody else,
   * and `settle` then cannot pair it with the echo — the reader's own line was drawn
   * twice, once as a stranger's.
   */
  const ownNickOf = (window: GrappaWindow | undefined) => window?.ownNick ?? selfNick();
  /**
   * The keyword highlights grappa holds for this account.
   *
   * Not a preference and not a badge: it is server state, `/watch`-ish, and it
   * has **no broadcast** — every mutation answers with the whole list and the
   * screen shows that answer. Absent at the door, where there is no account.
   */
  const [highlights, setHighlights] = useState<string[] | null>(null);
  /**
   * The command aliases, `name → expansion`.
   *
   * Read over REST when the session starts and kept for the whole session: the
   * map is the identity's, it has no broadcast, and the only thing it feeds is
   * the expansion in front of the parser (`alias.ts`). An empty map is the normal
   * state of an account that never defined one.
   */
  const [aliases, setAliases] = useState<AliasTable>({});
  /** The words Tab offers: `tazzina_doors::slash::commands`, read once. */
  const [slashWords, setSlashWords] = useState<string[]>([]);
  /** Why the last highlight write was refused, in the server's own words. */
  const [highlightError, setHighlightError] = useState<string | null>(null);
  /** One `watchlist` push still waiting for its answer, keyed by its own ref. */
  const highlightWaiters = useRef(new Map<string, (answer: Answer | null) => void>());
  const highlightSeq = useRef(0);
  /**
   * One `watchlist` push, correlated by a ref this side chose (`hi-…`, against
   * the relay's numbers). Resolves `null` when there is no socket or no answer
   * within the timeout: a spinner that never stops is worse than a slot that
   * comes back empty, and the caller shows the refusal it got.
   */
  const askHighlights = useCallback(
    (push: { action: 'list' | 'add' | 'del'; pattern?: string }) =>
      new Promise<Answer | null>((resolve) => {
        const socket = connection.current;
        const reference = `hi-${highlightSeq.current}`;
        highlightSeq.current += 1;
        function settle(answer: Answer | null) {
          clearTimeout(timer);
          highlightWaiters.current.delete(reference);
          resolve(answer);
        }
        const timer = setTimeout(() => settle(null), 8_000);
        highlightWaiters.current.set(reference, settle);
        const line = JSON.stringify({ type: 'watchlist', ...push, ref: reference });
        if (!socket?.send(line)) settle(null);
      }),
    [],
  );
  /** The answer to one of those pushes, before the reducer ever sees the line. */
  const settleHighlight = useCallback((line: unknown) => {
    const frame = line as { type?: string; ref?: unknown; payload?: unknown } | null;
    if (frame?.type !== 'reply' || typeof frame.ref !== 'string') return false;
    const waiter = highlightWaiters.current.get(frame.ref);
    if (!waiter) return false;
    const answer = answerOf(frame.payload);
    if (answer?.kind === 'patterns') {
      setHighlights(answer.patterns);
      setHighlightError(null);
    } else if (answer?.kind === 'refused') {
      setHighlightError(answer.reason);
    }
    waiter(answer);
    return true;
  }, []);
  /** The list as the server keeps it: asked when the socket is up, not before. */
  const loadHighlights = useCallback(() => {
    void askHighlights({ action: 'list' }).then((answer) => {
      if (answer?.kind === 'patterns') setHighlights(answer.patterns);
    });
  }, [askHighlights]);
  const onHighlightSet = useCallback(
    (pattern: string, watching: boolean) => {
      setHighlightError(null);
      void askHighlights({ action: watching ? 'del' : 'add', pattern });
    },
    [askHighlights],
  );

  /**
   * One `resolve_userhost` ask still waiting for its answer, keyed by its ref.
   *
   * The nick travels with the waiter: the reply says `user`/`host` and nothing
   * about whom it is about, so the ask that is still open is the only thing that
   * knows which row of `hosts` the answer belongs to.
   */
  const hostWaiters = useRef(
    new Map<string, { network: string; nick: string; settle: (answer: HostAnswer | null) => void }>(),
  );
  const hostSeq = useRef(0);
  /**
   * Ask the server for a nick's host, out of its own cache.
   *
   * The answer is the point: `not_cached` is a fact (`whois` it first), not a
   * hole to fill with a wildcard. Resolves `null` when there is no socket or no
   * answer in time, so a caller never waits on a spinner that cannot end.
   */
  const askHost = useCallback(
    (window: GrappaWindow, nick: string) => {
      const networkId = window.networkId;
      if (networkId === undefined) return Promise.resolve<HostAnswer | null>(null);
      return new Promise<HostAnswer | null>((resolve) => {
        const socket = connection.current;
        const reference = `uh-${hostSeq.current}`;
        hostSeq.current += 1;
        function settle(answer: HostAnswer | null) {
          clearTimeout(timer);
          hostWaiters.current.delete(reference);
          resolve(answer);
        }
        const timer = setTimeout(() => settle(null), 8_000);
        hostWaiters.current.set(reference, { network: window.network, nick, settle });
        if (!socket?.send(askLine(networkId, nick, reference))) settle(null);
      });
    },
    [],
  );
  /** The answer to one of those asks, before the reducer ever sees the line. */
  const settleHost = useCallback(
    (line: unknown) => {
      const frame = line as { type?: string; ref?: unknown; payload?: unknown } | null;
      if (frame?.type !== 'reply' || typeof frame.ref !== 'string') return false;
      const waiter = hostWaiters.current.get(frame.ref);
      if (!waiter) return false;
      const answer = hostAnswerOf(frame.payload);
      // A host is worth keeping: the next right-click offers «Banna host»
      // without a second round trip, and the two ban rows stop being grey.
      if (answer?.kind === 'host') {
        setHosts((current) => ({
          ...current,
          [hostKey(waiter.network, waiter.nick)]: answer.host,
        }));
      }
      waiter.settle(answer);
      return true;
    },
    [],
  );

  useEffect(() => {
    latest.current = room;
  }, [room]);

  useEffect(() => {
    applyTheme(document.documentElement, theme);
    storage.setItem(THEME_KEY, theme);
  }, [theme]);

  useEffect(() => {
    storage.setItem(DISPLAY_KEY, serialiseDisplay(display));
  }, [display]);

  // Density and text size reach the whole document, the door included, so they
  // are attributes on the root like the theme — not a style on one pane, or a
  // menu rendered in a portal would come out at the old size.
  useEffect(() => {
    applyScales(document.documentElement, display);
  }, [display.density, display.type]);

  // The grammar is its own axis: `data-skin` comes from this state and never from
  // the palette, so any of the eighteen palettes can be worn in any of the three.
  useEffect(() => {
    applyStyle(document.documentElement, display.style);
  }, [display.style]);

  useEffect(() => {
    setLocale(locale);
    storage.setItem(LOCALE_KEY, locale);
    document.documentElement.lang = locale;
    // The window is not the only surface with words in it: the tray has two.
    void tellShell(locale).catch(() => {
      // A browser has no tray, and the dev shell answers anyway.
    });
  }, [locale]);

  /** When each window's member list was last read, for the refresh guard. */
  const memberAge = useRef(new Map<string, number>());
  /**
   * How many membership rows each window has seen.
   *
   * The fold is the ledger and a `GET …/members` is a seed: an answer that was asked for
   * before a `join`/`part`/`kick`/`:mode` landed is older news, and applying it put the
   * departed member back in the rail until the next frame.
   */
  const rosterEpoch = useRef(new Map<string, number>());

  /**
   * Read one window's member list.
   *
   * The socket keeps it honest from there — `mode`, `join`, `part` and `kick`
   * rows are what change it — so this is the seed for a window the join burst never
   * reached, and the refresh behind the menu row.
   */
  const loadMembers = useCallback(
    (window: GrappaWindow) => {
      if (stage.at !== 'chat' || !stage.token) return;
      memberAge.current.set(window.id, Date.now());
      // The answer is only worth applying if no membership row landed meanwhile.
      const epoch = rosterEpoch.current.get(window.id) ?? 0;
      void fetchMembers(stage.identity.server, stage.token, window.network, window.name)
        .then((reply) => {
          if ((rosterEpoch.current.get(window.id) ?? 0) !== epoch) return;
          const list = membersFrom(reply.members ?? []);
          // The answer is ordered and grouped by the door; the count beside it is
          // the same list, so the two cannot describe different people.
          setRoom((current) => ({
            ...current,
            windows: current.windows.map((candidate) =>
              candidate.id === window.id
                ? { ...candidate, members: list, roster: reply.roster }
                : candidate,
            ),
          }));
        })
        .catch(() => {
          // A member list that cannot be read is not a reason to hide the window.
        });
    },
    [stage],
  );

  // **No fan-out at the cold start.** Each channel subscription's join burst carries the
  // roster (`members_seeded`, then one event per change — `docs/STATE.md` §3), so a read
  // per window was N requests for an answer the socket already had — against the rule
  // that a cold boot is two requests — and each one could overwrite a `join` that arrived
  // while it was in flight. A window the burst never reached is read when it is opened
  // (`onRead`) or when the menu asks.

  // `/me`, the second request of a cold boot: the badge and the per-window
  // counters. They are the server's numbers — a client that counts its own rows
  // cannot know what happened while it was closed.
  useEffect(() => {
    if (stage.at !== 'chat' || !stage.token) return;
    let cancelled = false;
    void fetchMe(stage.identity.server, stage.token)
      .then((state) => {
        if (cancelled) return;
        setBadge(state.badge_count ?? 0);
        setRoom((current) => ({ ...current, windows: withUnread(current.windows, state) }));
      })
      .catch(() => {
        // A badge that cannot be read is not a reason to hide the session.
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stage]);

  /**
   * `/me` again, once a burst has finished.
   *
   * `window_counts` carries one window's counters and never the badge, so a
   * morning's worth of frames used to leave the icon badge on whatever the last
   * `read_cursor_set` said. The counters are per window and the badge is the
   * subject's own sum, and only a read can answer it — one read, after the burst,
   * instead of one per frame. The timer is a ref because a burst is many frames
   * in one tick: each re-arms it, and the last one is the only one that fires.
   */
  const badgeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const refreshBadge = useCallback(() => {
    if (stage.at !== 'chat' || !stage.token) return;
    if (badgeTimer.current !== null) clearTimeout(badgeTimer.current);
    const server = stage.identity.server;
    const token = stage.token;
    badgeTimer.current = setTimeout(() => {
      badgeTimer.current = null;
      void fetchMe(server, token)
        .then((state) => {
          setBadge(state.badge_count ?? 0);
          setRoom((current) => ({ ...current, windows: withUnread(current.windows, state) }));
        })
        .catch(() => {
          // Same as the cold read: a badge that cannot be read is not an error
          // the reader has to see.
        });
    }, 400);
  }, [stage]);
  useEffect(
    () => () => {
      if (badgeTimer.current !== null) clearTimeout(badgeTimer.current);
    },
    [],
  );

  /**
   * A socket that came back has a hole in it, and only the server can fill it.
   *
   * The answer to "what did I miss" is the cold boot's own question, so it is
   * the cold boot's two requests — `/boot` and `/me`, never a read per channel.
   * `mergeBoot` folds them into the room on screen rather than replacing it:
   * windows keep their counters, their members and their state, and every row
   * already drawn stays where it was read.
   */
  /**
   * The last topic the wire carried for each channel.
   *
   * `/boot` has no topics and there is no request that asks for one, so the
   * only moment a topic is known is the push that announces it. Keeping the
   * answer is what makes it survive a reload; `withKnownTopics` only fills the
   * windows the wire has said nothing about, so a fresh push always wins.
   */
  const topics = useRef<TopicBook | null>(null);
  const rememberTopics = useCallback((server: string, windows: GrappaWindow[]) => {
    if (topics.current === null) topics.current = parseBook(storage.getItem(TOPIC_KEY));
    let book = topics.current;
    for (const missed of topicsToRemember(windows, server, book)) {
      book = withTopic(book, server, missed.network, missed.channel, missed.topic);
    }
    if (book === topics.current) return;
    topics.current = book;
    try {
      storage.setItem(TOPIC_KEY, JSON.stringify(book));
    } catch {
      // A cache that cannot be written is a cache for this session only.
    }
  }, []);

  /**
   * Leave: revoke the session, then go back to the door.
   *
   * `DELETE /auth/logout` is the door's own verb and it answers 204 — the
   * absence of an error is the whole answer. The reader is returned to the door
   * **whatever** the call does: sitting in a chat whose token the server may
   * already have forgotten is worse than leaving on a failed request, and the
   * next login replaces the token anyway.
   */
  const leave = useCallback(() => {
    if (stage.at === 'chat' && stage.token) {
      void logout(stage.identity.server, stage.token).catch(() => {
        /* the door is still the right place to be */
      });
    }
    setStage({ at: 'door' });
  }, [stage]);

  const resync = useCallback(() => {
    if (stage.at !== 'chat' || !stage.token) return;
    const base = stage.identity.server;
    const token = stage.token;
    void Promise.all([fetchBoot(base, token), fetchMe(base, token)])
      .then(([payload, state]) => {
        const fresh = conversationFrom(payload);
        networks.current = fresh.networks;
        if (topics.current === null) topics.current = parseBook(storage.getItem(TOPIC_KEY));
        setRoom((current) => {
          const merged = mergeBoot(current, fresh);
          // The room holds the rows of the window being read, and `/boot` answers
          // every window's: the rest are a page nobody asked for, and a page is
          // asked for when that window is opened.
          const at = reading.current?.id;
          const messages =
            at === undefined
              ? merged.messages
              : merged.messages.filter((row) => row.windowId === at);
          const windows = withUnread(merged.windows, state);
          return {
            ...merged,
            messages,
            windows: withKnownTopics(windows, base, topics.current ?? {}),
          };
        });
        rememberTopics(base, fresh.windows);
        setBadge(state.badge_count ?? 0);
      })
      .catch(() => {
        // A hole that cannot be filled now is filled by the next return, or by
        // «carica i precedenti». No line in the thread for a request nobody saw.
      });
  }, [rememberTopics, stage]);

  /**
   * The same read, coalesced.
   *
   * `channels_changed` carries nothing and `network_attached`/`network_detached`
   * carry no state, so each of them means «read `/boot` and `/me` again» — and a
   * burst of them (a cold session attaching five networks, a reconnect's window
   * sweep) used to be a burst of read pairs. One pair, 300 ms after the last
   * frame: the surfaces are absolute, so the answer to the burst is the answer to
   * its last event, and the confirmations a channel accrues in between ride the
   * windows the read returns rather than a second request.
   *
   * A dropped socket is *not* debounced: `resync` stays what a hole is healed
   * with, because there is nothing to wait for and the reader is looking at it.
   */
  const resyncTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const resyncSoon = useCallback(() => {
    if (resyncTimer.current !== null) clearTimeout(resyncTimer.current);
    resyncTimer.current = setTimeout(() => {
      resyncTimer.current = null;
      resync();
    }, 300);
  }, [resync]);
  useEffect(
    () => () => {
      if (resyncTimer.current !== null) clearTimeout(resyncTimer.current);
    },
    [],
  );

  // The socket. One relay, one reducer, and every row it produces is a row the
  // server said — nothing is invented optimistically.
  //
  // Built from the session's *identity* — address, token, topic user — and not
  // from the `stage` object: the nick is read here once to seed `ownNick`, and a
  // rename must not tear the connection down. The address, the token and the
  // user are the three things a reconnect would change, so they are the whole
  // dependency list.
  const sessionServer = stage.at === 'chat' ? stage.identity.server : null;
  const sessionToken = stage.at === 'chat' ? (stage.token ?? null) : null;
  const sessionUser = stage.at === 'chat' ? stage.identity.topicUser : null;
  const sessionNick = stage.at === 'chat' ? stage.identity.nick : null;
  // The server's own look, read once per session and hung on the root as two
  // attributes: a mention row is drawn deep inside the thread and a nick's
  // colour inside that, so a preference that is the same for every row belongs
  // on the document rather than on every row's props. A failure leaves the
  // defaults — the thread draws as it did before the read, and nothing invented.
  useEffect(() => {
    if (sessionServer === null || sessionToken === null) return;
    void probe(sessionServer)
      .then((info) => setProtocol(info.protocol))
      .catch(() => {
        /* an unknown protocol is not an old one: the gates stay open */
      });
    // The account's theme, before the first row is drawn: a gallery theme is
    // server state, and a session that opened on the local palette would repaint
    // under the reader's eyes.
    void meTheme(sessionServer, sessionToken)
      .then((pair) => {
        const slot = themeMeta(theme).scheme === 'dark' ? (pair.dark ?? pair.light) : (pair.light ?? pair.dark);
        // The projection onto this shell's tokens is `theme_model::theme_variables`
        // and it rides on the row: applying a theme is a write, not a translation.
        const variables = variablesOf(slot);
        if (variables === null) return;
        applyServerTheme(document.documentElement, variables);
      })
      .catch(() => {
        /* no theme is a palette, not an error */
      });
    void fetchDisplayPrefs(sessionServer, sessionToken)
      .then((answer) => {
        applyDisplayPrefs(document.documentElement, answer.display_prefs);
        // The two formats are read at render time (`displayPrefs.formatClock`),
        // so the tree has to re-render for a row already on screen to obey them:
        // the store changes here, and this state is what redraws the thread.
        setLivePrefs(answer.display_prefs);
        setPrefs(answer.display_prefs);
        setPrefsPersisted(answer.persisted);
      })
      .catch(() => {
        /* the door and the thread keep the built-in look */
      });
    // `theme` is read for its scheme only: which slot applies depends on the
    // palette the reader is on, and a switch repaints through the pane.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionServer, sessionToken]);
  /**
   * `strip_formatting` seeds the local `display.format` once per session.
   *
   * The same decision has two keepers: the server's key, which every device
   * reads, and this client's own `display.format`, which the thread consults per
   * row. The server value **seeds** — and only when the subject has actually
   * stored a display map (`persisted`), because an unstored default is not a
   * choice anybody made. In between, the local value wins: it is the one the
   * reader just moved, and the pane writes both so they cannot drift.
   */
  useEffect(() => {
    if (!prefsPersisted) return;
    const wanted = prefs.strip_formatting ? 'strip' : 'render';
    setDisplay((current) => (current.format === wanted ? current : { ...current, format: wanted }));
  }, [prefs, prefsPersisted]);

  /**
   * An encrypted line, landing where it was sent.
   *
   * The window id is `network/channel` or `network/peer` — the same ids `/boot` gives —
   * and a conversation that does not exist yet is created here: the line is the proof
   * that somebody wrote, and dropping it because no window happened to be open would
   * throw away the only copy this client has of it. `e2e` marks the window, which is
   * what draws the lock and the «cifrata» in the subtitle.
   */
  const landE2e = useCallback((line: E2eLine) => {
    const id = line.window;
    const networkId = latest.current.windows.find(
      (window) => window.network === line.network,
    )?.networkId;
    const row: Message = {
      // The `msgid` is the sender's, and pairs with the device: two peers may pick the
      // same one, so the nick is part of the id a row is deduplicated by.
      id: `e2e-${line.peer}-${line.msgid}`,
      windowId: id,
      author: line.own
        ? ownNickOf(latest.current.windows.find((window) => window.id === id))
        : line.peer,
      time: clock(),
      at: Date.now(),
      body: line.body,
      kind: 'message',
      // The msgid is what pairs this line with the archive's sealed row: the cipher is
      // what grappa holds, the plaintext is what this device holds, and only the msgid
      // is on both sides.
      event: { kind: 'e2e_plain', sender: line.peer, meta: { msgid: line.msgid } },
    };
    setRoom((current) => ({
      ...current,
      windows: current.windows.some((window) => window.id === id)
        ? current.windows.map((window) =>
            window.id === id ? { ...window, e2e: true } : window,
          )
        : [
            ...current.windows,
            {
              ...blankWindow(line.network, line.channel ?? line.peer),
              e2e: true,
              ...(networkId === undefined ? {} : { networkId }),
            },
          ],
    }));
    // A decrypted line is not the archive's: grappa keeps the ciphertext, and the
    // plaintext exists on this device only. So it is a local row like a card, and a
    // page that replaced the room's rows would take it with it.
    setLocal((current) =>
      current.some((held) => held.id === row.id) ? current : [...current, row],
    );
  }, []);

  useEffect(() => {
    if (sessionServer === null || sessionToken === null || sessionUser === null) return;
    // A new session starts from the nick the door was told, and every rename
    // from here on arrives as `own_nick_changed`.
    ownNickRef.current = sessionNick;
    setOwnNick(sessionNick);
    const live = openSocket(
      { server: sessionServer, token: sessionToken, user: sessionUser },
      {
        onLine: (line) => {
          // A `watchlist` answer carries the ref of the push that asked, so it
          // is settled before the reducer: it is a reply to this window, not a
          // row for a thread.
          if (settleHighlight(line)) return;
          // Same rule for a `resolve_userhost` answer: a reply to this window,
          // not a row for a thread.
          if (settleHost(line)) return;
          // The relay joins every topic before it says `ready`, which is the
          // first moment a push on the user topic can be answered at all.
          if ((line as { type?: string } | null)?.type === 'ready') {
            loadHighlights();
            // The alias map is REST, not a push: read once, when the session is
            // real. A failure leaves the map empty and every line unexpanded,
            // which is what an account with no aliases looks like anyway.
            void aliasesOf(sessionServer, sessionToken)
              .then((answer) => setAliases(answer.aliases ?? {}))
              .catch(() => setAliases({}));
            // The same read, once: the words Tab offers are the door's table,
            // and a shell that kept its own copy is how the two drifted.
            void fetchSlashCommands()
              .then((answer) => setSlashWords(answer.commands ?? []))
              .catch(() => setSlashWords([]));
            return;
          }
          const frame = line as Parameters<typeof applyLive>[0];
          // Read once against the mirror for the effects below (a badge, a
          // whois, a notification), and applied again inside the updater: only
          // the second answer is committed, derived from the state React is
          // about to hand over. The mirror lags a render, and two frames in one
          // tick would otherwise both start from it — which is how `joined`
          // used to be undone by `window_pending`.
          // Nothing to fold with: the door sent the answer, and the two numbers the
          // frame used to need (`ownNick`, the network pairs) live in the session now.
          const applied = applyLive(frame, latest.current.windows);
          // A membership row moves the roster, so a `GET …/members` asked for before it is
          // older news: the epoch is what keeps the answer from undoing the frame.
          if (applied.row !== null && applied.row !== undefined && movesRoster(applied.row)) {
            const seen = rosterEpoch.current;
            seen.set(applied.row.windowId, (seen.get(applied.row.windowId) ?? 0) + 1);
          }
          if (applied.severed) {
            setStage({ at: 'door' });
            return;
          }
          if (applied.ownNick) {
            // A rename, and it changes what «mine» means everywhere: the nick is
            // state for the screen and a ref for this handler, which is bound
            // once per session. Nothing reconnects — the socket is the same one.
            ownNickRef.current = applied.ownNick.nick;
            setOwnNick(applied.ownNick.nick);
            setRoom((current) => ({ ...current, nick: applied.ownNick?.nick ?? null }));
          }
          if (applied.badge !== undefined) setBadge(applied.badge);
          if (applied.networkState) {
            const { slug, state } = applied.networkState;
            setNetStates((current) => ({ ...current, [slug]: state }));
          }
          // A switch moved on another device: the settings pane draws it from
          // here instead of re-reading `/networks` on a frame it did not ask for.
          if (applied.keepNick) setKeepNick(applied.keepNick);
          if (applied.e2eRequest) setConsentPing((count) => count + 1);
          if (applied.settingsPush) setSettingsPush(applied.settingsPush);
          if (applied.identity) {
            // The frame names the network by id; every window names it by slug.
            const { networkId, account, identified } = applied.identity;
            const slug =
              networks.current.find((network) => network.id === networkId)?.slug ??
              latest.current.windows.find((window) => window.networkId === networkId)?.network;
            if (slug !== undefined) {
              setIdentities((current) => ({ ...current, [slug]: { account, identified } }));
            }
          }
          if (applied.presenceError) {
            const { networkId, detail } = applied.presenceError;
            setWatchErrors((current) => ({ ...current, [String(networkId)]: detail }));
          }
          if (applied.serverFacts) setServerFacts(applied.serverFacts);
          if (applied.bundle) setBundle(applied.bundle);
          if (applied.progress) {
            // `connecting` is the only value worth drawing: `connected` arrives on
            // its own state event, and a progress frame that outlived it would
            // pulse a network that is already up.
            const { slug, state } = applied.progress;
            setNetStates((current) => ({ ...current, [slug]: state }));
          }
          if (applied.names) {
            // The roster the server answered with, in the window that asked. The
            // member list is this client's ledger, and this is the one moment it
            // is replaced rather than patched: a `/names` is a question about the
            // present, and an answer that disagreed wins. The order and the rungs
            // are the door's (`roster::with_roster` decorates a names answer like a
            // window), so the spans the column draws with arrive with the rows.
            const { network, channel, members, roster } = applied.names;
            const asked = latest.current.windows.find(
              (window) =>
                window.network === network &&
                sameName(window.name, channel, window.isupport?.casemapping),
            );
            if (asked) {
              const list = membersFrom(
                members.map((row) => ({
                  nick: typeof row.nick === 'string' ? row.nick : '',
                  modes: Array.isArray(row.modes) ? row.modes.map(String) : undefined,
                  rank: typeof row.rank === 'number' ? row.rank : undefined,
                })),
              );
              setRoom((current) => ({
                ...current,
                windows: current.windows.map((window) =>
                  window.id === asked.id ? { ...window, members: list, roster } : window,
                ),
              }));
              const nicks = list.map((member) => `${member.mode}${member.nick}`).join(' ');
              say(
                asked,
                nicks === ''
                  ? t('commands.namesEmpty', { channel: asked.name })
                  : t('commands.names', { channel: asked.name, nicks }),
              );
            }
          }
          if (applied.inviteAck) {
            // The ack names the channel, so the confirmation lands in the window
            // it is about, not in the one the verb was typed in (`/invite alice
            // #altro` from a conversation). A window this client does not hold is
            // a row with nowhere to go: the INVITE itself rides the channel topic,
            // and that window is not subscribed.
            const { network, channel, peer } = applied.inviteAck;
            const at = latest.current.windows.find(
              (window) =>
                window.network === network &&
                sameName(window.name, channel, window.isupport?.casemapping),
            );
            if (at) say(at, t('app.inviteAck', { peer, channel: at.name }));
          }
          if (applied.noSuchNick) {
            // The 401 that produced this is also kept by the server as a `notice`
            // row, in the query it belongs to — so this is the fallback, not the
            // main road: a conversation this client holds no server row for (the
            // encrypted one, which lives here) would otherwise hear nothing, and
            // a nick nobody holds deserves a word rather than silence.
            const { network, nick } = applied.noSuchNick;
            const at =
              latest.current.windows.find(
                (window) =>
                  window.network === network &&
                  window.kind === 'dm' &&
                  // The network's own fold, not JavaScript's: `É` and `é` are one
                  // name upstream and two here, which is how a 401 landed on
                  // nobody's conversation.
                  sameName(window.name, nick, window.isupport?.casemapping),
              ) ??
              latest.current.windows.find(
                (window) => window.network === network && window.name === SERVER_WINDOW,
              );
            if (at) say(at, t('live.noSuchNick', { nick }));
          }
          if (applied.directory) {
            // The push names its network, and the pane shows one: a scan of
            // another network is not this pane's news. When it is this one, the
            // line follows the frames, and the end of a scan is a read of the
            // snapshot — the frames carry no rows at all.
            const { network, scan } = applied.directory;
            setDirectoryScan((current) =>
              network === (directoryNetworkRef.current ?? '') ? scan : current,
            );
            if (scan.status === 'done' && network === (directoryNetworkRef.current ?? '')) {
              setDirectorySignal((tick) => tick + 1);
            }
          }
          if (applied.archiveChanged) {
            // Only the pane reads the archive, and it reads it when it is open:
            // the counter is bumped whether or not it is, because the pane
            // refetches on mount anyway.
            setArchiveSignal((tick) => tick + 1);
          }
          if (applied.networksChanged) {
            // Three frames with one instruction: re-read the surfaces that own the
            // answer (`network_attached`/`network_detached` carry no state, and
            // `channels_changed` carries nothing at all). The same two requests a
            // dropped socket is healed with — coalesced, because a burst of these
            // frames is one change seen three ways.
            resyncSoon();
          }
          if (applied.watch) setWatch((current) => foldWatch(current, applied.watch ?? {}));
          if (applied.dcc) {
            const payload = applied.dcc ?? {};
            dccChain.current = dccChain.current
              .then(() => compose<DccState>('dccFold', { state: offersRef.current, payload }))
              .then((next) => {
                offersRef.current = next;
                setOffers(next);
              })
              .catch(() => {
                /* an offer that could not be folded leaves the banner where it was */
              });
          }
          // A topic the wire just named is the only moment it is known: this is
          // where it gets kept for the next reload.
          rememberTopics(sessionServer, applied.windows);
          if (applied.whois) {
            const { target, bundle } = applied.whois;
            const at = askedFrom.current['whois'] ?? null;
            const host = whoisHost(bundle);
            if (host !== null && at) {
              setHosts((current) => ({ ...current, [hostKey(at.network, target)]: host }));
            }
            // The bundle already names the route when the peer's avatar was
            // cached before the question: ask for it now, and the card draws a
            // picture instead of a monogram.
            const route = avatarKey(
              typeof bundle.avatar_url === 'string' ? bundle.avatar_url : null,
            );
            if (route !== null) loadPeerAvatar(route);
            if (at) {
              // The answer lands where the question was asked, as a card the
              // thread scrolls with: a whois is a row you scroll back to.
              const card: Message = {
                id: `local-${Date.now()}-whois`,
                windowId: at.id,
                author: '',
                time: clock(),
                body: whoisSummary(target, bundle),
                kind: 'system',
                event: { kind: 'whois', sender: target, meta: bundle },
              };
              keepLocal([card]);
            }
          }
          if (applied.peerAvatar) {
            // The avatar arrived after the card did. Two things happen: the bytes
            // are fetched (once per route), and every whois card of that person
            // on that network learns the route it was missing — the card is a row
            // in a thread, and a row that cannot be patched would stay a monogram
            // until the next `/whois`.
            const { network, nick, route } = applied.peerAvatar;
            loadPeerAvatar(route);
            setRoom((current) => {
              const mine = new Set(
                current.windows
                  .filter((window) => window.network === network)
                  .map((window) => window.id),
              );
              let touched = false;
              const messages = current.messages.map((message) => {
                if (message.event?.kind !== 'whois') return message;
                if (message.event.sender !== nick || !mine.has(message.windowId)) {
                  return message;
                }
                touched = true;
                return {
                  ...message,
                  event: {
                    ...message.event,
                    meta: { ...(message.event.meta ?? {}), avatar_url: route },
                  },
                };
              });
              return touched ? { ...current, messages } : current;
            });
          }
          if (applied.whowas) {
            // The answer lands where the question was asked, like a whois: the
            // verb names a person, not a window.
            const at = askedFrom.current['whowas'] ?? null;
            if (at) {
              const { target, bundle } = applied.whowas;
              const card = answerRow(at.id, 'whowas', 'whowas', target, bundle);
              keepLocal([card]);
            }
          }
          if (applied.banlist) {
            // One row per mask: a ban list is a set, and a single row carrying
            // forty masks is a row nobody reads. An empty list still says so —
            // silence would look like the command did nothing.
            const at = askedFrom.current['banlist'] ?? null;
            if (at) {
              const { channel, mode, entries } = applied.banlist;
              // The letters this *network* will answer a list query for, read off
              // its own 005: the switcher offers what exists, never what seems.
              const letters = lettersFor(at.isupport);
              const cards =
                entries.length === 0
                  ? [
                      answerRow(at.id, 'banlist-empty', 'banlist', channel, {
                        channel,
                        mode,
                        empty: true,
                        first: true,
                        letters,
                      }),
                    ]
                  : entries.map((entry, index) =>
                      answerRow(at.id, `banlist-${index}`, 'banlist', channel, {
                        channel,
                        mode,
                        entry,
                        ...(index === 0 ? { first: true, letters } : {}),
                      }),
                    );
              keepLocal(cards);
            }
          }
          if (applied.e2eArriving) {
            setArrivals((current) => announce(current, applied.e2eArriving!));
          }
          if (applied.e2eLost) {
            const { network, fromDid, msgid } = applied.e2eLost;
            setArrivals((current) => resolve(current, { network, fromDid, msgid }));
          }
          if (applied.e2eWhole) {
            const { network, fromDid, msgid } = applied.e2eWhole;
            setArrivals((current) => resolve(current, { network, fromDid, msgid }));
            // The ratchet lives in the shell — a webview has no business holding one —
            // so the frame goes over as it arrived and what comes back is a line or a
            // sentence. A refusal leaves the row in the queue, which is where a retry
            // finds it: the one thing not to do here is invent a plaintext.
            void e2eEngine(
              sessionServer,
              sessionToken,
              network,
              sessionUser ?? undefined,
              [frame],
            )
              .then((pass) => {
                for (const line of pass.lines) landE2e(line);
                for (const note of pass.notes) {
                  const at = latest.current.windows.find(
                    (window) => window.network === network && window.name === SERVER_WINDOW,
                  );
                  if (at) say(at, t(note.key, note.params));
                }
              })
              .catch(() => {
                // Nothing to tell the reader: the row is still queued and the next
                // launch tries again. A sentence here would be a promise this client
                // cannot keep.
              });
          }
          if (applied.who) {
            // A roster is a set, and a set read as one row is unreadable: one
            // row per member, and a row that says so when nothing matched.
            const at = askedFrom.current['who'] ?? null;
            if (at) {
              const { target, users } = applied.who;
              const cards =
                users.length === 0
                  ? [answerRow(at.id, 'who-empty', 'who', target, { target, empty: true })]
                  : users.map((user, index) =>
                      answerRow(
                        at.id,
                        `who-${index}`,
                        'who',
                        typeof user.nick === 'string' ? user.nick : target,
                        { user },
                      ),
                    );
              keepLocal(cards);
              // …and the same answer as a table, which is the shape it has:
              // columns, sortable, and closed once it has been read.
              setWhoAnswer({ target, users });
            }
          }
          if (applied.lusers) {
            // Twelve integers do not fit one row, so the snapshot is read as
            // three: who is here, what serves them, and the tallies.
            //
            // Two arrivals, one answer: a snapshot the reader asked for goes where
            // they typed it, and the one grappa **pushes at connect** goes to that
            // network's own window. Without the second half the push had nowhere
            // to land and was dropped (`lusersTarget.ts`).
            const { counts, network } = applied.lusers;
            const to = lusersTarget(
              askedFrom.current['lusers'] ?? null,
              latest.current.windows,
              network,
            );
            if (to !== null) {
              const cards = LUSERS_SECTIONS.map((section) =>
                answerRow(to, `lusers-${section}`, 'lusers', section, { section, counts }),
              );
              keepLocal(cards);
            }
          }
          if (applied.error) {
            // A refused verb has no window of its own: it lands where it was
            // asked for, which is the window the last verb was sent from.
            const at = lastVerb.current;
            if (at) say(at, `rifiutato: ${applied.error}`);
            else {
              // No verb asked for it, so it was a subscription the server
              // refused. The topic names the window when it is a channel's; the
              // user topic names none, and a refused user topic means no
              // counters, no query list and no window state will ever arrive, so
              // it is said in the first window rather than swallowed.
              const refused = applied.refused;
              // Property narrowing does not survive into the `find` closure:
              // the two fields travel as locals, or `tsc` reads them as
              // possibly undefined inside it.
              const refusedWindow = refused?.window;
              const refusedNetwork = refused?.network;
              const where = refusedWindow
                ? latest.current.windows.find(
                    (window) =>
                      sameName(window.name, refusedWindow, window.isupport?.casemapping) &&
                      (refusedNetwork === undefined || window.network === refusedNetwork),
                  )
                : latest.current.windows[0];
              if (where) say(where, `sottoscrizione rifiutata: ${applied.error}`);
            }
          }
          const rowWindow = applied.row
            ? applied.windows.find((candidate) => candidate.id === applied.row?.windowId)
            : undefined;
          if (
            shouldNotify({
              row: applied.row,
              window: rowWindow,
              // The nick of the network the line is on: a mention on the second network
              // is not a mention of the account's first nick.
              me: ownNickOf(rowWindow),
              hidden: document.hidden,
              alerts: display.notify,
            }) &&
            applied.row
          ) {
            const window = applied.windows.find(
              (candidate) => candidate.id === applied.row?.windowId,
            );
            if (window) {
              const { title, body } = notificationOf(applied.row, window);
              void raiseNotification(title, body);
            }
          }
          // Every window the frame brought into being or reopened owes a topic: the
          // relay joined what it knew at connect time, so a conversation minted by a
          // push from another device would carry nothing until it was clicked.
          for (const opened of applied.opened ?? []) {
            connection.current?.send(
              JSON.stringify({ type: 'open', network: opened.network, window: opened.window }),
            );
            askedTopic.current.add(`${opened.network}/${opened.window}`);
          }
          // One window's counters are not the badge: the subject's total is a sum
          // only `/me` can make, so the read is re-armed (and coalesced) here.
          if (applied.counts) refreshBadge();
          // Every answer is committed, not only the ones that moved a window: the fold
          // ships rows (`mentions_bundle`, `server_reply`, an away confirmation, a
          // recovery step) and window state (`supported_umodes_changed` is *not* a change
          // of ours) on frames whose windows are untouched — and bailing on `changed`
          // threw them away. `withLine` is the guard: it answers the same room when a
          // frame has no row, no rows and nothing trimmed.
          setRoom((current) => withLine(current, frame));
        },
        // The first open is this session's own; a later one is a socket that
        // went away and came back, and the session has a hole to fill. The
        // topics asked for are asked again: a reconnect has the same hole.
        onReopen: () => {
          askedTopic.current.clear();
          resync();
          // Nothing broadcasts the highlight list, so a reconnect only knows
          // it again by asking.
          loadHighlights();
        },
      },
    );
    connection.current = live;
    // The two things a page says about itself, and the server cannot see: whether
    // this tab is in the foreground (`visibility`, which gates push and drives
    // auto-away through the server's own 30 s debounce) and the moment it goes
    // away (`client_closing`, so `:ws_all_hidden` fires now rather than later).
    // The state is said once on open — a socket that never speaks leaves the
    // server believing a hidden window is in front of the reader.
    const tellVisibility = () => {
      connection.current?.send(visibilityLine(!document.hidden));
    };
    const tellClosing = () => {
      connection.current?.send(closingLine());
    };
    tellVisibility();
    document.addEventListener('visibilitychange', tellVisibility);
    window.addEventListener('pagehide', tellClosing);
    return () => {
      document.removeEventListener('visibilitychange', tellVisibility);
      window.removeEventListener('pagehide', tellClosing);
      connection.current = null;
      live.close();
    };
  }, [
    loadHighlights,
    rememberTopics,
    resync,
    settleHighlight,
    sessionServer,
    sessionToken,
    sessionUser,
    sessionNick,
    refreshBadge,
    resyncSoon,
  ]);

  /**
   * What the thread draws: the archive's rows, then this client's own.
   *
   * Merging here and not at each call site is the point of keeping them apart — one
   * place knows the order, and it is the one that also knows the two lists.
   */
  const threadRows = useMemo(
    () => drawableRows(withoutSealedTwins(room.messages, local), local),
    [room.messages, local],
  );

  // The pictures follow the rows. A whois card is the only row that draws one, so
  // the cache is pruned on the routes the drawn rows still name — the same
  // ceiling the rows have, and the reason a session that pages through a hundred
  // nicks no longer keeps a hundred base64 strings for rows it dropped.
  //
  // A route the prune let go is also forgotten by `avatarAsked`: the row may come
  // back with `?before=`, and a picture that never asks twice would leave the card
  // with a monogram for the rest of the session.
  useEffect(() => {
    const keep: (string | null)[] = [];
    for (const row of threadRows) {
      const route = row.event?.meta?.avatar_url;
      keep.push(typeof route === 'string' ? route : null);
    }
    setPeerAvatars((current) => {
      const pruned = pruneAvatars(current, keep);
      if (pruned === current) return current;
      for (const route of Object.keys(current)) {
        if (pruned[route] === undefined) avatarAsked.current.delete(route);
      }
      return pruned;
    });
  }, [threadRows]);

  const say = useCallback(
    (window: GrappaWindow, body: string) => {
      // A sentence this client writes — a refusal, a note — is a local row: nothing
      // asked the server for it, and no page will bring it back.
      keepLocal([systemRow(window.id, body)]);
    },
    [keepLocal],
  );

  /**
   * Ask the wire again for a channel's topic.
   *
   * A topic is only ever said on the per-channel snapshot, and that snapshot
   * rides the join: a connect-time burst the page was not ready for, or one the
   * relay lost, leaves the bar empty for good — the server has nothing else to
   * send. Measured on grappa 1.7.0: a second `phx_join` on a topic the socket
   * already holds is answered `ok` and re-sends `topic_changed` (members and
   * modes with it), so asking costs one control line and no request at all.
   *
   * Once per window per session: the id goes in a set, so a bar that stays empty
   * because the server really has no topic does not ask on every render, and a
   * reconnect clears the set because it has the same hole.
   */
  const askedTopic = useRef<Set<string>>(new Set());
  const askTopic = useCallback((window: GrappaWindow) => {
    if (askedTopic.current.has(window.id)) return;
    const sent = connection.current?.send(
      JSON.stringify({ type: 'open', network: window.network, window: window.name }),
    );
    if (sent) askedTopic.current.add(window.id);
  }, []);

  /**
   * Tell the socket a window is gone, and release its topic.
   *
   * The mirror of `askTopic`, and the half that was missing: a `/part` took the
   * window off the list and left the session subscribed, so the server went on
   * pushing rows into a window nobody draws, and a tile for it could come back
   * with them. Best effort — a refused line is a topic that outlives its window,
   * and nothing the reader needs to hear about.
   */
  const releaseWindow = useCallback((window: GrappaWindow) => {
    connection.current?.send(
      JSON.stringify({ type: 'leave', network: window.network, window: window.name }),
    );
  }, []);

  /**
   * One verb on the socket. The reply arrives as a row on the channel topic, so
   * nothing is written to the thread here — the row is the confirmation.
   */
  const onVerb = useCallback(
    (window: GrappaWindow, event: string, payload: Record<string, unknown>) => {
      // `kickban` is the menu's word, not the protocol's: it is a ban and a kick
      // asked in that order, and the ban must leave first so the kick cannot
      // race it.
      const banAndKick = (withMask: Record<string, unknown>) => {
        const mask = String(withMask.mask ?? '');
        if (mask === '') return;
        const line = (name: string, body: Record<string, unknown>) =>
          JSON.stringify({
            type: 'verb',
            event: name,
            network: window.networkId,
            payload: { channel: withMask.channel, ...body },
          });
        connection.current?.send(line('ban', { mask }));
        connection.current?.send(
          line('kick', { nick: withMask.nick, reason: withMask.reason ?? '' }),
        );
      };
      // `banhost` is the same story with one half: the mask is already built.
      const one = (withMask: Record<string, unknown>) => {
        const wire = event === 'banhost' ? 'ban' : event;
        if (window.networkId === undefined) {
          say(window, t('app.verbNoNetwork', { event: wire, network: window.network }));
          return;
        }
        lastVerb.current = window;
        // The same window, filed under the verb that asked: an answer is looked up by its
        // own question and not by whichever verb came last.
        askedFrom.current[wire] = window;
        if (wire !== event) askedFrom.current[event] = window;
        const line = JSON.stringify({
          type: 'verb',
          event: wire,
          network: window.networkId,
          // The window's own network travels beside the id: `away` is the one verb
          // whose wire payload names the network by **slug**, and the parser that
          // builds a verb's payload has no slug to give. Every other verb ignores it.
          payload: { ...withMask, slug: window.network },
        });
        if (!connection.current?.send(line)) {
          say(window, t('app.verbNoSocket', { event: wire }));
        }
      };
      const send = (withMask: Record<string, unknown>) => {
        if (event === 'kickban') banAndKick(withMask);
        else one(withMask);
      };

      // The two ban rows of a member menu carry a mask built from a host, and a
      // host is not in the member list. An empty mask therefore means «ask»:
      // `resolve_userhost` answers from the server's cache, and a `not_cached`
      // refusal is shown instead of banning `*!*@`.
      if ((event === 'banhost' || event === 'kickban') && String(payload.mask ?? '') === '') {
        const nick = String(payload.nick ?? '');
        if (window.networkId === undefined) {
          say(window, t('app.verbNoNetwork', { event, network: window.network }));
          return;
        }
        void askHost(window, nick).then((answer) => {
          if (answer === null || answer.kind !== 'host') {
            say(window, t('app.hostUnresolved', { nick }));
            return;
          }
          send({ ...payload, mask: hostMask(answer.host) });
        });
        return;
      }
      send(payload);
    },
    [askHost, say, t],
  );

  /** The window the reader is looking at: the one whose cursor we keep moving. */
  const reading = useRef<GrappaWindow | null>(null);
  /** The last cursor written per window, so a cursor is not sent twice. */
  const cursors = useRef(new Map<string, number>());

  /**
   * Write the read cursor for a window, once per row.
   *
   * The cursor is `newestId`, i.e. "I have read up to here", and the guard keeps
   * a re-render from posting the same id again. A refused write (a DM with no
   * query window, §5l) forgets itself, so the next row tries again instead of
   * leaving the window permanently unreadable.
   */
  const writeCursor = useCallback(
    (window: GrappaWindow, newest: number | null) => {
      if (stage.at !== 'chat' || !stage.token) return;
      // A network is not a channel: `/read-cursor` on it would be a 404 with a
      // window's name on it, and a server window has no unread to clear anyway.
      if (window.kind === 'server') return;
      const id = nextCursor(cursors.current, window.id, newest);
      if (id === null) return;
      cursors.current.set(window.id, id);
      void readCursor(stage.identity.server, stage.token, window.network, window.name, id).catch(
        () => {
          cursors.current.delete(window.id);
        },
      );
    },
    [stage],
  );

  /**
   * Fetch a peer's avatar once and keep it as a data URL, keyed by the route.
   *
   * The route wants a bearer and an `<img>` cannot send one, so the bytes come
   * through the shell and land in state as a string: no second authenticated
   * request, nothing to leak. A miss is forgotten rather than cached — `404` is
   * what a peer that never answered a CTCP AVATAR gives, and the same peer may
   * answer later, which is exactly what `whois_avatar_ready` announces.
   */
  const loadPeerAvatar = useCallback(
    (route: string) => {
      if (stage.at !== 'chat' || !stage.token) return;
      if (avatarAsked.current.has(route)) return;
      avatarAsked.current.add(route);
      void fetchPeerAvatar(stage.identity.server, stage.token, route)
        .then((avatar) =>
          setPeerAvatars((current) => ({ ...current, [route]: dataUrlOf(avatar) })),
        )
        .catch(() => {
          avatarAsked.current.delete(route);
        });
    },
    [stage],
  );

  /**
   * Ask the server how many rows a window holds (`?after=0`), so the thread can
   * say how much is left instead of guessing from a short page. One request per
   * answered page: a count is a fact with a moment, not a live figure, and the
   * label it feeds is a number of rows, not a subscription.
   */
  const readTotal = useCallback(
    (window: GrappaWindow) => {
      if (stage.at !== 'chat' || !stage.token) return;
      void fetchMessageCount(stage.identity.server, stage.token, window.network, window.name, 0)
        .then((counted) =>
          setTotals((current) => ({ ...current, [window.id]: counted.count })),
        )
        .catch(() => {
          // A window whose count cannot be read keeps the plain label: paging
          // back still works, it just cannot say how much is left.
        });
    },
    [stage],
  );

  /**
   * A window was opened: clear the badge, and remember it as the one being read.
   *
   * The cursor itself is not written here. At the instant a window opens its
   * thread is still empty — history has not answered yet — and a client that
   * wrote "read up to nothing" every time a channel was clicked is exactly how
   * an unread count comes back from the dead. The write rides the messages
   * instead, in the effect below.
   */
  const onRead = useCallback(
    (window: GrappaWindow) => {
      if (stage.at !== 'chat' || !stage.token) return;
      reading.current = window;
      // A window you cannot see is not being read: no badge is cleared and no
      // cursor moves while the app sits behind another one.
      if (document.hidden) return;
      // A network is not a channel: there is nobody in it to list, nothing to
      // mark read and no cursor to move. Its thread is still asked for below —
      // that is where the server's own news lives — but nothing else about it is
      // a conversation.
      if (window.kind !== 'server') {
        // A list read half a minute ago is still true enough: the socket carries
        // the changes, and asking on every click would be a request per click.
        const read = memberAge.current.get(window.id) ?? 0;
        if (Date.now() - read > 30_000) loadMembers(window);
        setRoom((current) => ({ ...current, windows: markRead(current.windows, window.id) }));
        setBadge((count) => Math.max(0, count - window.unread));
        writeCursor(window, newestId(latest.current.messages, window.id));
      }
      // The thread of the window being read *is* the room's rows: one page per window,
      // and the one this session drew last time is painted first. The request that
      // follows is not what makes the rows appear, it is what keeps them true — a
      // window that was read while the reader was elsewhere has rows this client never
      // appended (`live.ts` only appends to the window being read).
      const cached = pages.current.get(window.id);
      if (cached !== undefined) {
        setRoom((current) => ({
          ...current,
          messages: withPage(current.messages, window.id, cached),
        }));
      }
      // The page is asked for either way. `room.messages` is one flat array over every
      // window, so rows of this window being in it does **not** mean this window's page
      // is: a channel that received a line while the reader was elsewhere had one row
      // here and no history anywhere, and the old `return` on «some row is on screen»
      // kept it that way for the rest of the session.
      if (paging.current.has(window.id)) return;
      paging.current.add(window.id);
      void roomPage(
        stage.identity.server,
        stage.token,
        stage.identity.topicUser,
        window.network,
        window.name,
        null,
        50,
        ownNickOf(window),
      )
        .then((page) => {
          paging.current.delete(window.id);
          // A page that brought the session's ceiling down names the rows it let go: the
          // same list the socket's `trimmed` carries, because this array is the only copy
          // of them the screen has.
          const rows = dropRows(page.messages, page.trimmed ?? []);
          pages.current.set(window.id, rows);
          if (pageExhausted(page, 50)) setNoOlder((current) => ({ ...current, [window.id]: true }));
          // Only the window being read: a page that lands after the reader has moved on
          // belongs to the cache and not to the screen.
          if (reading.current?.id !== window.id) return;
          // A page does not replace the thread: a row that landed while the request was in
          // flight is newer than everything the page carries, and used to vanish with it.
          setRoom((current) => ({
            ...current,
            messages: withPage(current.messages, window.id, rows),
          }));
          readTotal(window);
        })
        .catch(() => {
          // The thread keeps what it has: a page nobody could read is not a line to
          // invent, and the next open asks again.
          paging.current.delete(window.id);
        });
    },
    [loadMembers, readTotal, stage, writeCursor],
  );
  // A window the **wire** took away — a `part` typed on another device of the same
  // account, a declined invite — is forgotten like one this shell took away: the id is
  // `network/#name` and the next join makes it again, so a cached page under it, a read
  // cursor, or «niente più righe vecchie» would be a lie about the visit before.
  const knownWindows = room.windows;
  const knownIds = useRef<Set<string>>(new Set());
  useEffect(() => {
    const live = new Set(knownWindows.map((window) => window.id));
    for (const id of knownIds.current) {
      if (!live.has(id)) forgetWindow(id);
    }
    knownIds.current = live;
  }, [knownWindows, forgetWindow]);

  // Every row that arrives in the window being read moves its cursor: a window
  // opened empty gets its write when history lands, and a channel that keeps
  // talking keeps its count at zero without another click.
  useEffect(() => {
    const window = reading.current;
    if (!window || document.hidden) return;
    writeCursor(window, newestId(room.messages, window.id));
  }, [room.messages, writeCursor]);
  // The cache follows the room: a row that arrived live, or a page that «carica i
  // precedenti» prepended, is what the next click on this window must paint at once.
  useEffect(() => {
    const window = reading.current;
    if (window === null || room.messages.length === 0) return;
    if (room.messages[0].windowId !== window.id) return;
    // Only this window's rows: the room holds every window's, and a cache that kept
    // them all painted the other threads a second time the next time this one opened.
    pages.current.set(
      window.id,
      room.messages.filter((message) => message.windowId === window.id),
    );
  }, [room.messages]);

  /**
   * One page further back. The server answers newest first, so the page is
   * reversed before it is prepended: the thread is oldest first.
   */
  const onLoadOlder = useCallback(
    (window: GrappaWindow) => {
      if (stage.at !== 'chat' || !stage.token) return;
      const before = oldestId(room.messages, window.id);
      // A window drawn from the pushed query list has no row yet, so there is
      // no cursor to page from: the newest page is the first page.
      setLoadingOlder(window.id);
      void roomPage(
        stage.identity.server,
        stage.token,
        stage.identity.topicUser,
        window.network,
        window.name,
        before === null ? null : String(before),
        50,
        ownNickOf(window),
      )
        .then((page) => {
          if (pageExhausted(page, 50)) {
            setNoOlder((current) => ({ ...current, [window.id]: true }));
          }
          // The session's ceiling names the rows it let go, and this page is not a
          // licence to keep them: without this the webview outgrew the ceiling for ever
          // and `oldestId` anchored the next request on a row nobody holds.
          const rows = dropRows(page.messages, page.trimmed ?? []);
          setRoom((current) => ({
            ...current,
            messages: [...mergePage(rows, window.id, current.messages), ...current.messages],
          }));
          readTotal(window);
        })
        .catch((problem: unknown) => {
          const text = problem instanceof Error ? problem.message : String(problem);
          say(window, t('app.olderFailed', { text }));
        })
        .finally(() => setLoadingOlder(null));
    },
    [readTotal, room.messages, say, stage],
  );


  /** The text of one message, drawn before the server has answered for it. */
  const sendText = useCallback(
    (window: GrappaWindow, body: string) => {
      if (stage.at !== 'chat' || !stage.token) return;
      // The line is drawn before the server says anything about it: IRC has no
      // receipt, grappa answers `201` with the echo row or `202` with nothing at
      // all, and either way the reader who just pressed Enter is looking at the
      // bottom of the thread. `settle` swaps the confirmed row in when it comes,
      // and drops the server's second copy if both doors answer.
      const drawn = optimisticRow(window.id, ownNickOf(window), body, clock());
      setRoom((current) => ({
        ...current,
        windows: current.windows.map((candidate) =>
          candidate.id === window.id
            ? { ...candidate, lastActivity: drawn.time, lastAt: Date.now() }
            : candidate,
        ),
      }));
      keepLocal([drawn]);
      // How many copies of this line the room already holds: the REST answer is not
      // the proof that it never left, so the failure asks whether the socket carried
      // one more copy while the request was in flight.
      const spokenBefore = lineCopies(latest.current.messages, drawn);

      void sendMessage(
        stage.identity.server,
        stage.token,
        window.network,
        window.name,
        body,
        ownNickOf(window),
      )
        .then((reply) => {
          // Already shaped by the door (`room::echo`): this side only decides whether to
          // draw it, and a `null` row is the server saying nothing worth drawing.
          const echoed = reply?.row ?? null;
          // The server's row replaces the line drawn a moment ago: it belongs to the
          // archive, so it lands in the room's rows and the local one goes.
          setRoom((current) => ({ ...current, messages: settle(current.messages, echoed) }));
          if (echoed !== null) forgetLocal(drawn.id);
        })
        .catch((problem: unknown) => {
          const text = problem instanceof Error ? problem.message : String(problem);
          // A line that never left must not stay on screen as if it had — but the REST
          // answer is not the proof that it never left: the socket may have carried the
          // row already (grappa pushes it on the channel topic at insert), and the reader
          // would then read «invio non riuscito» about a message everybody else received.
          const delivered = lineCopies(latest.current.messages, drawn) > spokenBefore;
          forgetLocal(drawn.id);
          if (!delivered) say(window, t('app.sendFailed', { text }));
        });
    },
    [say, stage],
  );

  /**
   * A conversation with one person.
   *
   * This build of the server answers `open_query_window` with `unknown_event`,
   * so the window is drawn and subscribed here: its id is the peer's nick
   * (§5l), it lives on the current network, and the first message is what makes
   * it real on the server too. `/boot` already carries such a window when one
   * exists, so a window is never drawn twice.
   */
  const onQuery = useCallback(
    (window: GrappaWindow, nick: string, body?: string) => {
      if (stage.at !== 'chat' || !stage.token) return;
      const casemapping = window.isupport?.casemapping;
      if (nick === '' || sameName(nick, ownNickOf(window), casemapping)) {
        say(window, t('app.querySelf'));
        return;
      }
      // `/msg #canale testo` is the habit every other client taught, and the target is a
      // channel: opening a conversation with `#canale` draws a window for a nick nobody
      // has while the text goes to the channel anyway, so the reader sees «rifiutato:
      // invalid_nick» beside a message that arrived. «Is it a channel?» is the network's
      // `CHANTYPES` and not a `#`, and `Pippo` is the `pippo` `/boot` already opened.
      if (isChannelName(nick, window.isupport?.chantypes)) {
        const channel = latest.current.windows.find(
          (candidate) =>
            candidate.network === window.network && sameName(candidate.name, nick, casemapping),
        );
        if (channel === undefined) {
          say(window, t('app.noSuchChannel', { channel: nick }));
          return;
        }
        focusSeq.current += 1;
        setFocus({ id: channel.id, seq: focusSeq.current });
        if (body !== undefined && body !== '') sendText(channel, body);
        return;
      }
      const known = latest.current.windows.find(
        (candidate) =>
          candidate.network === window.network &&
          candidate.kind !== 'channel' &&
          sameName(candidate.name, nick, casemapping),
      );
      const id = known?.id ?? `${window.network}/${nick}`;
      // The window is keyed by slug and the wire by number: the pair `/boot`
      // gave is what lets `open_query_window` (and anything else keyed by id)
      // speak about this conversation at all.
      const id2 =
        window.networkId ?? networks.current.find((ref) => ref.slug === window.network)?.id;
      const target =
        known ??
        {
          ...blankWindow(window.network, nick),
          ...(id2 === undefined ? {} : { networkId: id2 }),
        };
      if (known?.state === 'closed') {
        // Reopening is the same request that opened it the first time: the
        // window never left the list, the server's row did. Marking it live
        // here is the client's half, and `/close` is where it comes off.
        setRoom((current) => ({
          ...current,
          windows: current.windows.map((candidate) =>
            candidate.id === id ? { ...candidate, state: 'joined' as const } : candidate,
          ),
        }));
        onVerb(window, 'open_query_window', { target_nick: nick });
      }
      if (!known) {
        setRoom((current) =>
          current.windows.some((candidate) => candidate.id === id)
            ? current
            : { ...current, windows: [...current.windows, target] },
        );        // The relay joined topics at connect time: without this line a new
        // window's scrollback would never be carried.
        connection.current?.send(
          JSON.stringify({ type: 'open', network: window.network, window: nick }),
        );
        // And the window itself is the server's (`Grappa.QueryWindows`): the
        // row it keeps is what a reload finds again, and what every other
        // client sees in its `query_windows_list`. A window drawn only here is
        // one no other client will ever know about.
        onVerb(window, 'open_query_window', { target_nick: nick });
      }
      focusSeq.current += 1;
      setFocus({ id, seq: focusSeq.current });
      if (body !== undefined && body !== '') sendText(target, body);
    },
    [onVerb, say, sendText, stage],
  );

  /**
   * A join is a network request, and the window it travels from is the one in
   * view: it already knows its network, and its thread is where the answer has
   * to appear. Everything that asks to enter a channel comes through here, so
   * there is one place that says what happened.
   */
  const onJoin = useCallback(
    (window: GrappaWindow, channel: string, key?: string) => {
      if (stage.at !== 'chat' || !stage.token) return;
      // The ask is written first: a row that never appears reads as a button
      // that does nothing, and that is exactly what a refused request looked
      // like from the outside.
      say(window, t('commands.joinAsked', { channel }));
      // Nothing is written to the window here. `window_pending` and `joined`
      // arrive on the user topic on their own, and a `pending` written when this
      // request resolves lands *after* `joined` half the time: the row said
      // «in corso» for good, and only a reload forgave it. The state of a window
      // is the server's to say; the line above is what the reader asked.
      void joinChannel(stage.identity.server, stage.token, window.network, channel, key)
        .catch((problem: unknown) => {
          const text = problem instanceof Error ? problem.message : String(problem);
          say(window, t('app.joinRefused', { channel, text }));
        });
    },
    [say, stage],
  );

  /**
   * Watch or unwatch a nick on the window's network. The server answers the
   * REST call and then pushes a fresh `notify_list`, so the list is drawn
   * from the socket, never written optimistically; a refusal lands as a row
   * in the network's first window.
   */
  const onWatchToggle = useCallback(
    (window: GrappaWindow, nick: string) => {
      if (stage.at !== 'chat' || !stage.token) return;
      const watching = isWatched(watchRef.current, window.networkId, nick);
      const ask = watching
        ? notifyRemove(stage.identity.server, stage.token, window.network, nick)
        : notifyAdd(stage.identity.server, stage.token, window.network, [nick]);
      void ask.catch((problem: unknown) => {
        const text = problem instanceof Error ? problem.message : String(problem);
        const at =
          latest.current.windows.find((candidate) => candidate.network === window.network) ??
          window;
        say(at, t('app.watchRefused', { nick, text }));
      });
    },
    [say, stage],
  );

  /** Add or remove a nick on a network from the settings pane (no window needed). */
  const onWatchSet = useCallback(
    (network: string, nick: string, watching: boolean) => {
      if (stage.at !== 'chat' || !stage.token) return;
      const ask = watching
        ? notifyRemove(stage.identity.server, stage.token, network, nick)
        : notifyAdd(stage.identity.server, stage.token, network, [nick]);
      void ask.catch((problem: unknown) => {
        const text = problem instanceof Error ? problem.message : String(problem);
        const at = latest.current.windows.find((candidate) => candidate.network === network);
        if (at) say(at, t('app.watchRefused', { nick, text }));
      });
    },
    [say, stage],
  );

  /** Join from the directory pane: the answer lands in the network's `$server` window, or in the one in view. */
  const onDirectoryJoin = useCallback(
    (network: string, channel: string) => {
      if (stage.at !== 'chat') return;
      const from =
        latest.current.windows.find(
          (window) => window.network === network && window.name === SERVER_WINDOW,
        ) ??
        latest.current.windows.find((window) => window.network === network) ??
        latest.current.windows[0];
      if (from) onJoin(from, channel);
    },
    [onJoin, stage],
  );

  const run = useCallback(
    async (window: GrappaWindow, body: string) => {
      if (stage.at !== 'chat' || !stage.token) return;
      // An alias is expanded before the parser sees the line: the parser's words
      // are the wire's verbs, and an invented one is not among them. A cycle is
      // said here rather than expanded into something nobody asked for.
      // A door that does not answer is not a line that went out: the composer keeps
      // the text (`send` restores it on `false`) and the reader gets a sentence. It
      // used to be an unhandled rejection — the field emptied, nothing in the thread,
      // nothing said, which is the one silence the composer had left.
      let expanded: { line: string; error?: string };
      try {
        expanded = await compose<{ line: string; error?: string }>('alias', {
          line: body,
          aliases,
        });
      } catch (problem) {
        const text = problem instanceof Error ? problem.message : String(problem);
        say(window, t('app.sendFailed', { text }));
        return false;
      }
      if (expanded.error) {
        say(window, expanded.error);
        return;
      }
      // The vocabulary is the door's: what a line means, which words exist and
      // what a missing argument is called all come back classified, so this side
      // only translates the codes it is handed.
      let parsed: Slash;
      try {
        parsed = withText(
          await slashParse({
            line: expanded.line,
            network: window.networkId ?? null,
            channel: window.name,
            nick: ownNickOf(window),
            chantypes: window.isupport?.chantypes ?? [],
          }),
        );
      } catch (problem) {
        const text = problem instanceof Error ? problem.message : String(problem);
        say(window, t('app.sendFailed', { text }));
        return false;
      }
      // `/me/settings/command-counts` (#2584): one use, one count, and the answer
      // is the whole map — which this shell keeps only to order its completion,
      // so the write is fire-and-forget and a failure is silence. A line the
      // parser did not understand is not a use of anything.
      if (parsed.kind !== 'notice' && expanded.line.startsWith('/')) {
        const verb = expanded.line.slice(1).split(/\s/, 1)[0]?.toLowerCase() ?? '';
        if (verb !== '') {
          void commandCount(stage.identity.server, stage.token ?? '', verb).catch(() => {
            /* a count nobody reads is not a reason to fail a command */
          });
        }
      }

      if (parsed.kind === 'notice') {
        say(window, parsed.body);
        return;
      }
      if (parsed.kind === 'verb') {
        onVerb(window, parsed.event, parsed.payload);
        return;
      }
      if (parsed.kind === 'join') {
        onJoin(window, parsed.channel, parsed.key);
        return;
      }
      if (parsed.kind === 'part') {
        void partChannel(
          stage.identity.server,
          stage.token,
          window.network,
          window.name,
          parsed.reason,
        )
          .then(() => {
            // The 202 is the confirmation. The row may never come: a PART drops
            // the channel from `/boot` and grappa sends no user-topic event, so
            // the window goes now rather than at the next cold boot. Its rows go
            // with it — the transcript is in the archive (`GET …/archive`), which
            // is where the reader looks for a channel they left.
            // The row above the one that goes away, in the list the reader is
            // looking at: the room's array is insertion order, and a `part` that
            // landed on a row three lines away from the vanished one read as a bug.
            // The search and the network tab are the sidebar's state (they live
            // in `Chat`), so this landing row is ordered and grouped but not
            // narrowed by them: pass `{ query, network }` here as soon as both
            // travel with the room.
            const landing = neighbourOf(
              drawnWindows(latest.current.windows, display.order, display.layout),
              window.id,
            );
            // The window is gone for the server too: its topic is released, so the
            // subscription list stops growing with every channel ever visited.
            releaseWindow(window);
            setRoom((current) => ({
              ...current,
              ...dropWindow(current.windows, current.messages, window.id),
            }));
            // The client's own rows of that window go too, and its caches with them:
            // a channel joined again later has the same id, and a card about the visit
            // before would be a row about a conversation that no longer exists.
            forgetWindow(window.id);
            if (landing !== null) {
              focusSeq.current += 1;
              setFocus({ id: landing, seq: focusSeq.current });
            }
          })
          .catch((problem: unknown) => {
            const text = problem instanceof Error ? problem.message : String(problem);
            say(window, t('app.partRefused', { window: window.name, text }));
          });
        return;
      }
      if (parsed.kind === 'close') {
        // The server's row goes first: a window closed only here would come
        // back on the next `query_windows_list` — every client's list is the
        // same list.
        onVerb(window, 'close_query_window', { target_nick: parsed.nick });
        say(window, t('commands.closeAsked', { nick: parsed.nick }));
        releaseWindow(window);
        setRoom((current) => ({ ...current, windows: markClosed(current.windows, window.id) }));
        return;
      }
      if (parsed.kind === 'decline') {
        // A refusal that never reaches the IRC server: IRC has no DECLINE, so
        // this drops the invitation the bouncer holds and says so.
        void declineInvite(stage.identity.server, stage.token, window.network, parsed.channel)
          .then(() => say(window, t('commands.declineAsked', { channel: parsed.channel })))
          .catch((problem: unknown) => {
            const text = problem instanceof Error ? problem.message : String(problem);
            say(window, t('app.declineRefused', { channel: parsed.channel, text }));
          });
        return;
      }
      if (parsed.kind === 'rejoin') {
        // Out and back in is two requests and the order between them is the
        // whole feature: a JOIN while the session still holds the channel is a
        // `202` that does nothing, which is what «il rejoin non funziona» was.
        // `rejoin.ts` owns that order, and the test pins it.
        if (window.kind !== 'channel') {
          say(window, t('app.rejoinNotChannel'));
          return;
        }
        const server = stage.identity.server;
        const token = stage.token;
        void rejoinChannel(
          server,
          token,
          window.network,
          window.name,
          parsed.key,
        ).then((outcome) => {
          if (outcome.ok) {
            say(window, t('commands.rejoinAsked', { channel: window.name }));
            // The relay subscribed the channel's topic at connect time, and a
            // PART ends that subscription upstream. Without asking again the
            // window would come back deaf: no `joined`, no members, no lines —
            // a channel that looks re-entered and says nothing, which is the
            // other half of «il rejoin non funziona».
            connection.current?.send(
              JSON.stringify({ type: 'open', network: window.network, window: window.name }),
            );
            // The subscription is new, so it carries what happens from now on
            // and not the PART and JOIN that just happened. Reading the newest
            // page is what puts them in the thread — the same request the
            // scrollback already uses, and the server's rows, not ours.
            void roomPage(
              server,
              token,
              sessionUser ?? '',
              window.network,
              window.name,
              null,
              30,
              ownNickOf(window),
            )
              .then((page) => {
                setRoom((current) => ({
                  ...current,
                  messages: [
                    ...current.messages,
                    ...mergePage(page.messages, window.id, current.messages),
                  ],
                }));
              })
              .catch(() => {
                // The channel is back either way: a page nobody read is not a
                // line to invent. The next line in the window fills the gap.
              });
            return;
          }
          if (outcome.step === 'part') {
            say(window, t('app.partRefused', { window: window.name, text: outcome.text }));
            return;
          }
          // The part went through and the join did not: the session is out of the
          // channel, and the window stays only so the refusal can be read — in
          // `failed`, which is what the menu reads to offer a plain JOIN instead
          // of a rejoin that would part a channel we are not in.
          setRoom((current) => ({
            ...current,
            windows: current.windows.map((candidate) =>
              candidate.id === window.id
                ? { ...candidate, state: 'failed', members: [] }
                : candidate,
            ),
          }));
          say(window, t('app.joinRefused', { channel: window.name, text: outcome.text }));
        });
        return;
      }
      if (parsed.kind === 'query') {
        onQuery(window, parsed.nick, parsed.body);
        return;
      }
      if (parsed.kind === 'notify') {
        // A NOTICE has an echo row like a message has, so it is drawn once:
        // the server's row is what lands, in the window it was typed in.
        void sendNotice(
          stage.identity.server,
          stage.token,
          window.network,
          window.name,
          parsed.target,
          parsed.body,
          ownNickOf(window),
        )
          .then((reply) => {
            const row = reply?.row ?? null;
            setRoom((current) => ({ ...current, messages: settle(current.messages, row) }));
          })
          .catch((problem: unknown) => {
            const text = problem instanceof Error ? problem.message : String(problem);
            say(window, t('app.sendFailed', { text }));
          });
        return;
      }
      if (parsed.kind === 'names') {
        // The server's answer, not this client's memory: the socket carries
        // changes and never corrections, so a list that drifted stays wrong
        // until somebody asks. The reply is one ephemeral `names_reply`, folded
        // below and printed where the question was asked.
        onVerb(window, 'names', {
          network_id: window.networkId,
          channel: window.name,
        });
        return;
      }
      if (parsed.body === '' || parsed.body === undefined) return;
      sendText(window, parsed.body);
    },
    [aliases, onJoin, onQuery, onVerb, releaseWindow, say, sendText, stage],
  );

  /** The composer's entry point: the parse is a door, so it is awaited. */
  const onSend = useCallback(
    // Handed back, not swallowed: the composer keeps what it could not send, and
    // `false` is the one word that says «this line did not leave».
    (window: GrappaWindow, body: string) => run(window, body),
    [run],
  );

  /**
   * Upload a picked or pasted file and post its link in the window. The ask is
   * written first (like a join): a row that never appears reads as a button
   * that does nothing. The link goes through the ordinary send path, so the
   * echo arrives on the channel topic like any message.
   */
  const onUploadFile = useCallback(
    async (window: GrappaWindow, file: File) => {
      if (stage.at !== 'chat' || !stage.token) return;
      say(window, t('list.uploading', { name: file.name }));
      try {
        const data_b64 = await fileToB64(file);
        const reply = await uploadFile(stage.identity.server, stage.token, {
          filename: file.name,
          mime: file.type || undefined,
          data_b64,
        });
        onSend(window, reply.url);
      } catch (problem) {
        const text = problem instanceof Error ? problem.message : String(problem);
        say(window, t('list.uploadFailed', { name: file.name, text }));
      }
    },
    [onSend, say, stage],
  );

  return stage.at === 'door' ? (
    <Onboarding
      initialServer={server}
      theme={theme}
      onTheme={setTheme}
      display={display}
      onDisplay={setDisplay}
      locale={locale}
      onLocale={setLocaleState}
      onConnected={(identity, conversation, note, token) => {
        // What «the last one used» means, written where the next launch reads it.
        storage.setItem(LAST_KEY, identity.server);
        setServer(identity.server);
        networks.current = conversation?.networks ?? [];
        topics.current = parseBook(storage.getItem(TOPIC_KEY));
        setRoom({
          // What the server said, including "nothing": there is no sample
          // stand-in, and an invented channel on a real account is a lie.
          windows: withKnownTopics(conversation?.windows ?? [], identity.server, topics.current),
          messages: conversation?.messages ?? [],
        });
        setStage({ at: 'chat', identity, note, token });
      }}
    />
  ) : (
    <>
    <Chat
      identity={
        // The nick the wire last said, not the one the door was told: a rename
        // (`own_nick_changed`) shows in the chip without reconnecting.
        ownNick === null ? stage.identity : { ...stage.identity, nick: ownNick }
      }
      token={stage.token}
      windows={room.windows}
      messages={threadRows}
      slashCommands={slashWords}
      note={stage.note}
      theme={theme}
      onTheme={setTheme}
      hosts={hosts}
      who={whoAnswer}
      onWhoClose={() => setWhoAnswer(null)}
      arrivals={arrivals}
      locale={locale}
      onLocale={setLocaleState}
      badge={badge}
      display={display}
      onDisplay={setDisplay}
      loadingOlder={loadingOlder}
      noOlder={noOlder}
      onSend={onSend}
      onUploadFile={onUploadFile}
      watch={watch}
      offers={offers}
      totals={totals}
      avatars={peerAvatars}
      states={netStates}
      protocol={protocol}
      onWatchToggle={onWatchToggle}
      onWatchSet={onWatchSet}
      highlights={highlights}
      highlightError={highlightError}
      onHighlightSet={onHighlightSet}
      aliases={aliases}
      onAliasesSet={setAliases}
      networks={networks.current}
      onJoin={onJoin}
      onVerb={onVerb}
      onQuery={onQuery}
      onNotice={say}
      onRefreshMembers={loadMembers}
      focus={focus}
      onRead={onRead}
      onLoadOlder={onLoadOlder}
      onDirectory={(network) => {
        setDirectoryNetwork(network);
        directoryNetworkRef.current = network;
        // A different network is a different scan: the line starts from nothing
        // rather than from the last network's tally.
        setDirectoryScan({ status: 'idle' });
        setDirectoryOpen(true);
      }}
      onArchive={() => setArchiveOpen(true)}
      onDisconnect={leave}
      onAskTopic={askTopic}
      keepNick={keepNick}
      consentPing={consentPing}
      settingsPush={settingsPush}
      watchErrors={watchErrors}
      identities={identities}
      serverFacts={serverFacts}
      bundle={bundle}
      onStrip={(strip) =>
        setDisplay((current) => ({ ...current, format: strip ? 'strip' : 'render' }))
      }
      // `POST /session/networks` answers 204: the network exists from the next
      // `/boot`, and this is the read that makes it a window.
      onAttached={resync}
    />
    {directoryOpen && stage.at === 'chat' && (
      <DirectoryDialog
        server={stage.identity.server}
        token={stage.token ?? ''}
        network={
          directoryNetwork ??
          latest.current.windows[0]?.network ??
          networks.current[0]?.slug ??
          ''
        }
        windows={room.windows}
        onJoin={onDirectoryJoin}
        scan={directoryScan}
        signal={directorySignal}
        onClose={() => setDirectoryOpen(false)}
      />
    )}
    {archiveOpen && stage.at === 'chat' && (
      <ArchiveDialog
        server={stage.identity.server}
        token={stage.token ?? ''}
        networks={networks.current}
        network={latest.current.windows[0]?.network ?? networks.current[0]?.slug ?? ''}
        signal={archiveSignal}
        onClose={() => setArchiveOpen(false)}
      />
    )}
    </>
  );
}
