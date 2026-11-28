import { useCallback, useEffect, useRef, useState } from 'react';
import { Chat } from './components/Chat';
import { Onboarding } from './components/Onboarding';
import { members as fetchMembers, sendMessage } from './api';
import { demoIdentity, demoMessages, demoWindows } from './demo';
import { applyLive, membersFrom } from './live';
import { openSocket } from './socket';
import type { Connection } from './socket';
import { parseSlash } from './slash';
import { THEME_KEY, applyTheme, initialTheme } from './theme';
import type { Theme } from './theme';
import type { GrappaWindow, Identity, Message } from './types';

const SERVER_KEY = 'tazzina.server';

type Stage =
  | { at: 'door' }
  | {
      at: 'chat';
      identity: Identity;
      note: string;
      live: boolean;
      /** Only a live session has one: the demo never touches the network. */
      token?: string;
    };

interface Room {
  windows: GrappaWindow[];
  messages: Message[];
}

function clock(): string {
  return new Date().toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' });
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
      stored: localStorage.getItem(THEME_KEY),
      prefersDark: window.matchMedia('(prefers-color-scheme: dark)').matches,
    }),
  );
  const [server, setServer] = useState(
    () => localStorage.getItem(SERVER_KEY) ?? 'http://192.168.1.40:4000',
  );
  const [stage, setStage] = useState<Stage>({ at: 'door' });
  const [room, setRoom] = useState<Room>({ windows: [], messages: [] });
  /** The socket the composer writes verbs to; null between sessions. */
  const connection = useRef<Connection | null>(null);

  useEffect(() => {
    applyTheme(document.documentElement, theme);
    localStorage.setItem(THEME_KEY, theme);
  }, [theme]);

  const openDemo = () => {
    setRoom({ windows: demoWindows, messages: demoMessages });
    setStage({ at: 'chat', identity: demoIdentity, note: 'demo', live: false });
  };

  useEffect(() => {
    if (window.location.hash === '#demo') openDemo();
  }, []);

  // The member list a channel *starts* with. The socket keeps it honest from
  // there: `mode`, `join`, `part` and `kick` rows are what change it, and a
  // seeded list is only a seed.
  useEffect(() => {
    if (stage.at !== 'chat' || !stage.live || !stage.token) return;
    const base = stage.identity.server;
    const token = stage.token;
    let cancelled = false;
    for (const window of room.windows) {
      void fetchMembers(base, token, window.network, window.name)
        .then((reply) => {
          if (cancelled) return;
          const list = membersFrom(reply.members ?? []);
          setRoom((current) => ({
            ...current,
            windows: current.windows.map((candidate) =>
              candidate.id === window.id ? { ...candidate, members: list } : candidate,
            ),
          }));
        })
        .catch(() => {
          // A member list that cannot be read is not a reason to hide the window.
        });
    }
    return () => {
      cancelled = true;
    };
    // Only the session start matters here; later changes arrive on the socket.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stage]);

  // The socket. One relay, one reducer, and every row it produces is a row the
  // server said — nothing is invented optimistically.
  useEffect(() => {
    if (stage.at !== 'chat' || !stage.live || !stage.token) return;
    const nick = stage.identity.nick;
    const live = openSocket(
      { server: stage.identity.server, token: stage.token, user: nick },
      {
        onLine: (line) => {
          setRoom((current) => {
            const applied = applyLive(line as Parameters<typeof applyLive>[0], current.windows, nick);
            if (!applied.changed) return current;
            return {
              windows: applied.windows,
              messages: applied.row ? [...current.messages, applied.row] : current.messages,
            };
          });
        },
      },
    );
    connection.current = live;
    return () => {
      connection.current = null;
      live.close();
    };
  }, [stage]);

  const say = useCallback((window: GrappaWindow, body: string) => {
    setRoom((current) => ({
      ...current,
      messages: [...current.messages, systemRow(window.id, body)],
    }));
  }, []);

  /**
   * One verb on the socket. The reply arrives as a row on the channel topic, so
   * nothing is written to the thread here — the row is the confirmation.
   */
  const onVerb = useCallback(
    (window: GrappaWindow, event: string, payload: Record<string, unknown>) => {
      if (window.networkId === undefined) {
        say(window, `«${event}» non è partito: nessun id di rete per ${window.network}.`);
        return;
      }
      const line = JSON.stringify({
        type: 'verb',
        event,
        network: window.networkId,
        payload,
      });
      if (!connection.current?.send(line)) {
        say(window, `«${event}» non è partito: il socket è chiuso, riprova tra un istante.`);
      }
    },
    [say],
  );

  const onSend = useCallback(
    (window: GrappaWindow, body: string) => {
      if (stage.at !== 'chat' || !stage.live || !stage.token) return;
      const parsed = parseSlash(body, {
        network: window.networkId ?? null,
        channel: window.name,
        nick: stage.identity.nick,
      });

      if (parsed.kind === 'notice') {
        say(window, parsed.body);
        return;
      }
      if (parsed.kind === 'verb') {
        onVerb(window, parsed.event, parsed.payload);
        return;
      }
      if (parsed.body === '') return;

      void sendMessage(stage.identity.server, stage.token, window.network, window.name, parsed.body).catch(
        (problem: unknown) => {
          const text = problem instanceof Error ? problem.message : String(problem);
          say(window, `non è partito: ${text}`);
        },
      );
    },
    [onVerb, say, stage],
  );

  return stage.at === 'door' ? (
    <Onboarding
      initialServer={server}
      theme={theme}
      onTheme={setTheme}
      onDemo={openDemo}
      onConnected={(identity, conversation, note, token) => {
        localStorage.setItem(SERVER_KEY, identity.server);
        setServer(identity.server);
        setRoom({
          // A live session shows what the server said, including "nothing":
          // falling back to the demo here would put invented channels on a
          // real account.
          windows: conversation?.windows ?? [],
          messages: conversation?.messages ?? [],
        });
        setStage({ at: 'chat', identity, note, live: true, token });
      }}
    />
  ) : (
    <Chat
      identity={stage.identity}
      windows={room.windows}
      messages={room.messages}
      note={stage.note}
      live={stage.live}
      theme={theme}
      onTheme={setTheme}
      onSend={onSend}
      onVerb={onVerb}
      onDisconnect={() => setStage({ at: 'door' })}
    />
  );
}
