import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Theme } from '../theme';
import type { Message } from '../types';
import { dayKey, dayStamp, formatClock, formatDay } from '../displayPrefs';
import { useT } from '../i18n';
import type { Key } from '../i18n';
import { removalOf, rowOf } from '../banlist';
import { systemLine } from '../systemLine';
import { WhoisCard } from './WhoisCard';
import { Avatar, authorColor } from './Avatar';
import { ArrowDownIcon, CopyIcon, FileIcon, LockIcon, ReplyIcon } from './Icons';
import { RichText } from './RichText';
import { MessageMenu } from './MessageMenu';
import { ExternalLink } from './ExternalLink';
import { attachmentOf, uploadLinksOf } from '../upload';
import { olderRemaining } from '../older';

interface Props {
  messages: Message[];
  unread: number;
  note: string;
  /**
   * What to say under the note when the thread is empty, when the window is not a
   * conversation at all: a network's own window has no scrollback to be missing,
   * and the sentence about the shape of the rows would be a lie there.
   */
  emptyHint?: string;
  theme: Theme;
  /** True while the page before the oldest row is in flight. */
  loadingOlder?: boolean;
  /** False when the scrollback has run out: the button goes away. */
  hasOlder?: boolean;
  /**
   * How many rows the window holds, as the server counted them (`?after=0`).
   *
   * A count is a fact where a short page was a guess, so this is what decides
   * whether the button is drawn at all — and how much it says is left.
   */
  total?: number;
  /** Peer avatars, as data URLs keyed by the route the wire named. */
  avatars?: Record<string, string>;
  onLoadOlder?: () => void;
  onReply: (message: Message) => void;
  /** A `#channel` in the body was right-clicked: where to open the menu. */
  onChannel?: (name: string, at: { x: number; y: number }) => void;
  /** «Togli la formattazione»: the codes are stripped, the styles are not drawn. */
  strip?: boolean;
  /** A card offered a line to run: the composer's own path, one command at a time. */
  onCommand?: (line: string) => void;
}

/**
 * A system line is re-read from the event it came from, not from the string
 * `boot.ts` stored next to it: that snapshot is in the language of the moment
 * the row arrived, and a reader who switches language should not be left with a
 * half-translated thread.
 */
function systemText(message: Message): string {
  if (!message.event) return message.body;
  return systemLine(message.event.kind, message.event.sender, message.event.meta) ?? message.body;
}

/**
 * One mask of a `/banlist`, with the line that takes it off.
 *
 * The row is the same text `systemLine.ts` builds — a mask, who set it, when — plus
 * the one thing a text row cannot offer: the removal. Which line that is depends on
 * the letter (`banlist.ts::removalOf`): `b` has a verb, the others are the mode
 * written out.
 */
function BanRow({
  meta,
  onCommand,
}: {
  meta: Record<string, unknown>;
  onCommand?: (line: string) => void;
}) {
  const tr = useT();
  const row = rowOf(meta);
  if (row === null) return null;
  const channel = typeof meta.channel === 'string' ? meta.channel : '';
  const letter = typeof meta.mode === 'string' ? meta.mode : '';
  const line = removalOf(channel, letter, row.mask);
  return (
    <div className="banlist-row">
      <code className="banlist-mask">{row.mask}</code>
      {/* The `set_ts` is a unix-seconds string on the wire and the row has no
          clock to compare it against: a bare number would be a worse sentence
          than no number, so only the setter is drawn. */}
      <span className="banlist-who">
        {row.setter === null ? null : tr('rows.banlistBy', { setter: row.setter })}
      </span>
      {line !== null && onCommand !== undefined && (
        <button type="button" className="theme-copy" onClick={() => onCommand(line)}>
          {tr('list.banlist.remove')}
        </button>
      )}
    </div>
  );
}

/**
 * The letters a list can be asked for, on the network that answered.
 *
 * Only the first card of a block carries them (`App` puts them there), because a
 * switcher per mask would be a row of buttons between every ban. A list that is
 * empty keeps the switcher — «no bans here, try the exceptions» is exactly when
 * the letter is worth knowing — and a network whose 005 never arrived offers
 * none at all, because the set would be a guess with a verb behind it.
 */
