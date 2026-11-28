import { useEffect, useRef, useState } from 'react';
import type { Theme } from '../theme';
import type { GrappaWindow, Message } from '../types';
import { Avatar } from './Avatar';
import {
  BackIcon,
  BellOffIcon,
  CloseIcon,
  InfoIcon,
  LockIcon,
  MenuIcon,
  PaperclipIcon,
  SearchIcon,
  SendIcon,
  SmileIcon,
} from './Icons';
import { MessageList } from './MessageList';

interface Props {
  window: GrappaWindow;
  messages: Message[];
  live: boolean;
  note: string;
  theme: Theme;
  onSend: (body: string) => void;
  /** The older page is in flight for this window. */
  loadingOlder?: boolean;
  /** False once the server answered with a short page. */
  hasOlder?: boolean;
  onLoadOlder?: () => void;
  infoOpen: boolean;
  onToggleInfo: () => void;
}

export function ChatPane({
  window,
  messages,
  live,
  note,
  theme,
  onSend,
  loadingOlder = false,
  hasOlder = true,
  onLoadOlder,
  infoOpen,
  onToggleInfo,
}: Props) {
  const [draft, setDraft] = useState('');
  const [reply, setReply] = useState<Message | null>(null);
  const field = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    const node = field.current;
    if (!node) return;
    node.style.height = 'auto';
    node.style.height = `${Math.min(node.scrollHeight, 160)}px`;
  }, [draft]);

  const send = () => {
    if (!live || draft.trim() === '') return;
    onSend(draft.trim());
    setDraft('');
    setReply(null);
  };

  const isChannel = window.kind === 'channel';
  const subtitle = isChannel
    ? `${window.members.length} membri${window.topic ? ` · ${window.topic}` : ''}`
    : `${window.network}${window.e2e ? ' · cifrata end-to-end' : ''}${
        window.presence === 'online' ? ' · online' : ''
      }`;

  return (
    <section className="chat-pane">
      <header className="chat-head">
        <button className="icon-button back" aria-label="Torna alle conversazioni">
          <BackIcon size={20} />
        </button>
        <Avatar name={window.name} size={40} presence={window.presence ?? null} />
        <div className="chat-head-title">
          <h2>
            <span className="truncate">{window.name}</span>
            {window.e2e && <LockIcon size={14} className="title-icon" />}
            {window.muted && <BellOffIcon size={14} className="title-icon" />}
          </h2>
          <p>{subtitle}</p>
        </div>
        <button className="icon-button" aria-label="Cerca nella conversazione" title="Cerca">
          <SearchIcon size={20} />
        </button>
        <button
          className={`icon-button ${infoOpen ? 'is-on' : ''}`}
          aria-label="Pannello informazioni"
          aria-pressed={infoOpen}
          title="Informazioni"
          onClick={onToggleInfo}
        >
          <InfoIcon size={20} />
        </button>
        <button className="icon-button" aria-label="Altre azioni" title="Altre azioni">
          <MenuIcon size={20} />
        </button>
      </header>

      <MessageList
        messages={messages}
        unread={window.unread}
        note={note}
        theme={theme}
        loadingOlder={loadingOlder}
        hasOlder={hasOlder}
        onLoadOlder={onLoadOlder}
        onReply={setReply}
      />

      <footer className="composer-area">
        {reply && (
          <div className="reply-preview">
            <span className="reply-bar" aria-hidden="true" />
            <div className="reply-body">
              <strong>{reply.author}</strong>
              <span>{reply.body || reply.attachment?.name}</span>
            </div>
            <button
              className="icon-button"
              onClick={() => setReply(null)}
              aria-label="Annulla la risposta"
            >
              <CloseIcon size={16} />
            </button>
          </div>
        )}

        <div className={`composer ${live ? '' : 'is-demo'}`}>
          <button className="icon-button" aria-label="Allega un file" title="Allega">
            <PaperclipIcon size={20} />
          </button>

          <textarea
            ref={field}
            rows={1}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                send();
              }
            }}
            placeholder={
              live ? `Scrivi in ${window.name}` : 'Demo — l’invio si accende con la connessione'
            }
            aria-label={`Scrivi in ${window.name}`}
          />

          <button className="icon-button" aria-label="Emoji" title="Emoji">
            <SmileIcon size={20} />
          </button>
          <button
            className="send-button"
            onClick={send}
            disabled={!live || draft.trim() === ''}
            aria-label="Invia"
            title={live ? 'Invia' : 'Serve una connessione'}
          >
            <SendIcon size={19} />
          </button>
        </div>

        <div className="composer-hint">
          <span>
            <kbd>Invio</kbd> invia · <kbd>Shift</kbd>+<kbd>Invio</kbd> va a capo
            {live && (
              <>
                {' · '}
                <kbd>/</kbd> comandi
              </>
            )}
          </span>
          <span className="composer-count">{draft.length > 0 ? draft.length : ''}</span>
        </div>
      </footer>
    </section>
  );
}
