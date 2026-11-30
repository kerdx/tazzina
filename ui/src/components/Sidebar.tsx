import { useMemo, useRef, useState } from 'react';
import type { KeyboardEvent, RefObject } from 'react';
import type { GrappaWindow, Message } from '../types';
import { t, tc, useT } from '../i18n';
import { groupByNetwork, orderWindows } from '../settings';
import { windowActions } from '../windowMenu';
import { WindowMenu } from './WindowMenu';
import type { Layout, Order } from '../settings';
import { Avatar } from './Avatar';
import { modLabel } from '../keys';
import { isNavKey, nextRow } from '../listNav';
import {
  ArchiveIcon,
  BellOffIcon,
  CloseIcon,
  GlobeIcon,
  LockIcon,
  MoreIcon,
  PinIcon,
  SearchIcon,
} from './Icons';

interface Props {
  windows: GrappaWindow[];
  activeId: string;
  onSelect: (id: string) => void;
  query: string;
  onQuery: (value: string) => void;
  network: string;
  onNetwork: (value: string) => void;
  lastSaid: Map<string, Message>;
  searchRef: RefObject<HTMLInputElement | null>;
  nick: string;
  order: Order;
  layout: Layout;
  /** What the channel menu does: it runs a slash command on that window. */
  onCommand: (window: GrappaWindow, command: string) => void;
  /** Opens the channel directory of the network in view. */
  onDirectory?: () => void;
  /** Opens the archive of the network in view: what is kept and not shown. */
  onArchive?: () => void;
}

// A plain helper, so `t`/`tc` rather than a hook: the language is read at call
// time, and `Sidebar` re-renders on a change through its own `useT()`.
function preview(window: GrappaWindow, last: Message | undefined, nick: string) {
  if (!last) {
    return window.kind === 'channel'
      ? tc('list.members', window.members.length)
      : t('list.noMessages');
  }
  const who = last.own ? t('list.you') : last.author === nick ? t('list.you') : last.author;
  const what = last.body || last.attachment?.name || t('list.attachment');
  return { who, what };
}

export function Sidebar({
  windows,
  activeId,
  onSelect,
  query,
  onQuery,
  network,
  onNetwork,
  lastSaid,
  searchRef,
  nick,
  order,
  layout,
  onCommand,
  onDirectory,
  onArchive,
}: Props) {
  const tr = useT();
  const [menu, setMenu] = useState<{ window: GrappaWindow; at: { x: number; y: number } } | null>(
    null,
  );
  const list = useRef<HTMLDivElement | null>(null);
  const needle = query.trim().toLowerCase();
  // Everything below is derived from a list the parent already holds, and the
  // sidebar re-renders for every row that lands in any window. Sorting,
  // grouping and re-filtering twenty windows when nothing but the clock changed
  // is work nobody sees; the unread totals are one pass instead of one per tab.
  const { networks, visible, pinned, rest, groups, unread } = useMemo(() => {
    const matching = windows.filter(
      (window) => needle === '' || window.name.toLowerCase().includes(needle),
    );
    // In the grouped layout the tabs would filter a single column twice: the
    // heading already says which network a row belongs to, so every network shows.
    const visible =
      layout === 'grouped'
        ? orderWindows(matching, order)
        : orderWindows(
            matching.filter((window) => network === '*' || window.network === network),
            order,
          );
    const totals = new Map<string, number>();
    for (const window of windows) {
      totals.set(window.network, (totals.get(window.network) ?? 0) + window.unread);
      totals.set('*', (totals.get('*') ?? 0) + window.unread);
    }
    return {
      networks: ['*', ...Array.from(new Set(windows.map((window) => window.network)))],
      visible,
      pinned: visible.filter((window) => window.pinned),
      rest: visible.filter((window) => !window.pinned),
      groups: layout === 'grouped' ? groupByNetwork(matching, order) : [],
      unread: (name: string) => totals.get(name) ?? 0,
    };
  }, [windows, needle, layout, network, order]);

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
      case 'left':
        return tr('list.state.left');
      default:
        return null;
    }
  };

  const row = (window: GrappaWindow) => {
    const last = lastSaid.get(window.id);
    const snippet = preview(window, last, nick);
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
        <Avatar name={window.name} size={30} presence={window.presence ?? null} />
        <span className="chat-row-main">
          <span className="chat-row-head">
            <span className="chat-row-name">
              <span className="truncate">{window.name}</span>
              {window.e2e && <LockIcon size={13} className="row-icon" />}
              {window.muted && <BellOffIcon size={13} className="row-icon" />}
            </span>
            {window.unread > 0 ? (
              <span
                className={`unread ${window.mention ? 'is-mention' : ''}`}
                aria-label={tc('list.unread', window.unread)}
              >
                {window.unread}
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
          <span className="chat-row-sub">
            <span className="chat-row-preview">
              {typeof snippet === 'string' ? (
                snippet
              ) : (
                <>
                  {last?.own && <span className="own-prefix">{snippet.who}:</span>}
                  {snippet.what}
                </>
              )}
            </span>
            {window.pinned && window.unread === 0 && (
              <PinIcon size={13} className="row-icon row-icon-end" />
            )}
          </span>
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
        {onDirectory && (
          <button
            type="button"
            className="icon-button dir-open"
            onClick={onDirectory}
            aria-label={tr('list.directoryOpen')}
            title={tr('list.directoryOpen')}
          >
            <GlobeIcon size={18} />
          </button>
        )}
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
        <div className="folders" role="tablist" aria-label={tr('list.networks')}>
          {networks.map((name) => (
            <button
              key={name}
              role="tab"
              aria-selected={network === name}
              className={network === name ? 'is-on' : ''}
              onClick={() => onNetwork(name)}
            >
              {name === '*' ? tr('list.allNetworks') : name}
              {unread(name) > 0 && <span className="folder-count">{unread(name)}</span>}
            </button>
          ))}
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
          ? groups.map((group) => (
              <div className="window-group" key={group.network}>
                <div className="list-label">
                  {group.network}
                  {group.unread > 0 && <span className="folder-count">{group.unread}</span>}
                </div>
                {group.windows.map(row)}
              </div>
            ))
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
        {visible.length === 0 && (
          <div className="list-empty">
            <SearchIcon size={22} />
            <p>{tr('list.emptyQuery', { query })}</p>
          </div>
        )}
      </div>
    </aside>
  );
}
