import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Theme } from '../theme';
import type { SettingsPush } from '../settingsPush';
import type { Bundle, ServerFacts } from '../serverFacts';
import type { GrappaWindow, Identity, Message } from '../types';
import { RAIL, SIDEBAR, clampWidth, maxWidthFor } from '../layout';
import type { Bounds } from '../layout';
import type { NetworkRef } from '../boot';
import type { WatchState } from '../watch';
import type { DccOffer } from '../api';
import { ChatPane } from './ChatPane';
import { ChannelMenu } from './ChannelMenu';
import { ProfileRail } from './ProfileRail';
import { useT } from '../i18n';
import { drawnWindows } from '../settings';
import { modalOpen } from '../keys';
import type { Locale } from '../i18n';
import { Resizer } from './Resizer';
import { Sidebar } from './Sidebar';
import { SettingsSheet } from './SettingsSheet';
import { WhoDialog } from './WhoDialog';
import { storage } from '../storage';
import { arrivingCount } from '../e2eTraffic';
import type { Arrivals } from '../e2eTraffic';
import { TopBar } from './TopBar';
import type { Display } from '../settings';
import { channelTarget, sameChannel } from '../channels';
import { needsTopicAsk } from '../topics';

/** Below this width the stylesheet drops the rail, so the handle must go too. */
const RAIL_BREAKPOINT = 1181;

function readWidth(key: string, bounds: Bounds): number {
  const params = new URLSearchParams(window.location.search);
  const fromUrl = Number(params.get(key));
  const stored = Number(storage.getItem(`tazzina.${key}`));
  // A URL override is a dev affordance (and how the screenshots are pinned);
  // the stored value is what a human dragged.
  const candidate = Number.isFinite(fromUrl) && fromUrl > 0 ? fromUrl : stored;
  return clampWidth(candidate || bounds.default, bounds);
}

