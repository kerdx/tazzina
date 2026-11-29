import { useState } from 'react';
import type { RefObject } from 'react';
import type { GrappaWindow, Message } from '../types';
import { t, tc, useT } from '../i18n';
import { groupByNetwork, orderWindows } from '../settings';
import { windowActions } from '../windowMenu';
import { WindowMenu } from './WindowMenu';
import type { Layout, Order } from '../settings';
import { Avatar } from './Avatar';
import { modLabel } from '../keys';
import { BellOffIcon, CloseIcon, GlobeIcon, LockIcon, PinIcon, SearchIcon } from './Icons';
import type { NetworkRef } from '../boot';
import { presenceOf } from '../watch';
import type { WatchState } from '../watch';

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
  /** The watch lists and presence, keyed by network id; absent at the door. */
  watch?: WatchState;
  /** `/boot`'s id → slug pairs, so the watch section can name a network. */
  watchNetworks?: NetworkRef[];
  /** Add (watching=false) or remove (watching=true) a nick, by network slug. */
  onWatchSet?: (network: string, nick: string, watching: boolean) => void;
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
  watch,
  watchNetworks,
  onWatchSet,
}: Props) {
  const tr = useT();
  const [menu, setMenu] = useState<{ window: GrappaWindow; at: { x: number; y: number } } | null>(
    null,
  );
  /** The nick being added to a network's watch list, per network slug. */
  const [watchDraft, setWatchDraft] = useState<Record<string, string>>({});
  const networks = ['*', ...Array.from(new Set(windows.map((window) => window.network)))];
  const needle = query.trim().toLowerCase();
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
  const pinned = visible.filter((window) => window.pinned);
  const rest = visible.filter((window) => !window.pinned);
  const groups = layout === 'grouped' ? groupByNetwork(matching, order) : [];

  const unread = (name: string) =>
    windows
      .filter((window) => name === '*' || window.network === name)
      .reduce((total, window) => total + window.unread, 0);

  const row = (window: GrappaWindow) => {
    const last = lastSaid.get(window.id);
    const snippet = preview(window, last, nick);
    return (
      <button
        key={window.id}
        id={`row-${window.id}`}
        role="option"
        aria-selected={window.id === activeId}
        className={`chat-row ${window.id === activeId ? 'is-active' : ''}`}
        data-state={window.state ?? undefined}
        aria-haspopup={windowActions(window).length > 0 ? 'menu' : undefined}
        onClick={() => onSelect(window.id)}
        onContextMenu={(event) => {
          // The webview's own menu offers Reload, which throws the session away
          // and lands on the door. A right-click here is about a channel.
          event.preventDefault();
          const rows = windowActions(window);
          if (rows.length === 0) return;
          setMenu({ window, at: { x: event.clientX, y: event.clientY } });
        }}
      >
        <Avatar name={window.name} size={42} presence={window.presence ?? null} />
        <span className="chat-row-main">
          <span className="chat-row-head">
            <span className="chat-row-name">
              <span className="truncate">{window.name}</span>
              {window.e2e && <LockIcon size={13} className="row-icon" />}
              {window.muted && <BellOffIcon size={13} className="row-icon" />}
            </span>
            <span className="chat-row-time">
              {window.state === 'pending'
                ? tr('list.state.pending')
                : window.state === 'invited'
                  ? tr('list.state.invited')
                  : window.state === 'failed'
                    ? tr('list.state.failed')
                    : window.state === 'kicked'
                      ? tr('list.state.kicked')
                      : window.state === 'left'
                        ? tr('list.state.left')
                        : window.lastActivity}
            </span>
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
            {window.unread > 0 && (
              <span className={`unread ${window.mention ? 'is-mention' : ''}`}>
                {window.unread}
              </span>
            )}
            {window.pinned && window.unread === 0 && (
              <PinIcon size={13} className="row-icon row-icon-end" />
            )}
          </span>
        </span>
      </button>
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
        role="listbox"
        aria-label={tr('list.conversations')}
        aria-activedescendant={activeId ? `row-${activeId}` : undefined}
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

      {watch && watchNetworks && onWatchSet && (
        <div className="watch-section">
          <div className="list-label">{tr('list.watchlist')}</div>
          {watchNetworks.map((ref) => {
            const nicks = watch.lists[String(ref.id)] ?? [];
            const draft = watchDraft[ref.slug] ?? '';
            return (
              <div className="watch-net" key={ref.slug}>
                <div className="watch-net-head">{ref.slug}</div>
                {nicks.length > 0 && (
                  <ul className="watch-rows">
                    {nicks.map((watched) => {
                      const presence = presenceOf(watch, ref.id, watched);
                      return (
                        <li key={watched} className="watch-row">
                          <Avatar
                            name={watched}
                            size={20}
                            presence={presence === 'online' ? 'online' : presence === 'offline' ? 'offline' : null}
                          />
                          <span className="truncate">{watched}</span>
                          <button
                            type="button"
                            className="watch-remove"
                            aria-label={tr('list.unwatch', { nick: watched })}
                            title={tr('list.unwatch', { nick: watched })}
                            onClick={() => onWatchSet(ref.slug, watched, true)}
                          >
                            <CloseIcon size={12} />
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
                <form
                  className="watch-add"
                  onSubmit={(event) => {
                    event.preventDefault();
                    const nick = draft.trim();
                    if (nick === '') return;
                    onWatchSet(ref.slug, nick, false);
                    setWatchDraft((current) => ({ ...current, [ref.slug]: '' }));
                  }}
                >
                  <input
                    value={draft}
                    onChange={(event) =>
                      setWatchDraft((current) => ({ ...current, [ref.slug]: event.target.value }))
                    }
                    placeholder={tr('list.watchAdd')}
                    aria-label={tr('list.watchAddAria', { network: ref.slug })}
                    spellCheck={false}
                    autoComplete="off"
                  />
                </form>
              </div>
            );
          })}
        </div>
      )}
    </aside>
  );
}
