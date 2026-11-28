import type { RefObject } from 'react';
import type { GrappaWindow, Message } from '../types';
import { Avatar } from './Avatar';
import { BellOffIcon, CloseIcon, LockIcon, PinIcon, SearchIcon } from './Icons';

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
}

function preview(window: GrappaWindow, last: Message | undefined, nick: string) {
  if (!last) {
    return window.kind === 'channel' ? `${window.members.length} membri` : 'nessun messaggio';
  }
  const who = last.own ? 'Tu' : last.author === nick ? 'Tu' : last.author;
  const what = last.body || last.attachment?.name || 'allegato';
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
}: Props) {
  const networks = ['*', ...Array.from(new Set(windows.map((window) => window.network)))];
  const visible = windows.filter(
    (window) =>
      (network === '*' || window.network === network) &&
      (query.trim() === '' || window.name.toLowerCase().includes(query.trim().toLowerCase())),
  );
  const pinned = visible.filter((window) => window.pinned);
  const rest = visible.filter((window) => !window.pinned);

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
        onClick={() => onSelect(window.id)}
      >
        <Avatar name={window.name} size={42} presence={window.presence ?? null} />
        <span className="chat-row-main">
          <span className="chat-row-head">
            <span className="chat-row-name">
              <span className="truncate">{window.name}</span>
              {window.e2e && <LockIcon size={13} className="row-icon" />}
              {window.muted && <BellOffIcon size={13} className="row-icon" />}
            </span>
            <span className="chat-row-time">{window.lastActivity}</span>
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
      <div className="sidebar-top">
        <label className="search-field">
          <SearchIcon size={18} />
          <input
            ref={searchRef}
            value={query}
            onChange={(event) => onQuery(event.target.value)}
            placeholder="Cerca"
            aria-label="Cerca conversazioni"
            spellCheck={false}
          />
          {query ? (
            <button
              type="button"
              className="search-clear"
              onClick={() => onQuery('')}
              aria-label="Cancella la ricerca"
            >
              <CloseIcon size={14} />
            </button>
          ) : (
            <kbd>⌘K</kbd>
          )}
        </label>

        <div className="folders" role="tablist" aria-label="Reti">
          {networks.map((name) => (
            <button
              key={name}
              role="tab"
              aria-selected={network === name}
              className={network === name ? 'is-on' : ''}
              onClick={() => onNetwork(name)}
            >
              {name === '*' ? 'Tutte' : name}
              {unread(name) > 0 && <span className="folder-count">{unread(name)}</span>}
            </button>
          ))}
        </div>
      </div>

      <div
        className="chat-rows"
        role="listbox"
        aria-label="Conversazioni"
        aria-activedescendant={activeId ? `row-${activeId}` : undefined}
      >
        {pinned.length > 0 && (
          <>
            <div className="list-label">Fissate</div>
            {pinned.map(row)}
            {rest.length > 0 && <div className="list-label">Tutte le chat</div>}
          </>
        )}
        {rest.map(row)}
        {visible.length === 0 && (
          <div className="list-empty">
            <SearchIcon size={22} />
            <p>Nessuna conversazione per «{query}»</p>
          </div>
        )}
      </div>
    </aside>
  );
}
