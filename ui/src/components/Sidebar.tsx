import { useMemo, useRef, useState } from 'react';
import type { KeyboardEvent, RefObject } from 'react';
import type { GrappaWindow } from '../types';
import { tc, useT } from '../i18n';
import { showsEventBadge } from '../displayPrefs';
import { drawnGroups, drawnWindows } from '../settings';
import { windowActions } from '../windowMenu';
import { WindowMenu } from './WindowMenu';
import type { Layout, Order } from '../settings';
import { modLabel } from '../keys';
import { isNavKey, nextRow } from '../listNav';
import {
  ArchiveIcon,
  BellOffIcon,
  CloseIcon,
  ListIcon,
  LockIcon,
  MoreIcon,
  PinIcon,
  SearchIcon,
} from './Icons';

/**
 * The four states a dot may claim, and the words for them.
 *
 * A map rather than a template literal: the key type is checked at the lookup,
 * so a state with no sentence cannot reach the screen as `list.netState.undefined`.
 */
const NET_STATE_KEY = {
  connected: 'list.netState.connected',
  connecting: 'list.netState.connecting',
  parked: 'list.netState.parked',
  failed: 'list.netState.failed',
} as const;

interface Props {
  windows: GrappaWindow[];
  activeId: string;
  onSelect: (id: string) => void;
  query: string;
  onQuery: (value: string) => void;
  network: string;
  onNetwork: (value: string) => void;
  searchRef: RefObject<HTMLInputElement | null>;
  order: Order;
  layout: Layout;
  /** What the channel menu does: it runs a slash command on that window. */
  onCommand: (window: GrappaWindow, command: string) => void;
  /** Opens the channel directory of one network. */
  onDirectory?: (network: string) => void;
  /** Opens the archive of the network in view: what is kept and not shown. */
  onArchive?: () => void;
  /**
   * The live state of each network as the socket reports it (`parked`,
   * `connected`, `connecting`), keyed by slug: a dot beside the network tab.
   *
   * Not from `/boot`: that row is a snapshot, and a network parked from another
   * client keeps saying `connected` there until the page reloads. The socket is
   * what makes the dot live.
   */
  states?: Record<string, string>;
}