interface Props {
  identity: Identity;
  /**
   * The bearer, for the settings rows that fetch on their own. Optional because
   * the chat stage types it so: with no token there is no session to ask, and
   * the ignore page says so instead of calling nothing.
   */
  token?: string;
  windows: GrappaWindow[];
  messages: Message[];
  note: string;
  theme: Theme;
  onTheme: (theme: Theme) => void;
  badge: number;
  /** Hosts learned from a WHOIS, keyed `network/nick`: a ban mask needs one. */
  hosts: Record<string, string>;
  /** The encrypted messages on their way, per network (`e2e_incoming`, §4l). */
  arrivals?: Arrivals;
  /** The last `/who` answer: an ephemeral roster, drawn as a table until closed. */
  who?: { target: string; users: Record<string, unknown>[] } | null;
  onWhoClose?: () => void;
  /** The list's order and shape, chosen in the settings panel. */
  display: Display;
  onDisplay: (display: Display) => void;
  /** The language the shell speaks, chosen in the settings panel or at the door. */
  locale: Locale;
  onLocale: (locale: Locale) => void;
  /** The window whose older page is in flight, or null. */
  loadingOlder: string | null;
  /** Windows whose scrollback has run out. */
  noOlder: Record<string, boolean>;
  /** Rows each window holds, as the server counted them (`?after=0`). */
  totals: Record<string, number>;
  /** Peer avatars the server has, as data URLs keyed by the route the wire named. */
  avatars: Record<string, string>;
  /** The live state of each network, keyed by slug: what the socket last said. */
  states: Record<string, string>;
  /** The server's protocol version, or null while the probe is in flight. */
  protocol: number | null;
  /**
   * One line from the composer. `false` means it did **not** leave — the door did not
   * answer — and the composer keeps the text; `void` is the old shape and means it did.
   */
  onSend: (window: GrappaWindow, body: string) => Promise<boolean | void> | boolean | void;
  /** Upload a file and post its link in the window. */
  onUploadFile: (window: GrappaWindow, file: File) => void;
  /** The watch lists and presence, keyed by network id. */
  watch: WatchState;
  /** Watch/unwatch a nick on the window's network, from the member menu. */
  onWatchToggle: (window: GrappaWindow, nick: string) => void;
  /** Add/remove a nick from the settings pane, by network slug. */
  onWatchSet: (network: string, nick: string, watching: boolean) => void;
  /** The keyword highlights the account holds; `null` until the server answers. */
  highlights: string[] | null;
  /** Why the last highlight write was refused, in the server's own words. */
  highlightError: string | null;
  /** Add/remove a highlight word from the settings pane. */
  onHighlightSet: (pattern: string, watching: boolean) => void;
  /** The command aliases of the identity: `name → expansion`, expanded on send. */
  aliases: Record<string, string>;
  /** What the settings screen got back from the server, so the composer follows. */
  onAliasesSet: (next: Record<string, string>) => void;
  /** `/boot`'s id → slug pairs, for the settings pane. */
  networks: NetworkRef[];
  /** Enter a channel from a name in a thread: the app sends it and says so. */
  onJoin: (window: GrappaWindow, channel: string) => void;
  onVerb: (window: GrappaWindow, event: string, payload: Record<string, unknown>) => void;
  /** Open a conversation with one person, named by a nick. */
  onQuery: (window: GrappaWindow, nick: string) => void;
  /** A local row in a window, for something this build cannot do. */
  onNotice: (window: GrappaWindow, body: string) => void;
  /** Read a window's member list again. */
  onRefreshMembers: (window: GrappaWindow) => void;
  onRead: (window: GrappaWindow) => void;
  /** Opens the channel directory of one network — the row that asked knows which. */
  onDirectory: (network: string) => void;
  /** Opens the archive of the network in view. */
  onArchive: () => void;
  onLoadOlder: (window: GrappaWindow) => void;
  onDisconnect: () => void;
  /** A window the app wants shown now; `seq` re-fires for the same window. */
  focus: { id: string; seq: number } | null;
  /**
   * Subscribe a channel's topic again. The cold snapshot rides the join and it
   * is the only thing that ever carries a topic, so a bar that never heard one
   * has to ask.
   */
  onAskTopic: (window: GrappaWindow) => void;
  /**
   * Ask the app for a fresh `/boot`: `POST /session/networks` answers 204 and
   * the attached network only exists from the next read.
   */
  onAttached: () => void;
  /**
   * The last `keep_nick_changed` the session heard: a switch moved on another
   * device, which the settings pane draws without re-reading the network.
   */
  keepNick?: { slug: string; keepNick: boolean };
  /** Bumped by `e2e_request`/`e2e_request_gone`: the consent pane re-reads. */
  consentPing?: number;
  /** A setting another device changed (§4d): the pane draws the value it pushed. */
  settingsPush?: SettingsPush | null;
  /** `presence_error` per network id: the server's tracking list is full. */
  watchErrors?: Record<string, string>;
  /**
   * The NickServ verdict per network slug (`session_identity_changed`). The
   * `$server` window's header is where it is read: that window is the network
   * talking about itself, and this is the one fact about *this* account it has.
   */
  identities?: Record<string, { account: string | null; identified: boolean }>;
  /** The operator's block, as `server_settings_changed` pushed it. */
  serverFacts?: ServerFacts | null;
  /** `bundle_hash`: the front-end bundle the server serves. */
  bundle?: Bundle | null;
  /** Move the local half of `strip_formatting` with the server's. */
  onStrip?: (strip: boolean) => void;
  /**
   * The DCC offers the server is holding, keyed by the window they belong to:
   * an offer sits *in* a window and never makes one (§4b).
   */
  offers: Record<string, DccOffer[]>;
  /**
   * The slash commands Tab can offer: `tazzina_doors::slash::commands()`, read
   * once by the app. The vocabulary is the relay's, so it is not kept here.
   */
  slashCommands: string[];
}

