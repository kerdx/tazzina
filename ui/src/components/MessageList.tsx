import { useEffect, useRef, useState } from 'react';
import type { Message } from '../types';
import { Avatar, authorColor } from './Avatar';
import { ArrowDownIcon, CopyIcon, FileIcon, LockIcon, ReplyIcon } from './Icons';
import { RichText } from './RichText';

interface Props {
  messages: Message[];
  unread: number;
  note: string;
  onReply: (message: Message) => void;
}

function clockKey(message: Message) {
  return message.kind === 'system' ? `sys-${message.id}` : `${message.author}-${message.id}`;
}

export function MessageList({ messages, unread, note, onReply }: Props) {
  const scroller = useRef<HTMLDivElement | null>(null);
  const [atBottom, setAtBottom] = useState(true);

  const jump = () => {
    const node = scroller.current;
    if (node) node.scrollTo({ top: node.scrollHeight, behavior: 'smooth' });
  };

  useEffect(() => {
    const node = scroller.current;
    if (!node) return;
    const toBottom = () => {
      node.scrollTop = node.scrollHeight;
    };
    toBottom();
    const frame = requestAnimationFrame(toBottom);
    const timer = window.setTimeout(toBottom, 80);
    void document.fonts?.ready.then(toBottom);
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(timer);
    };
  }, [messages.length]);

  const dividerAt = unread > 0 ? Math.max(messages.length - unread, 0) : -1;

  return (
    <div className="messages-wrap">
      <div
        className="messages"
        ref={scroller}
        role="log"
        aria-live="polite"
        onScroll={(event) => {
          const node = event.currentTarget;
          setAtBottom(node.scrollHeight - node.scrollTop - node.clientHeight < 80);
        }}
      >
        <div className="thread">
          {messages.length > 0 && <div className="day-separator">Oggi</div>}
          {messages.length === 0 && (
            <div className="thread-empty">
              <strong>{note}</strong>
              <p>
                Lo scrollback di questa finestra non è ancora mappato: la forma delle righe è del
                server, e questo client non la inventa.
              </p>
            </div>
          )}

          {messages.map((message, index) => {
            const previous = messages[index - 1];
            const grouped =
              previous &&
              previous.kind !== 'system' &&
              message.kind !== 'system' &&
              previous.author === message.author &&
              previous.own === message.own &&
              !message.replyTo;

            return (
              <div key={clockKey(message)}>
                {index === dividerAt && (
                  <div className="unread-divider">
                    <span>{unread} messaggi non letti</span>
                  </div>
                )}
                {message.kind === 'system' ? (
                  <div className="system-line">
                    <span>{message.body}</span>
                  </div>
                ) : (
                  <Row
                    message={message}
                    grouped={Boolean(grouped)}
                    onReply={() => onReply(message)}
                  />
                )}
              </div>
            );
          })}
        </div>
      </div>

      {!atBottom && (
        <button className="jump-latest" onClick={jump} aria-label="Vai ai messaggi più recenti">
          <ArrowDownIcon size={18} />
        </button>
      )}
    </div>
  );
}

function Row({
  message,
  grouped,
  onReply,
}: {
  message: Message;
  grouped: boolean;
  onReply: () => void;
}) {
  return (
    <div
      className={`row-line ${message.own ? 'is-own' : ''} ${grouped ? 'is-grouped' : ''} ${
        message.mention ? 'is-mention' : ''
      }`}
    >
      {!message.own && (
        <span className="row-gutter">{!grouped && <Avatar name={message.author} size={34} />}</span>
      )}

      <div
        className={`bubble ${message.own ? 'is-own' : ''} ${
          message.mention ? 'is-mention' : ''
        } ${message.attachment && !message.body ? 'is-media' : ''}`}
      >
        {!message.own && !grouped && (
          <span className="bubble-author" style={{ color: authorColor(message.author) }}>
            {message.author}
          </span>
        )}

        {message.replyTo && (
          <div className="bubble-quote">
            <span className="quote-author">{message.replyTo.author}</span>
            <span className="quote-text">{message.replyTo.body}</span>
          </div>
        )}

        {message.attachment && <AttachmentView attachment={message.attachment} />}

        {message.body && message.body !== message.attachment?.name && (
          <p className="bubble-text">
            <RichText text={message.body} />
          </p>
        )}

        <span className="bubble-meta">
          {message.e2e && <LockIcon size={12} className="meta-lock" />}
          <time>{message.time}</time>
        </span>

        <span className="bubble-actions">
          <button type="button" onClick={onReply} aria-label="Rispondi" title="Rispondi">
            <ReplyIcon size={15} />
          </button>
          <button
            type="button"
            onClick={() => void navigator.clipboard?.writeText(message.body)}
            aria-label="Copia il testo"
            title="Copia"
          >
            <CopyIcon size={15} />
          </button>
        </span>
      </div>
    </div>
  );
}

function AttachmentView({ attachment }: { attachment: NonNullable<Message['attachment']> }) {
  if (attachment.kind === 'image') {
    return (
      <figure className="attachment-image" style={{ aspectRatio: attachment.ratio ?? 16 / 10 }}>
        <span className="attachment-thumb" aria-hidden="true" />
        <figcaption>
          <strong>{attachment.name}</strong>
          <span>{attachment.meta}</span>
        </figcaption>
      </figure>
    );
  }
  return (
    <div className="attachment-file">
      <span className="attachment-icon">
        <FileIcon size={20} />
      </span>
      <span className="attachment-info">
        <strong>{attachment.name}</strong>
        <span>{attachment.meta}</span>
      </span>
    </div>
  );
}