export function Sidebar({
  windows,
  activeId,
  onSelect,
  query,
  onQuery,
  network,
  onNetwork,
  searchRef,
  order,
  layout,
  onCommand,
  onDirectory,
  onArchive,
  states = {},
}: Props) {
  const tr = useT();
  const [menu, setMenu] = useState<{ window: GrappaWindow; at: { x: number; y: number } } | null>(
    null,
  );
  const list = useRef<HTMLDivElement | null>(null);
  /**
   * The dot's state for a network tab, or nothing.
   *
   * `'*'` is a filter, not a network, and a slug nobody reported on gets no dot
   * rather than an invented `connected`: the only states a dot may claim are the
   * four the socket and `/networks` actually name.
   */
  const stateOf = (name: string): 'connected' | 'connecting' | 'parked' | 'failed' | null => {
    if (name === '*') return null;
    const state = states[name];
    return state === 'connected' ||
      state === 'connecting' ||
      state === 'parked' ||
      state === 'failed'
      ? state
      : null;
  };
  // Everything below is derived from a list the parent already holds, and the
  // sidebar re-renders for every row that lands in any window. Sorting,
  // grouping and re-filtering twenty windows when nothing but the clock changed
  // is work nobody sees; the unread totals are one pass instead of one per tab.
  const { networks, pinned, rest, groups, unread, empty } = useMemo(() => {
    // A network's own window is not a row: its heading is the door to it, and a
    // list that showed both would say the same thing twice.
    const listed = windows.filter((window) => window.kind !== 'server');
    // The rows come from `settings.ts` — the search, the network tab, the layout
    // and the order in one function — and the headings from the same filter, so
    // what is drawn here and what the keyboard walks cannot drift apart.
    const groups = layout === 'grouped' ? drawnGroups(windows, order, { query }) : [];
    // In the grouped layout the tabs would filter a single column twice: the
    // heading already says which network a row belongs to, so every network shows.
    const visible =
      layout === 'grouped'
        ? groups.flatMap((group) => group.windows)
        : drawnWindows(windows, order, 'tabs', { query, network });
    const totals = new Map<string, number>();
    for (const window of listed) {
      totals.set(window.network, (totals.get(window.network) ?? 0) + window.unread);
      totals.set('*', (totals.get('*') ?? 0) + window.unread);
    }
    // An empty list has three causes and the reader is owed the right one: a
    // search that matched nothing, a network tab with no conversations behind
    // it, or an account with nothing open at all.
    const empty: 'query' | 'network' | 'none' | null =
      visible.length > 0
        ? null
        : query.trim() !== ''
          ? 'query'
          : layout === 'tabs' && network !== '*'
            ? 'network'
            : 'none';
    return {
      networks: ['*', ...Array.from(new Set(listed.map((window) => window.network)))],
      pinned: visible.filter((window) => window.pinned),
      rest: visible.filter((window) => !window.pinned),
      groups,
      unread: (name: string) => totals.get(name) ?? 0,
      empty,
    };
  }, [windows, query, layout, network, order]);

  /**
   * The arrow keys walk the list.
   *
   * Focus moves and nothing is opened: a listbox that selected on every arrow
   * would mark the unread rows it passed as read, and the reader asked for the
   * next one, not for all of them.
   */
  const walk = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!isNavKey(event.key)) return;
    const rows = Array.from(list.current?.querySelectorAll<HTMLElement>('[role="option"]') ?? []);
    const at = rows.indexOf(document.activeElement as HTMLElement);
    const next = nextRow(at, rows.length, event.key);
    if (next < 0) return;
    event.preventDefault();
    rows[next].focus();
  };

  /**
   * What a window that is not simply a conversation has to say about itself.
   *
   * It rides where the timestamp rides, and only when there is no unread count:
   * a row gets one thing on its right edge, never two stacked, because the eye
   * reads that column as a single fact.
   */
  const stateWord = (window: GrappaWindow): string | null => {
    switch (window.state) {
      case 'pending':
        return tr('list.state.pending');
      case 'invited':
        return tr('list.state.invited');
      case 'failed':
        return tr('list.state.failed');
      case 'kicked':
        return tr('list.state.kicked');
      default:
        return null;
    }
  };

  const row = (window: GrappaWindow) => {
    const state = stateWord(window);
    const actions = windowActions(window);
    return (
      <div
        key={window.id}
        id={`row-${window.id}`}
        role="option"
        tabIndex={0}
        aria-selected={window.id === activeId}
        className={`chat-row ${window.id === activeId ? 'is-active' : ''}${
          window.unread > 0 ? ' has-unread' : ''
        }${actions.length > 0 ? ' has-menu' : ''}`}
        data-state={window.state ?? undefined}
        onClick={() => onSelect(window.id)}
        onKeyDown={(event) => {
          // A button's Enter and Space, on a div: the row stopped being a button
          // because it now holds one, and the menu has to be reachable without a
          // right-click.
          if (event.key !== 'Enter' && event.key !== ' ') return;
          event.preventDefault();
          onSelect(window.id);
        }}
        onContextMenu={(event) => {
          // The webview's own menu offers Reload, which throws the session away
          // and lands on the door. A right-click here is about a channel.
          event.preventDefault();
          if (actions.length === 0) return;
          setMenu({ window, at: { x: event.clientX, y: event.clientY } });
        }}
      >
        <span
          className="chat-row-dot"
          data-state={window.state ?? undefined}
          data-presence={window.kind === 'channel' ? undefined : (window.presence ?? 'offline')}
          data-unread={window.unread > 0 ? 'yes' : undefined}
          aria-hidden="true"
        />
        <span className="chat-row-head">
          <span className="chat-row-name">
            <span className="truncate">{window.name}</span>
            {window.pinned && <PinIcon size={13} className="row-icon" />}
            {window.e2e && <LockIcon size={13} className="row-icon" />}
            {window.muted && <BellOffIcon size={13} className="row-icon" />}
          </span>
          {window.unread > 0 && (window.severity !== 'event' || showsEventBadge()) ? (
            // `@N` when the server counted mentions (#267): the number a reader
            // acts on, where the total is how much came in. The colour is the
            // server's `severity`, so `mention` and `message` are two inks
            // instead of one boolean.
            <span
              className={`unread ${window.mention ? 'is-mention' : ''}`}
              data-severity={window.severity}
              aria-label={
                window.mention
                  ? tr('list.unreadMentions', {
                      count: window.mentions ?? window.unread,
                      total: window.unread,
                    })
                  : tc('list.unread', window.unread)
              }
            >
              {window.mention ? `@${window.mentions ?? window.unread}` : window.unread}
            </span>
          ) : state !== null ? (
            <span className="chat-row-state" data-state={window.state}>
              {state}
            </span>
          ) : (
            <span className="chat-row-time">{window.lastActivity}</span>
          )}
          {actions.length > 0 && (
            <button
              type="button"
              className="row-more"
              aria-label={tr('list.moreActions')}
              title={tr('list.moreActions')}
              aria-haspopup="menu"
              onClick={(event) => {
                // Without this, opening the menu also opens the channel: the
                // click bubbles to the row.
                event.stopPropagation();
                const rect = event.currentTarget.getBoundingClientRect();
                setMenu({ window, at: { x: rect.right, y: rect.bottom } });
              }}
              onKeyDown={(event) => {
                // The row's own Enter and Space are one level up.
                if (event.key === 'Enter' || event.key === ' ') event.stopPropagation();
              }}
            >
              <MoreIcon size={16} />
            </button>
          )}
        </span>
      </div>
    );
  };

  return (
    <aside className="sidebar">
      {menu && (
        <WindowMenu
          name={menu.window.name}
          actions={windowActions(menu.window)}
          at={menu.at}
          onClose={() => setMenu(null)}
          onPick={(action) => onCommand(menu.window, action.command)}
        />
      )}
      <div className="sidebar-top">
        <label className="search-field">
          <SearchIcon size={18} />
          <input
            ref={searchRef}
            value={query}
            onChange={(event) => onQuery(event.target.value)}
            placeholder={tr('list.search')}
            aria-label={tr('list.searchAria')}
            spellCheck={false}
          />
          {query ? (
            <button
              type="button"
              className="search-clear"
              onClick={() => onQuery('')}
              aria-label={tr('list.searchClear')}
            >
              <CloseIcon size={14} />
            </button>
          ) : (
            <kbd>{modLabel()}K</kbd>
          )}
        </label>
        {onArchive && (
          <button
            type="button"
            className="icon-button dir-open"
            onClick={onArchive}
            aria-label={tr('list.archiveOpen')}
            title={tr('list.archiveOpen')}
          >
            <ArchiveIcon size={18} />
          </button>
        )}

        {layout === 'tabs' && (
          <div className="folders-row">
            <div className="folders" role="tablist" aria-label={tr('list.networks')}>
              {networks.map((name) => {
                const state = stateOf(name);
                return (
                <button
                  key={name}
                  role="tab"
                  aria-selected={network === name}
                  className={network === name ? 'is-on' : ''}
                  onClick={() => onNetwork(name)}
                >
                  {state !== null && (
                    <span
                      className={`net-dot net-${state}`}
                      title={tr(NET_STATE_KEY[state])}
                      aria-label={tr(NET_STATE_KEY[state])}
                    />
                  )}
                  {name === '*' ? tr('list.allNetworks') : name}
                  {unread(name) > 0 && <span className="folder-count">{unread(name)}</span>}
                </button>
                );
              })}
            </div>
            {/* The tab row is the network row of this layout: the button belongs to
                the tab that is on, not to the sidebar as a whole. With «tutte»
                selected there is no one network to browse, so it opens on the first. */}
            {onDirectory && (
              <button
                type="button"
                className="network-dir"
                onClick={() => onDirectory(network === '*' ? (networks[1] ?? '*') : network)}
                aria-label={tr('list.directoryOpen')}
                title={tr('list.directoryOpen')}
              >
                <ListIcon size={13} />
              </button>
            )}
          </div>
        )}
      </div>

      <div
        className="chat-rows"
        ref={list}
        onKeyDown={walk}
        role="listbox"
        aria-label={tr('list.conversations')}
        /* No `aria-activedescendant`: the focus really moves from row to row, and
           naming a different row as the active one on a focused listbox would
           tell a screen reader the focus is somewhere it is not. */
      >
        {layout === 'grouped'
          ? groups.map((group) => {
              // Channels, not windows: a heading that said «(5)» over three
              // channels and two conversations would be counting something the
              // reader is not looking at. A network of nothing but conversations
              // gets no count at all rather than a zero.
              const channels = group.windows.filter((window) => window.kind === 'channel').length;
              // Two doors, side by side and different: the name opens the window
              // the network keeps for itself — what the server says, as lines — and
              // the glyph beside it opens the list of channels to join.
              const server = windows.find(
                (window) => window.kind === 'server' && window.network === group.network,
              );
              return (
                <div className="window-group" key={group.network}>
                  <div className="list-label network-label">
                    {server ? (
                      <button
                        type="button"
                        className="network-door"
                        onClick={() => onSelect(server.id)}
                        title={tr('list.networkMessages')}
                        aria-label={`${tr('list.networkMessages')} — ${group.network}`}
                      >
                        <span className="network-name">{group.network}</span>
                        {channels > 0 && <span className="network-count">({channels})</span>}
                      </button>
                    ) : (
                      <>
                        <span className="network-name">{group.network}</span>
                        {channels > 0 && <span className="network-count">({channels})</span>}
                      </>
                    )}
                    {/* The door to the channels of *this* network, on its own
                        heading: the one in the search row could only guess which
                        network the reader meant. */}
                    {onDirectory && (
                      <button
                        type="button"
                        className="network-dir"
                        onClick={() => onDirectory(group.network)}
                        aria-label={tr('list.directoryOpen')}
                        title={tr('list.directoryOpen')}
                      >
                        <ListIcon size={13} />
                      </button>
                    )}
                    {group.unread > 0 && <span className="folder-count">{group.unread}</span>}
                  </div>
                  {group.windows.map(row)}
                </div>
              );
            })
          : (
            <>
              {pinned.length > 0 && (
                <>
                  <div className="list-label">{tr('list.pinned')}</div>
                  {pinned.map(row)}
                  {rest.length > 0 && <div className="list-label">{tr('list.allChats')}</div>}
                </>
              )}
              {rest.map(row)}
            </>
          )}
        {empty !== null && (
          <div className="list-empty">
            {empty === 'query' && <SearchIcon size={22} />}
            <p>
              {empty === 'query'
                ? tr('list.emptyQuery', { query })
                : empty === 'network'
                  ? tr('list.emptyNetwork', { network })
                  : tr('list.emptyAll')}
            </p>
          </div>
        )}
      </div>
    </aside>
  );
}