export function Chat({
  identity,
  token,
  slashCommands,
  windows,
  messages,
  note,
  theme,
  onTheme,
  badge,
  display,
  hosts,
  who = null,
  onWhoClose,
  arrivals,
  onDisplay,
  locale,
  onLocale,
  loadingOlder,
  noOlder,
  totals,
  avatars,
  states,
  protocol,
  onSend,
  onUploadFile,
  watch,
  onWatchToggle,
  onWatchSet,
  highlights,
  highlightError,
  onHighlightSet,
  aliases,
  onAliasesSet,
  networks,
  onJoin,
  onVerb,
  onQuery,
  onNotice,
  onRefreshMembers,
  onRead,
  onDirectory,
  onArchive,
  onLoadOlder,
  onDisconnect,
  focus,
  onAskTopic,
  onAttached,
  keepNick,
  consentPing,
  settingsPush,
  watchErrors = {},
  identities = {},
  serverFacts = null,
  bundle = null,
  onStrip,
  offers,
}: Props) {
  const tr = useT();
  const [activeId, setActiveId] = useState(windows[0]?.id ?? '');
  const [query, setQuery] = useState('');
  const [network, setNetwork] = useState('*');
  const [infoOpen, setInfoOpen] = useState(true);
  const [settingsOpen, setSettingsOpen] = useState(false);
  // A channel name in a thread, right-clicked: where and which.
  const [channelAt, setChannelAt] = useState<{ name: string; at: { x: number; y: number } } | null>(
    null,
  );
  // A `/join` was sent from a name in a thread: the window is born later, and
  // when it is born it should be the one on screen.
  const [joining, setJoining] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const [sidebarW, setSidebarW] = useState(() => readWidth('sidebar', SIDEBAR));
  const [railW, setRailW] = useState(() => readWidth('rail', RAIL));
  const [viewport, setViewport] = useState(() => window.innerWidth);

  // A window created elsewhere (a query opened from a member menu) asks to be
  // shown: the sequence makes asking twice for the same one work.
  useEffect(() => {
    if (!focus) return;
    if (windows.some((window) => window.id === focus.id)) setActiveId(focus.id);
  }, [focus?.seq, focus?.id, windows.length]);

  useEffect(() => {
    if (joining === null) return;
    const born = windows.find((window) => sameChannel(window.name, joining));
    if (!born) return;
    setActiveId(born.id);
    setJoining(null);
  }, [joining, windows]);

  const active = windows.find((window) => window.id === activeId) ?? windows[0];
  // The room is one flat array and this pane wants one window's rows: filtering
  // inline rebuilt the array on every render — every keystroke in the composer,
  // every badge that moved — and a fresh array defeats every memo downstream.
  const activeRows = useMemo(
    () => messages.filter((message) => message.windowId === active?.id),
    [messages, active?.id],
  );
  // A stable identity for the `#channel` menu: `MessageList` is memoized, and an
  // arrow built here would re-render every row on every parent render.
  const openChannelMenu = useCallback(
    (name: string, at: { x: number; y: number }) => setChannelAt({ name, at }),
    [],
  );
  // The panel is the member list: a conversation with one person has none, so
  // it gets no column at all rather than an empty one.
  const railVisible =
    infoOpen && active?.kind === 'channel' && viewport >= RAIL_BREAKPOINT;
  const sidebarMax = maxWidthFor(viewport, railVisible ? railW : 0, SIDEBAR);
  const railMax = maxWidthFor(viewport, sidebarW, RAIL);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // No shortcut reaches under a dialog: ⌘K focused a search field behind the
      // panel the reader was in, and the trap gave the keyboard away with it.
      if (modalOpen()) return;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        searchRef.current?.focus();
      }
      // Alt and an arrow walks the same list the sidebar draws: pinned first,
      // then the chosen order, and it wraps at both ends.
      if (event.altKey && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
        // The list the sidebar draws, not a flat one: in the grouped layout the
        // arrows walked across the headings, so «the next window» was in another
        // network while the row below on screen belonged to this one.
        const list = drawnWindows(windows, display.order, display.layout, { query, network });
        if (list.length === 0) return;
        event.preventDefault();
        const at = list.findIndex((window) => window.id === active?.id);
        const step = event.key === 'ArrowDown' ? 1 : -1;
        const next = list[(at + step + list.length) % list.length] ?? list[0];
        setActiveId(next.id);
      }
      if (event.key === 'Escape') {
        searchRef.current?.blur();
        setQuery('');
      }
      if ((event.metaKey || event.ctrlKey) && event.key === ',') {
        event.preventDefault();
        setSettingsOpen(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [active?.id, display.order, display.layout, query, network, windows]);

  // Opening a window is reading it. One write per window change, keyed on the
  // id so a re-render with the same window does not hammer the cursor.
  // A channel whose topic nobody has said yet: one more `open` makes the relay
  // subscribe it again, and the wire answers with the snapshot that carries it
  // (topic, members, modes). After a beat, so a burst already in flight lands
  // first; once per window, which App's own set enforces.
  const asking = active && needsTopicAsk(active) ? active : null;
  const askingId = asking?.id ?? null;
  useEffect(() => {
    if (asking === null) return;
    const timer = setTimeout(() => onAskTopic(asking), 800);
    return () => clearTimeout(timer);
    // Keyed on the id: a re-render with the same window must not re-arm the
    // timer, and the answer arriving turns the id null and cancels it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [askingId, onAskTopic]);

  useEffect(() => {
    if (active) onRead(active);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active?.id]);

  // Coming back to the app is reading the window that is open again: no badge
  // was cleared and no cursor moved while it sat behind another window.
  useEffect(() => {
    const again = () => {
      if (!document.hidden && active) onRead(active);
    };
    document.addEventListener('visibilitychange', again);
    window.addEventListener('focus', again);
    return () => {
      document.removeEventListener('visibilitychange', again);
      window.removeEventListener('focus', again);
    };
  }, [active?.id, onRead]);

  useEffect(() => {
    storage.setItem('tazzina.sidebar', String(sidebarW));
  }, [sidebarW]);

  useEffect(() => {
    storage.setItem('tazzina.rail', String(railW));
  }, [railW]);

  useEffect(() => {
    const onResize = () => setViewport(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // A narrower window must not leave a pane wider than the screen can pay for.
  useEffect(() => {
    const visible = infoOpen && Boolean(active) && viewport >= RAIL_BREAKPOINT;
    setSidebarW((width) =>
      clampWidth(width, {
        min: SIDEBAR.min,
        default: SIDEBAR.default,
        max: maxWidthFor(viewport, visible ? railW : 0, SIDEBAR),
      }),
    );
    setRailW((width) =>
      clampWidth(width, {
        min: RAIL.min,
        default: RAIL.default,
        max: maxWidthFor(viewport, sidebarW, RAIL),
      }),
    );
    // Only the viewport invalidates the widths: the panes are clamped against
    // the values they had when it changed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewport]);

  return (
    <div className="app">
      <TopBar
        identity={identity}
        badge={badge}
        theme={theme}
        onTheme={onTheme}
        onSettings={() => setSettingsOpen(true)}
        onDisconnect={onDisconnect}
      />

      <div
        className={`shell ${railVisible ? 'has-rail' : ''} ${active ? '' : 'is-empty'}`}
        style={
          {
            '--sidebar-w': `${sidebarW}px`,
            '--rail-w': `${railW}px`,
          } as React.CSSProperties
        }
      >
        <Resizer
          edge="right"
          className="resizer-sidebar"
          label={tr('shell.sidebarWidth')}
          value={sidebarW}
          bounds={SIDEBAR}
          max={sidebarMax}
          onChange={setSidebarW}
          onReset={() => setSidebarW(SIDEBAR.default)}
          style={{ left: sidebarW - 3 }}
        />
        <Sidebar
          windows={windows}
          activeId={active?.id ?? ''}
          onSelect={setActiveId}
          query={query}
          onQuery={setQuery}
          network={network}
          onNetwork={setNetwork}
          searchRef={searchRef}
          order={display.order}
          layout={display.layout}
          onCommand={(window, command) => onSend(window, command)}
          states={states}
          onDirectory={onDirectory}
          onArchive={onArchive}
        />

        {active ? (
          <ChatPane
            key={active.id}
            window={active}
            messages={activeRows}
            note={note}
            theme={theme}
            strip={display.format === 'strip'}
            onSend={(body) => onSend(active, body)}
            onUploadFile={(file) => onUploadFile(active, file)}
            loadingOlder={loadingOlder === active.id}
            hasOlder={!noOlder[active.id]}
            total={totals[active.id]}
            avatars={avatars}
            protocol={protocol}
            onLoadOlder={() => onLoadOlder(active)}
            infoOpen={railVisible}
            onToggleInfo={() => setInfoOpen((value) => !value)}
            onNotice={(body) => onNotice(active, body)}
            onRefreshMembers={() => onRefreshMembers(active)}
            onAskNames={() =>
              onVerb(active, 'names', { network_id: active.networkId, channel: active.name })
            }
            onChannel={openChannelMenu}
            completeWith={{
              nicks: active.members.map((member) => member.nick),
              channels: windows.filter((w) => w.kind === 'channel').map((w) => w.name),
              commands: slashCommands,
              // «Is this word a channel?» is the network's answer (`CHANTYPES`), not a
              // `#` this file would have to guess.
              ...(active.isupport?.chantypes === undefined
                ? {}
                : { chantypes: active.isupport.chantypes }),
            }}
            session={token ? { server: identity.server, token } : undefined}
            identity={identities[active.network] ?? null}
            arriving={arrivingCount(arrivals ?? {}, active.network)}
            offers={offers[active.id] ?? []}
          />
        ) : (
          <section className="chat-pane chat-pane-empty">
            <div className="pane-empty">
              <h2>{tr('shell.emptyTitle')}</h2>
              <p>{tr('shell.emptyBody')}</p>
            </div>
          </section>
        )}

        {railVisible && active && (
          <>
            <Resizer
              edge="left"
              className="resizer-rail"
              label={tr('shell.railWidth')}
              value={railW}
              bounds={RAIL}
              max={railMax}
              onChange={setRailW}
              onReset={() => setRailW(RAIL.default)}
              style={{ right: railW - 3 }}
            />
            <ProfileRail
              window={active}
              nick={identity.nick}
              hosts={hosts}
              watch={watch}
              onWatch={(nick) => onWatchToggle(active, nick)}
              onAction={(event, payload) =>
                event === 'query'
                  ? onQuery(active, String(payload.nick ?? ''))
                  : onVerb(active, event, payload)
              }
            />
          </>
        )}
      </div>

      {channelAt && (
        <ChannelMenu
          name={channelAt.name}
          known={channelTarget(windows, active, channelAt.name).known !== undefined}
          at={channelAt.at}
          onClose={() => setChannelAt(null)}
          onPick={() => {
            const { known, from } = channelTarget(windows, active, channelAt.name);
            if (known) {
              setActiveId(known.id);
              return;
            }
            // A join is a network request and this is the window in view: it
            // knows its network and its thread is where the answer belongs. No
            // silent exit — a row that does not open is worse than a row that
            // fails and says why.
            if (!from) return;
            onJoin(from, channelAt.name);
            setJoining(channelAt.name);
          }}
        />
      )}

      {who !== null && onWhoClose && (
        <WhoDialog target={who.target} users={who.users} onClose={onWhoClose} />
      )}

      {settingsOpen && (
        <SettingsSheet
          theme={theme}
          onTheme={onTheme}
          locale={locale}
          onLocale={onLocale}
          display={display}
          onDisplay={onDisplay}
          onClose={() => setSettingsOpen(false)}
          watch={watch}
          watchNetworks={networks}
          onWatchSet={onWatchSet}
          highlights={highlights}
          highlightsError={highlightError}
          onHighlightSet={onHighlightSet}
          aliases={aliases}
          onAliasesSet={onAliasesSet}
          session={token ? { server: identity.server, token } : undefined}
          account={identities[active.network]?.account ?? null}
          onAttached={onAttached}
          keepNick={keepNick}
          consentPing={consentPing}
          settingsPush={settingsPush}
          watchErrors={watchErrors}
          serverFacts={serverFacts}
          bundle={bundle}
          onStrip={onStrip}
          onRecover={(slug) => {
            // The verb names a network and nothing else; its rows land in that
            // network's `$server`, so that is the window the verb travels with.
            const target = windows.find(
              (window) => window.network === slug && window.name === '$server',
            );
            if (target) onVerb(target, 'recover', {});
          }}
          onOper={(slug, name, password) => {
            // Same window as `recover`: the verb names a network, and the
            // ircd's answer is a `$server` numeric. The password is not written
            // anywhere — not a row, not a history entry.
            const target = windows.find(
              (window) => window.network === slug && window.name === '$server',
            );
            if (target) onVerb(target, 'oper', { name, password });
          }}
        />
      )}
    </div>
  );
}
