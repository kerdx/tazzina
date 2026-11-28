import { useEffect, useRef, useState } from 'react';
import type { GrappaWindow, Identity, Message } from '../types';

interface Props {
  identity: Identity;
  windows: GrappaWindow[];
  messages: Message[];
  note: string;
  live: boolean;
  onDisconnect: () => void;
}

function hue(seed: string): number {
  let hash = 0;
  for (const char of seed) hash = (hash * 31 + char.charCodeAt(0)) % 360;
  return hash;
}

function Avatar({ name, size = 44 }: { name: string; size?: number }) {
  const initial = name.replace(/^[#&@+]/, '').slice(0, 2);
  return (
    <span
      className={`avatar ${name.startsWith('#') ? 'hash' : 'dm'}`}
      style={{
        width: size,
        height: size,
        fontSize: size * 0.36,
        background: `linear-gradient(145deg, hsl(${hue(name)} 62% 46%), hsl(${(hue(name) + 42) % 360} 66% 34%))`,
      }}
    >
      {initial}
    </span>
  );
}

export function Chat({ identity, windows, messages, note, live, onDisconnect }: Props) {
  const [activeId, setActiveId] = useState(windows[0]?.id ?? '');
  const [query, setQuery] = useState('');
  const [network, setNetwork] = useState<string>('*');
  const [info, setInfo] = useState(true);
  const [reply, setReply] = useState<Message | null>(null);
  const [draft, setDraft] = useState('');
  const scroller = useRef<HTMLDivElement | null>(null);

  const networks = ['*', ...new Set(windows.map((window) => window.network))];
  const visible = windows.filter(
    (window) =>
      (network === '*' || window.network === network) &&
      (query.trim() === '' ||
        window.name.toLowerCase().includes(query.trim().toLowerCase())),
  );
  const active = windows.find((window) => window.id === activeId) ?? visible[0] ?? windows[0];
  const thread = messages.filter((message) => message.windowId === active?.id);

  // The list shows the last thing said, the way a chat list should: the topic
  // lives in the header, where it belongs.
  const lastSaid = new Map<string, Message>();
  for (const message of messages) {
    if (message.kind === 'system') continue;
    lastSaid.set(message.windowId, message);
  }

  useEffect(() => {
    const node = scroller.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [active?.id, thread.length]);

  return (
    <div className="app">
      <header className="topbar" data-tauri-drag-region>
        <span className="brand">
          tazzina<span className="dot">.</span>
        </span>
        <span className={`chip ${live ? 'live' : 'demo'}`}>
          {live ? `${identity.nick} @ ${identity.server.replace(/^https?:\/\//, '')}` : 'demo'}
        </span>
        <span className="protocol">protocollo {identity.protocol}</span>
        <span className="spacer" />
        <button className="icon" title="Impostazioni" aria-label="Impostazioni">
          ⚙
        </button>
        <button className="icon" title="Disconnetti" aria-label="Disconnetti" onClick={onDisconnect}>
          ⏻
        </button>
      </header>

      <div className={`shell ${info ? 'with-rail' : ''}`}>
        <aside className="sidebar">
          <div className="search">
            <span className="mag">⌕</span>
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Cerca"
              spellCheck={false}
            />
            <kbd>⌘K</kbd>
          </div>

          <div className="networks">
            {networks.map((name) => (
              <button
                key={name}
                className={network === name ? 'on' : ''}
                onClick={() => setNetwork(name)}
              >
                {name === '*' ? 'Tutte' : name}
              </button>
            ))}
          </div>

          <div className="rows">
            {visible.map((window) => (
              <button
                key={window.id}
                className={`row ${window.id === active?.id ? 'on' : ''}`}
                onClick={() => setActiveId(window.id)}
              >
                <Avatar name={window.name} />
                <span className="row-body">
                  <span className="row-top">
                    <span className="row-name">
                      {window.name}
                      {window.e2e && <span className="lock" title="cifrata end-to-end">🔒</span>}
                      {window.muted && <span className="mute" title="silenziata">🔕</span>}
                    </span>
                    <span className="row-time">{window.lastActivity}</span>
                  </span>
                  <span className="row-bottom">
                    <span className="row-last">{preview(window, lastSaid.get(window.id))}</span>
                    {window.unread > 0 && (
                      <span className={`badge ${window.mention ? 'mention' : ''}`}>
                        {window.unread}
                      </span>
                    )}
                  </span>
                </span>
              </button>
            ))}
            {visible.length === 0 && <div className="empty-rows">niente qui</div>}
          </div>
        </aside>

        <main className="chat">
          {active && (
            <>
              <header className="chat-head">
                <Avatar name={active.name} size={40} />
                <div className="chat-title">
                  <h2>
                    {active.name}
                    {active.e2e && <span className="lock" title="cifrata end-to-end">🔒</span>}
                  </h2>
                  <p>
                    {active.kind === 'channel'
                      ? `${active.members.length || '–'} membri · ${active.topic ?? 'nessun topic'}`
                      : `@ ${active.network} · cifrata end-to-end`}
                  </p>
                </div>
                <button className="icon" title="Cerca nella conversazione">⌕</button>
                <button
                  className="icon"
                  title="Pannello info"
                  onClick={() => setInfo((value) => !value)}
                >
                  ☰
                </button>
              </header>

              <div className="messages" ref={scroller}>
                <div className="thread">
                  <div className="day">Oggi</div>
                {thread.map((message) => (
                  <Bubble key={message.id} message={message} onReply={() => setReply(message)} />
                ))}
                  {thread.length === 0 && (
                    <div className="empty-thread">
                      <strong>{note}</strong>
                      <p>
                        Nessuna riga di scrollback mappata per questa finestra: la forma delle righe
                        arriva dal server e non la invento. La demo, invece, è già vestita.
                      </p>
                    </div>
                  )}
                </div>
              </div>

              <footer className="composer-wrap">
                {reply && (
                  <div className="reply-bar">
                    <span className="reply-author">{reply.author || 'tu'}</span>
                    <span className="reply-body">{reply.body}</span>
                    <button className="icon" onClick={() => setReply(null)} aria-label="Annulla">
                      ✕
                    </button>
                  </div>
                )}
                <form
                  className="composer"
                  onSubmit={(event) => {
                    event.preventDefault();
                    setDraft('');
                    setReply(null);
                  }}
                >
                  <button type="button" className="icon" title="Allega">
                    📎
                  </button>
                  <input
                    value={draft}
                    onChange={(event) => setDraft(event.target.value)}
                    placeholder={live ? `Scrivi in ${active.name}` : 'Demo: l’invio arriva con la connessione'}
                  />
                  <button type="button" className="icon" title="Emoji">
                    ☺
                  </button>
                  <button
                    type="submit"
                    className="send"
                    disabled={!live || draft.trim().length === 0}
                    title={live ? 'Invia' : 'Serve una connessione reale'}
                  >
                    ➤
                  </button>
                </form>
              </footer>
            </>
          )}
        </main>

        {info && active && (
          <aside className="rail">
            <div className="rail-head">
              <Avatar name={active.name} size={72} />
              <h3>{active.name}</h3>
              <p className="rail-sub">
                {active.network} · {active.kind === 'channel' ? 'canale' : 'messaggio diretto'}
              </p>
            </div>
            {active.topic && (
              <div className="rail-block">
                <span className="rail-label">Topic</span>
                <p>{active.topic}</p>
              </div>
            )}
            <div className="rail-block">
              <span className="rail-label">Membri</span>
              <ul className="members">
                {active.members.map((member) => (
                  <li key={member.nick}>
                    <Avatar name={member.nick} size={28} />
                    <span className="mode">{member.mode}</span>
                    <span className="member-nick">{member.nick}</span>
                  </li>
                ))}
                {active.members.length === 0 && <li className="muted">nessun membro mappato</li>}
              </ul>
            </div>
            <div className="rail-block">
              <span className="rail-label">Stato</span>
              <ul className="facts">
                <li>Cifratura: {active.e2e ? 'end-to-end' : 'no'}</li>
                <li>Silenziata: {active.muted ? 'sì' : 'no'}</li>
                <li>Non letti: {active.unread}</li>
              </ul>
            </div>
          </aside>
        )}
      </div>
    </div>
  );
}

function preview(window: GrappaWindow, last: Message | undefined): string {
  if (!last) {
    return window.kind === 'channel' ? `${window.members.length} membri` : 'nessun messaggio';
  }
  const who = last.own ? 'Tu' : last.author;
  const what = last.body || last.attachment?.name || 'allegato';
  return `${who}: ${what}`;
}

function Bubble({ message, onReply }: { message: Message; onReply: () => void }) {
  if (message.kind === 'system') {
    return <div className="system">{message.body}</div>;
  }
  return (
    <div className={`bubble-row ${message.own ? 'own' : ''}`}>
      <div className={`bubble ${message.own ? 'own' : ''}`}>
        {!message.own && <span className="author">{message.author}</span>}
        {message.replyTo && (
          <div className="quote">
            <span className="quote-author">{message.replyTo.author}</span>
            <span className="quote-body">{message.replyTo.body}</span>
          </div>
        )}
        {message.attachment && (
          <div className={`attachment ${message.attachment.kind}`}>
            <span className="thumb" />
            <span className="attach-meta">
              <strong>{message.attachment.name}</strong>
              <small>{message.attachment.meta}</small>
            </span>
          </div>
        )}
        {message.body && message.body !== message.attachment?.name && (
          <p className="body">{message.body}</p>
        )}
        <span className="meta">
          {message.e2e && <span className="lock">🔒</span>}
          {message.time}
        </span>
        <button className="reply-button" onClick={onReply} title="Rispondi">
          ↩
        </button>
      </div>
    </div>
  );
}
