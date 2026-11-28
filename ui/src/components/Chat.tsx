import { useEffect, useMemo, useRef, useState } from 'react';
import type { GrappaWindow, Identity, Message } from '../types';
import { ChatPane } from './ChatPane';
import { ProfileRail } from './ProfileRail';
import { Sidebar } from './Sidebar';
import { TopBar } from './TopBar';

interface Props {
  identity: Identity;
  windows: GrappaWindow[];
  messages: Message[];
  note: string;
  live: boolean;
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
  onDisconnect: () => void;
}

export function Chat({
  identity,
  windows,
  messages,
  note,
  live,
  theme,
  onToggleTheme,
  onDisconnect,
}: Props) {
  const [activeId, setActiveId] = useState(windows[0]?.id ?? '');
  const [query, setQuery] = useState('');
  const [network, setNetwork] = useState('*');
  const [infoOpen, setInfoOpen] = useState(true);
  const searchRef = useRef<HTMLInputElement | null>(null);

  const active = windows.find((window) => window.id === activeId) ?? windows[0];

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        searchRef.current?.focus();
      }
      if (event.key === 'Escape') {
        searchRef.current?.blur();
        setQuery('');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const lastSaid = useMemo(() => {
    const map = new Map<string, Message>();
    for (const message of messages) {
      if (message.kind === 'system') continue;
      map.set(message.windowId, message);
    }
    return map;
  }, [messages]);

  return (
    <div className="app">
      <TopBar
        identity={identity}
        live={live}
        theme={theme}
        onToggleTheme={onToggleTheme}
        onDisconnect={onDisconnect}
      />

      <div className={`shell ${infoOpen && active ? 'has-rail' : ''} ${active ? '' : 'is-empty'}`}>
        <Sidebar
          windows={windows}
          activeId={active?.id ?? ''}
          onSelect={setActiveId}
          query={query}
          onQuery={setQuery}
          network={network}
          onNetwork={setNetwork}
          lastSaid={lastSaid}
          searchRef={searchRef}
          nick={identity.nick}
        />

        {active ? (
          <ChatPane
            key={active.id}
            window={active}
            messages={messages.filter((message) => message.windowId === active.id)}
            live={live}
            note={note}
            infoOpen={infoOpen}
            onToggleInfo={() => setInfoOpen((value) => !value)}
          />
        ) : (
          <section className="chat-pane chat-pane-empty">
            <div className="pane-empty">
              <h2>Nessuna conversazione</h2>
              <p>
                Il server è raggiungibile ma non ha restituito finestre mappabili. La demo, invece,
                è già vestita.
              </p>
            </div>
          </section>
        )}

        {infoOpen && active && <ProfileRail window={active} nick={identity.nick} />}
      </div>
    </div>
  );
}