function BanLetters({
  meta,
  onCommand,
}: {
  meta: Record<string, unknown>;
  onCommand?: (line: string) => void;
}) {
  const tr = useT();
  const channel = typeof meta.channel === 'string' ? meta.channel : '';
  const current = typeof meta.mode === 'string' ? meta.mode : '';
  const letters = Array.isArray(meta.letters)
    ? meta.letters.filter((letter): letter is string => typeof letter === 'string')
    : [];
  if (channel === '' || letters.length < 2) return null;
  return (
    <div className="banlist-letters">
      <span className="banlist-letters-label">{tr('list.banlist.letters')}</span>
      {letters.map((letter) => (
        <button
          key={letter}
          type="button"
          className={letter === current ? 'banlist-letter is-on' : 'banlist-letter'}
          aria-pressed={letter === current}
          disabled={onCommand === undefined || letter === current}
          // Through the composer's own path, like the removal: `/banlist e` is a
          // line a human types, and the answer lands where the question did.
          onClick={() => onCommand?.(`/banlist ${letter}`)}
        >
          {letter}
        </button>
      ))}
    </div>
  );
}

function clockKey(message: Message) {
  return message.kind === 'system' ? `sys-${message.id}` : `${message.author}-${message.id}`;
}

/**
 * What a day separator says: «Oggi» and «Ieri» while those words are still true, and the
 * reader's own date format after that.
 *
 * The arithmetic is `dayStamp`'s (three cases, no subtraction of hours) and the words are
 * the catalogue's, so a date that is spelled out keeps honouring `date_format` — the one
 * preference this client already applies per row.
 */
function dayLabel(at: number | undefined, tr: (key: Key) => string): string {
  const stamp = dayStamp(at);
  if (stamp === 'today') return tr('list.day.today');
  if (stamp === 'yesterday') return tr('list.day.yesterday');
  return formatDay(at);
}

