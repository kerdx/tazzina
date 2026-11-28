import { useCallback, useEffect, useState } from 'react';
import { Chat } from './components/Chat';
import { Onboarding } from './components/Onboarding';
import { members as fetchMembers, sendMessage } from './api';
import { demoIdentity, demoMessages, demoWindows } from './demo';
import { applyLive, membersFrom, openLive, socketUrl } from './live';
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
    const close = openLive(socketUrl(stage.identity.server, stage.token, nick), {
      onLine: (line) => {
        setRoom((current) => {
          const applied = applyLive(line, current.windows, nick);
          if (!applied.changed) return current;
          return {
            windows: applied.windows,
            messages: applied.row ? [...current.messages, applied.row] : current.messages,
          };
        });
      },
    });
    return close;
  }, [stage]);

  const onSend = useCallback(
    (network: string, channel: string, body: string) => {
      if (stage.at !== 'chat' || !stage.live || !stage.token) return;
      const windowId = `${network}/${channel}`;
      void sendMessage(stage.identity.server, stage.token, network, channel, body).catch(
        (problem: unknown) => {
          const text = problem instanceof Error ? problem.message : String(problem);
          setRoom((current) => ({
            ...current,
            messages: [...current.messages, systemRow(windowId, `non è partito: ${text}`)],
          }));
        },
      );
    },
    [stage],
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
      onDisconnect={() => setStage({ at: 'door' })}
    />
  );
}
