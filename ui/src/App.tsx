import { useEffect, useState } from 'react';
import { Chat } from './components/Chat';
import { Onboarding } from './components/Onboarding';
import { demoIdentity, demoMessages, demoWindows } from './demo';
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
  const [server, setServer] = useState(
    () => localStorage.getItem(SERVER_KEY) ?? 'http://192.168.1.40:4000',
  );
  const [stage, setStage] = useState<Stage>({ at: 'door' });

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
    // The design without a credential: open the built app with #demo.
    if (window.location.hash === '#demo') openDemo();
  }, []);

  if (stage.at === 'door') {
    return (
      <Onboarding
        initialServer={server}
        onDemo={openDemo}
        onConnected={(identity, windows, note) => {
          localStorage.setItem(SERVER_KEY, identity.server);
          setServer(identity.server);
          setStage({
            at: 'chat',
            identity,
            windows: windows ?? demoWindows,
            // A live connection has no scrollback yet: the row shape is the
            // server's, and this client does not invent one.
            messages: windows ? [] : demoMessages,
            note,
            live: true,
          });
        }}
      />
    );
  }

  return (
    <Chat
      identity={stage.identity}
      windows={stage.windows}
      messages={stage.messages}
      note={stage.note}
      live={stage.live}
      onDisconnect={() => setStage({ at: 'door' })}
    />
  );
}
