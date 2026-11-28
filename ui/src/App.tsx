import { useEffect, useState } from 'react';
import { Chat } from './components/Chat';
import { Onboarding } from './components/Onboarding';
import { demoIdentity, demoMessages, demoWindows } from './demo';
import { THEME_KEY, applyTheme, initialTheme } from './theme';
import type { Theme } from './theme';
import type { GrappaWindow, Identity, Message } from './types';

const SERVER_KEY = 'tazzina.server';

type Stage =
  | { at: 'door' }
  | {
      at: 'chat';
      identity: Identity;
      windows: GrappaWindow[];
      messages: Message[];
      note: string;
      live: boolean;
    };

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

  useEffect(() => {
    applyTheme(document.documentElement, theme);
    localStorage.setItem(THEME_KEY, theme);
  }, [theme]);

  const openDemo = () =>
    setStage({
      at: 'chat',
      identity: demoIdentity,
      windows: demoWindows,
      messages: demoMessages,
      note: 'demo',
      live: false,
    });

  useEffect(() => {
    if (window.location.hash === '#demo') openDemo();
  }, []);

  return stage.at === 'door' ? (
    <Onboarding
      initialServer={server}
      theme={theme}
      onTheme={setTheme}
      onDemo={openDemo}
      onConnected={(identity, conversation, note) => {
        localStorage.setItem(SERVER_KEY, identity.server);
        setServer(identity.server);
        setStage({
          at: 'chat',
          identity,
          // A live session shows what the server said, including "nothing":
          // falling back to the demo here would put invented channels on a
          // real account.
          windows: conversation?.windows ?? [],
          messages: conversation?.messages ?? [],
          note,
          live: true,
        });
      }}
    />
  ) : (
    <Chat
      identity={stage.identity}
      windows={stage.windows}
      messages={stage.messages}
      note={stage.note}
      live={stage.live}
      theme={theme}
      onTheme={setTheme}
      onDisconnect={() => setStage({ at: 'door' })}
    />
  );
}