export function MessageList({
  messages,
  unread,
  note,
  emptyHint,
  theme,
  loadingOlder = false,
  hasOlder = true,
  total,
  avatars = {},
  onLoadOlder,
  onReply,
  strip = false,
  onChannel,
  onCommand,
}: Props) {
  const tr = useT();
  // What is left behind the oldest row, from the server's count rather than
  // from a short page: `null` until the count has been read, `0` when there is
  // nothing and the button goes away.
  const older = olderRemaining(total, messages.length);
  const scroller = useRef<HTMLDivElement | null>(null);
  const [atBottom, setAtBottom] = useState(true);
  /**
   * The row whose menu is open, and where the pointer was.
   *
   * One menu for the whole thread, not one per row: a portal per row would be
   * four hundred closed portals in a long channel, and only one can be open.
   */
  const [menu, setMenu] = useState<{ message: Message; at: { x: number; y: number }; row: HTMLElement | null } | null>(null);
  /** The same fact as `atBottom`, readable from an effect without re-running it. */
  const following = useRef(true);
  /**
   * Which window the thread on screen belongs to.
   *
   * The follow flag is per channel: entering one must land on its newest line
   * even if the reader was up in another one's scrollback a moment ago, and the
   * pane keeps one `MessageList` across a switch.
   */
  const windowId = messages[0]?.windowId ?? '';
  const shownWindow = useRef(windowId);

  const jump = () => {
    const node = scroller.current;
    if (!node) return;
    following.current = true;
    setAtBottom(true);
    node.scrollTo({ top: node.scrollHeight, behavior: 'smooth' });
  };

  useEffect(() => {
    const node = scroller.current;
    if (!node) return;
    if (shownWindow.current !== windowId) {
      shownWindow.current = windowId;
      following.current = true;
    }
    // A reader who scrolled up is reading, not waiting: the new line must not
    // drag them back to the bottom. `jump-latest` is the way back.
    if (!following.current) return;
    const toBottom = () => {
      if (following.current) node.scrollTop = node.scrollHeight;
    };
    toBottom();
    const frame = requestAnimationFrame(toBottom);
    const timer = window.setTimeout(toBottom, 80);
    void document.fonts?.ready.then(toBottom);
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(timer);
    };
  }, [messages.length, windowId]);

  // A theme switch changes bubble metrics, and the browser's scroll anchoring then
  // leaves the thread a few dozen pixels short of where it was — close enough to
  // read as "the last message is under the composer". A reader who was at the
  // bottom asked for the newest line, so put them back on it; a reader who was up
  // in the scrollback keeps the rows they were reading. No smooth scroll here:
  // nobody asked for an animation, the skin just changed.
  useLayoutEffect(() => {
    const node = scroller.current;
    if (!node || !atBottom) return;
    // The attribute is written by `App`'s own effect, i.e. after this commit, so the
    // new metrics only exist one frame later: anchor then, not now.
    const frame = requestAnimationFrame(() => {
      node.scrollTop = node.scrollHeight;
    });
    return () => cancelAnimationFrame(frame);
    // `atBottom` is deliberately not a dependency: the question is whether the
    // reader was at the bottom *before* the new palette changed the layout.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [theme]);

  const dividerAt = unread > 0 ? Math.max(messages.length - unread, 0) : -1;
  const unreadLabel =
    unread === 1 ? tr('list.unread.one', { n: unread }) : tr('list.unread.other', { n: unread });

  return (
    <div className="messages-wrap">
      <div
        className="messages"
        ref={scroller}
        role="log"
        aria-live="polite"
        onScroll={(event) => {
          const node = event.currentTarget;
          const near = node.scrollHeight - node.scrollTop - node.clientHeight < 80;
          following.current = near;
          setAtBottom(near);
        }}
      >
        <div className={messages.length === 0 ? 'thread is-empty' : 'thread'}>
          {onLoadOlder && hasOlder && (
            <div className="load-older">
              <button type="button" onClick={onLoadOlder} disabled={loadingOlder}>
                {loadingOlder
                  ? tr('list.loadingOlder')
                  : older === null || older === 0
                    ? tr('list.loadOlder')
                    : tr('list.loadOlderCount', { count: String(older) })}
              </button>
            </div>
          )}
          {messages.length === 0 && (
            <div className="thread-empty">
              <strong>{note}</strong>
              <p>{emptyHint ?? tr('list.emptyThread')}</p>
            </div>
          )}

          {messages.map((message, index) => {
            const previous = messages[index - 1];
            // The day label the reader asked for (`date_format`), and not «Oggi» above a
            // transcript whose oldest row can be a week old: a bouncer's scrollback is
            // days of history, and one separator for all of it was a false statement about
            // every row but the newest.
            const day = dayKey(message.at);
            const newDay = index === 0 || day === '' || day !== dayKey(previous?.at);
            const grouped =
              previous &&
              previous.kind !== 'system' &&
              message.kind !== 'system' &&
              previous.author === message.author &&
              previous.own === message.own &&
              !message.replyTo;

            return (
              <div key={clockKey(message)}>
                {newDay && day !== '' && (
                  <div className="day-separator">{dayLabel(message.at, tr)}</div>
                )}
                {index === dividerAt && (
                  <div className="unread-divider">
                    <span>{unreadLabel}</span>
                  </div>
                )}
                {message.event?.kind === 'banlist' ? (
                  <>
                    {message.event.meta?.first === true && (
                      <BanLetters meta={message.event.meta} onCommand={onCommand} />
                    )}
                    {rowOf(message.event.meta) !== null ? (
                      <BanRow meta={message.event.meta ?? {}} onCommand={onCommand} />
                    ) : (
                      <div className="system-line">
                        <span>{systemText(message)}</span>
                      </div>
                    )}
                  </>
                ) : message.event?.kind === 'whois' ? (
                  <WhoisCard
                    target={message.event.sender}
                    bundle={message.event.meta ?? {}}
                    avatar={avatars[String(message.event.meta?.avatar_url ?? '')]}
                  />
                ) : message.kind === 'system' ? (
                  <div className="system-line">
                    <span>{systemText(message)}</span>
                  </div>
                ) : message.wire === 'action' ? (
                  // A CTCP ACTION (`/me salta`) is not speech: the reader is being told
                  // what somebody *did*, and «pippo — ti bacio» is a different claim from
                  // «* pippo ti bacio». The wire says which it is (`state::row_to_message`
                  // keeps the kind in `wire`) and the shape follows it.
                  <div className="action-line">
                    <span className="action-star" aria-hidden="true">
                      *
                    </span>
                    <span className="action-author" style={{ color: authorColor(message.author) }}>
                      {message.author}
                    </span>
                    <span className="action-text">
                      <RichText
                        text={message.plain ?? message.body}
                        runs={message.runs}
                        onChannel={onChannel}
                        strip={strip}
                      />
                    </span>
                    <time className="action-time">{formatClock(message.at, message.time)}</time>
                  </div>
                ) : message.wire === 'notice' ? (
                  // A notice is the server talking, or a client answering it — the
                  // bubble is a claim about who is in the conversation, and a
                  // bubble-shaped `-irc.example-` claims it wrong.
                  <div className="notice-line">
                    <span className="notice-author">-{message.author}-</span>
                    <span className="notice-text">
                      <RichText
                        text={message.plain ?? message.body}
                        runs={message.runs}
                        onChannel={onChannel}
                        strip={strip}
                      />
                    </span>
                    <time className="notice-time">{formatClock(message.at, message.time)}</time>
                  </div>
                ) : (
                  <Row
                    message={message}
                    grouped={Boolean(grouped)}
                    onReply={onReply}
                    onChannel={onChannel}
                    onMenu={setMenu}
                    strip={strip}
                  />
                )}
              </div>
            );
          })}
        </div>
      </div>

      {menu && (
        <MessageMenu
          message={menu.message}
          at={menu.at}
          row={menu.row}
          onClose={() => setMenu(null)}
        />
      )}

      {!atBottom && (
        <button className="jump-latest" onClick={jump} aria-label={tr('list.jumpLatest')}>
          <ArrowDownIcon size={18} />
        </button>
      )}
    </div>
  );
}

/**
 * One row of the thread.
 *
 * Memoized on purpose: a channel that keeps talking re-renders the list for
 * every arrival, and the 400 rows above the new one have not changed. The props
 * are therefore all stable identities — `onReply` takes the message instead of
 * being a fresh closure per row, which is what `memo` compares.
 */
const Row = memo(function Row({
  message,
  grouped,
  onReply,
  onChannel,
  onMenu,
  strip,
}: {
  message: Message;
  grouped: boolean;
  onReply: (message: Message) => void;
  onChannel?: (name: string, at: { x: number; y: number }) => void;
  /** «Togli la formattazione», handed down to the body's renderer. */
  strip?: boolean;
  /** Right-clicking a row asks the thread for its menu, with the row's own node. */
  onMenu: (pick: { message: Message; at: { x: number; y: number }; row: HTMLElement | null }) => void;
}) {
  const tr = useT();
  // This build's wire rows carry no `attachment`: an upload is a link in the
  // body, recognised by its `/uploads/<slug>` path, and the card is drawn from
  // that. A wire attachment, when a server sends one, still wins.
  const link = message.attachment ? undefined : uploadLinksOf(message.body ?? '')[0];
  const attachment = message.attachment ?? (link ? attachmentOf(message.body ?? '', link) : undefined);
  return (
    <div
      className={`row-line ${message.own ? 'is-own' : ''} ${grouped ? 'is-grouped' : ''} ${
        message.mention ? 'is-mention' : ''
      }`}
      onContextMenu={(event) => {
        // The window's own menu is refused globally (`main.tsx`), so this does
        // not fight it: the row says what it wants and the thread draws it.
        event.preventDefault();
        onMenu({
          message,
          at: { x: event.clientX, y: event.clientY },
          row: event.currentTarget,
        });
      }}
    >
      {!message.own && (
        <span className="row-gutter">{!grouped && <Avatar name={message.author} size={34} />}</span>
      )}

      <div
        className={`bubble ${message.own ? 'is-own' : ''} ${
          message.mention ? 'is-mention' : ''
        } ${attachment && !message.body ? 'is-media' : ''}`}
      >
        <span className="bubble-author" style={{ color: authorColor(message.author) }}>
          {message.author}
        </span>

        {message.replyTo && (
          <div className="bubble-quote">
            <span className="quote-author">{message.replyTo.author}</span>
            <span className="quote-text">{message.replyTo.body}</span>
          </div>
        )}

        {attachment && <AttachmentView attachment={attachment} url={link?.url} />}

        {/* The clock is a sibling of the text, not a float over it: a float takes
            its width out of the *first* line, and a hyphen is a place a browser is
            allowed to break — «ciao the-linux-nerd» came out as two rows for that
            reason alone. As a column of its own it can push the bubble wider, not
            squeeze the sentence. */}
        <div className="bubble-line">
          {message.body && message.body !== attachment?.name && (
            <p className="bubble-text">
              <RichText
                text={message.plain ?? message.body}
                runs={message.runs}
                onChannel={onChannel}
                strip={strip}
              />
            </p>
          )}

          <span className="bubble-meta">
            {message.e2e && <LockIcon size={12} className="meta-lock" />}
            <time>{formatClock(message.at, message.time)}</time>
          </span>
        </div>

        <span className="bubble-actions">
          <button
            type="button"
            onClick={() => onReply(message)}
            aria-label={tr('list.reply')}
            title={tr('list.reply')}
          >
            <ReplyIcon size={15} />
          </button>
          <button
            type="button"
            onClick={() => void navigator.clipboard?.writeText(message.body)}
            aria-label={tr('list.copyText')}
            title={tr('list.copy')}
          >
            <CopyIcon size={15} />
          </button>
        </span>
      </div>
    </div>
  );
});

function AttachmentView({
  attachment,
  url,
}: {
  attachment: NonNullable<Message['attachment']>;
  /** Where the card opens when clicked: uploads open outside the scrollback. */
  url?: string;
}) {
  // Media opens by click and never embeds in the thread: the card is a link,
  // the preview is a placeholder, exactly like RichText's external links.
  const body =
    attachment.kind === 'image' ? (
      <figure className="attachment-image" style={{ aspectRatio: attachment.ratio ?? 16 / 10 }}>
        <span className="attachment-thumb" aria-hidden="true" />
        <figcaption>
          <strong>{attachment.name}</strong>
          <span>{attachment.meta}</span>
        </figcaption>
      </figure>
    ) : (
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
  if (!url) return body;
  return (
    <ExternalLink href={url} className="attachment-link">
      {body}
    </ExternalLink>
  );
}
