import { useCallback, useEffect, useRef, useState } from 'react';
import type { Theme } from '../theme';
import type { GrappaWindow, Message } from '../types';
import { tc, useT } from '../i18n';
import { createdDay } from '../channelCreated';
import { stripOf, valuedLetters } from '../modeStrip';
import { Avatar } from './Avatar';
import {
  BackIcon,
  BellOffIcon,
  CloseIcon,
  LockIcon,
  MenuIcon,
  PaperclipIcon,
  SearchIcon,
  SendIcon,
  SmileIcon,
  UsersIcon,
} from './Icons';
import { MessageList } from './MessageList';
import { RichText } from './RichText';
import { complete, type World } from '../complete';
import {
  afterSend,
  draftOf,
  historyOf,
  keepDraft,
  recall,
  rememberAndPersist,
  withCommand,
} from '../drafts';
import { NamesDialog } from './NamesDialog';
import { DccBanner } from './DccBanner';
import { FLOORS, speaks } from '../protocol';
import { modalOpen } from '../keys';
import { compose } from '../api';
import type { DccOffer } from '../api';
import type { ModeWant } from '../mode';
import { ModeDialog } from './ModeDialog';
import { UmodeDialog } from './UmodeDialog';
import { EMOJI, insertAt } from '../emoji';
import { searchThread } from '../search';

/** `set_at` is an ISO instant: a reader wants the time on the clock. */
function clockOfIso(at: string | undefined): string {
  if (at === undefined || at === '') return '';
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return at;
  return date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}

interface Props {
  /**
   * The NickServ verdict for this account on the window's network, as
   * `session_identity_changed` reported it. `null` before the frame lands — which
   * is not «not identified», it is «the server has not said».
   */
  identity?: { account: string | null; identified: boolean } | null;
  /**
   * Encrypted messages on their way to this network (`e2e_incoming`, §4l): the
   * announcement carries no text and no payload — it says a `msgid` will arrive —
   * so the only honest thing to draw is that something is coming.
   */
  arriving?: number;
  window: GrappaWindow;
  messages: Message[];
  note: string;
  theme: Theme;
  /** «Togli la formattazione»: the codes are stripped, the styles are not drawn. */
  strip: boolean;
  /**
   * One line out of the composer, answered with whether it left.
   *
   * `false` is the one answer that matters to this side: the line did **not** go out —
   * a door that did not reply, an expired token — and the composer keeps the text so the
   * reader's only copy is not thrown away. `true`, or nothing at all (a plain `void`
   * callback), is the ordinary answer and the box is cleared. The sentence for a refusal
   * belongs to the caller, which is the only side that knows the window and the language.
   */
  onSend: (body: string) => Promise<boolean | void> | boolean | void;
  /** Upload a picked or pasted file, then post its link in this window. */
  onUploadFile: (file: File) => void;
  /** The older page is in flight for this window. */
  loadingOlder?: boolean;
  /** False once the server answered with a short page. */
  hasOlder?: boolean;
  /** How many rows the window holds, as the server counted them (`?after=0`). */
  total?: number;
  /** Peer avatars, as data URLs keyed by the route the wire named. */
  avatars?: Record<string, string>;
  /** The server's protocol version, for the gates (`protocol.ts`). */
  protocol?: number | null;
  onLoadOlder?: () => void;
  infoOpen: boolean;
  onToggleInfo: () => void;
  /** A local row in this window, for something the protocol cannot do. */
  onNotice: (body: string) => void;
  /** Ask the server for the roster (`/names`): one question, one answer. */
  onAskNames?: () => void;
  /** Ask the app to read the member list again. */
  onRefreshMembers: () => void;
  /** A channel name in a message was right-clicked. */
  onChannel?: (name: string, at: { x: number; y: number }) => void;
  /**
   * What Tab can finish: the people here, the channels the session knows, and
   * the slash commands — which the app reads from Rust
   * (`tazzina_doors::slash::commands()`), because the relay's vocabulary is not
   * this file's to keep.
   */
  completeWith: World;
  /**
   * Address and bearer, for the strip that answers a DCC offer: the cold read
   * (`GET …/dcc_offers`) and the two answers need them, and the pane is the first
   * place that knows *which* window is on screen.
   */
  session?: { server: string; token: string };
  /** The offers held for this window, filed by the app from the socket. */
  offers?: DccOffer[];
}

export function ChatPane({
  window,
  messages,
  note,
  theme,
  strip,
  onSend,
  onUploadFile,
  loadingOlder = false,
  hasOlder = true,
  total,
  avatars = {},
  protocol = null,
  onLoadOlder,
  infoOpen,
  onToggleInfo,
  onRefreshMembers,
  onChannel,
  completeWith,
  session,
  identity = null,
  arriving = 0,
  offers = [],
  onAskNames,
}: Props) {
  const tr = useT();
  /**
   * The composer's text, restored from the window's own box.
   *
   * `Chat` keys this pane by window id, so a switch unmounts the composer: the text is
   * read from `drafts.ts::draftOf` on the way in and written back on every keystroke, or
   * half a sentence typed in `#a` is gone when the reader comes back to it.
   */
  const [draft, setDraft] = useState(() => draftOf(window.id));
  /** Which recalled line is in the composer; `-1` is the reader's own draft. */
  const [recalled, setRecalled] = useState(-1);
  /**
   * The draft as the reply path reads it.
   *
   * `quoteReply` is handed to `MessageList`, whose rows are memoized on the identity of
   * their props: a callback that changed with every keystroke would re-render four
   * hundred rows for one letter. So the reply reads the composer out of a ref, and the
   * door is asked with what the reader has *now* — not with the draft of the render
   * that drew the menu.
   */
  const draftRef = useRef(draft);
  /**
   * What was being written when the history walk began.
   *
   * `recall` gives the live draft back when it steps down past the newest line, and
   * the composer used to hand it **itself** — so the value it gave back was the line
   * it had just recalled, and the half-written message was gone for good.
   */
  const liveDraft = useRef(draft);
  /** The line already on its way, so a second Enter is not a second send. */
  const sending = useRef<string | null>(null);
  useEffect(() => {
    draftRef.current = draft;
    // Every keystroke lands in the window's own box, so the next mount of this pane (a
    // switch away and back) finds the line where the reader left it.
    keepDraft(window.id, draft);
  }, [draft, window.id]);
  /**
   * «Rispondi» fills the composer, it does not open a bar.
   *
   * The protocol has no reply field: a reply is the text `<nick> what they said
   * << ` followed by the answer, and both halves are the session's —
   * `compose('quote')` reads the row, `compose('appendQuote')` sheds the marker of an
   * unanswered quote instead of repeating it. Filling the box means the reader reads
   * the whole line before sending — which is the point.
   */
  const quoteReply = useCallback(async (message: Message) => {
    try {
      const quote = await compose<string | null>('quote', message);
      // A system line or an empty body is nothing to quote, and the door says so with
      // `null`: the composer keeps the draft the reader was writing.
      if (quote === null) return;
      const next = await compose<string>('appendQuote', { draft: draftRef.current, quote });
      setDraft(next);
      setRecalled(-1);
      // The caret goes to the end: the next keystroke is the answer.
      requestAnimationFrame(() => {
        const node = field.current;
        if (!node) return;
        const end = node.value.length;
        node.focus();
        node.setSelectionRange(end, end);
      });
    } catch {
      // A door that could not answer leaves the draft exactly as it was.
    }
  }, []);

  /** What this window already sent, surviving the pane's remount per switch. */
  const [history, setHistory] = useState<string[]>(() => historyOf(window.id));
  const [search, setSearch] = useState<string | null>(null);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  /** The roster asked as a question: the NAMES dialog, which is the client's own list. */
  const [namesOpen, setNamesOpen] = useState(false);
  /** The channel's mode dialog: letters from the network, state from the server. */
  const [modeOpen, setModeOpen] = useState(false);
  /** Our own modes: the network's letters, on the `$server` window. */
  const [umodeOpen, setUmodeOpen] = useState(false);
  const field = useRef<HTMLTextAreaElement | null>(null);
  const searchField = useRef<HTMLInputElement | null>(null);
  /** The picker behind the paperclip: opened by the button, filled by the OS. */
  const fileInput = useRef<HTMLInputElement | null>(null);
  /** Where the caret was when the picker opened: an insertion goes there. */
  const caret = useRef<number | null>(null);

  // The composer takes the keyboard, and keeps it.
  //
  // The pane is remounted per window (`Chat` keys it by id), so this runs once
  // per switch: a client is for writing, and reaching for the mouse between two
  // channels is the tax this removes. The search bar, if it is open, keeps the
  // keyboard — it is the thing the reader just asked for — and when it closes the
  // composer takes it back: the field it was in unmounts, and focus falls to
  // `<body>`, where a typed line goes nowhere at all.
  useEffect(() => {
    if (search !== null) {
      searchField.current?.focus();
      return;
    }
    field.current?.focus();
  }, [search !== null]);

  // The panel's own keys. They are global because the panels have no focus of
  // their own: the reader may have clicked a face and let the pointer go.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // Not under a dialog: the search bar lives in this pane, and opening it
      // from a modal took the keyboard out of the modal's own trap.
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'f' && !modalOpen()) {
        event.preventDefault();
        setSearch((value) => value ?? '');
        return;
      }
      if (event.key !== 'Escape') return;
      if (emojiOpen || moreOpen) {
        setEmojiOpen(false);
        setMoreOpen(false);
        // The panel was opened by a click on a header button, so the keyboard is on that
        // button; closing it with Esc left the next typed line going nowhere. The
        // composer takes it back, the way the search bar already does (§5.77).
        field.current?.focus();
        return;
      }
      if (search !== null) setSearch(null);
    };
    // `window` here is the window being read, so the listener goes on `document`.
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [emojiOpen, moreOpen, search]);

  useEffect(() => {
    const node = field.current;
    if (!node) return;
    node.style.height = 'auto';
    node.style.height = `${Math.min(node.scrollHeight, 160)}px`;
  }, [draft]);

  /**
   * Hand the line to the caller, and clear the box only once it has left.
   *
   * The field used to be emptied before the answer, so a door that never replied (an
   * expired token, a dev proxy that is down) took the reader's only copy with it and
   * drew nothing in the thread. `afterSend` is the rule: a refusal keeps the text, a
   * delivered line clears it, and a reader who typed on while the request was in flight
   * keeps what they typed — only the line that actually left is removed.
   */
  const send = async () => {
    const line = draft.trim();
    if (line === '') return;
    // The box no longer empties on the keystroke, so a reader who presses Enter again
    // because nothing has happened yet would send the same line twice: while this exact
    // line is on its way, a second Enter is the same request, not another one.
    if (sending.current === line) return;
    sending.current = line;
    try {
      const answered = await Promise.resolve(onSend(line));
      // `undefined` is the old void contract: nothing said the line failed, so it left.
      const delivered = answered !== false;
      // Remembered before the field is cleared: the line that just left is exactly the
      // one the reader wants back when they press up. A line that never left is not in
      // the history — it is still in the box.
      if (delivered) {
        setHistory(rememberAndPersist(window.id, line));
        setRecalled(-1);
      }
      setDraft(afterSend(line, draftRef.current, delivered));
    } finally {
      sending.current = null;
    }
  };

  /**
   * `/mode`: the switches the reader moved, the table the network has and the snapshot
   * the server last sent, resolved by `compose::mode_change`. `null` is «nothing moved»
   * — a `MODE` with no modes would be a query, not a change — and nothing goes out.
   */
  const applyMode = async (wanted: Record<string, ModeWant>) => {
    const change = await compose<{ modes: string; params: string[] } | null>('modeChange', {
      isupport: window.isupport,
      before: window.channelModes,
      wanted,
    }).catch(() => null);
    if (change === null) return;
    onSend(`/mode ${[change.modes, ...change.params].join(' ')}`);
  };

  /**
   * `/umode`: one mode set, `+i-t`, never two verbs. The switches already stand where
   * the reader left them, so the difference is `compose::umode_change`'s answer, and
   * `null` means no switch moved.
   */
  const applyUmode = async (wanted: Record<string, boolean>) => {
    const line = await compose<string | null>('umodeChange', {
      current: window.umodes ?? [],
      wanted,
    }).catch(() => null);
    if (line === null) return;
    onSend(`/umode ${line}`);
  };

  const shown = search === null ? messages : searchThread(messages, search);
  const isChannel = window.kind === 'channel';
  // The channel's mode set, if the server has sent one: `live.ts` folds
  // `channel_modes_changed` onto the window, and an empty list is a real answer
  // (a modeless channel) rather than «not asked».
  const modeSet = stripOf(window);
  // When the channel was made, as the 329 said it — the day off the string, never
  // the instant through a `Date` (an ISO `Z` re-rendered in a reader's zone moves).
  const created = createdDay(window.channelCreatedAt);
  const valued = valuedLetters(window.channelModes);
  const isServer = window.kind === 'server';
  // A network's window is named `$server` on the wire — that is the key its
  // history is filed under, not something to read. What a reader sees is the
  // network it belongs to.
  const title = isServer ? window.network : window.name;
  const members = window.members.length;
  const membersLabel =
    members === 1
      ? tr('list.members.one', { n: members })
      : tr('list.members.other', { n: members });
  // Canale: il sottotitolo porta numero di utenti e topic insieme, di fianco al
  // nome in cima alla finestra. Il topic è un'assaggio: tronca con l'ellissi e
  // l'hover (title) dà il testo intero con chi l'ha impostato e quando.
  //
  // Il topic è testo che qualcuno ha scritto, quindi si legge come il thread: un
  // `#canale` dentro è un canale (col suo menu) e un URL è un link. Il numero di
  // membri no: quello lo calcola il client.
  const dmSubtitle = `${window.network}${window.e2e ? ` · ${tr('list.encrypted')}` : ''}${
    window.presence === 'online' ? ` · ${tr('list.online')}` : ''
  }`;
  // What the wire said about the topic, and when it said it: a topic read from
  // the last session is worth showing, but not worth pretending to be current.
  const topicNote =
    window.topic === undefined
      ? undefined
      : [
          window.topicBy ? tr('list.topicBy', { nick: window.topicBy }) : '',
          clockOfIso(window.topicAt),
        ]
          .filter((part) => part !== '')
          .join(' · ');
  // The bar gives the topic two lines and says nothing more: the hover carries
  // the whole text, so a long one can still be read without opening the info.
  const topicTitle =
    window.topic === undefined
      ? undefined
      : [window.topic, topicNote].filter((part) => Boolean(part)).join(' · ') || undefined;

  return (
    <section className="chat-pane">
      <header className="chat-head">
        <button className="icon-button back" aria-label={tr('list.back')}>
          <BackIcon size={20} />
        </button>
        <Avatar name={title} size={40} presence={window.presence ?? null} />
        <div className="chat-head-title">
          <h2>
            <span className="truncate">{title}</span>
            {/* The channel's own set, when it has one: letters only, because
                `+k`'s value is the channel key and a key on screen is a key in
                every screenshot. The dialog is where the values are read. */}
            {modeSet !== '' && (
              <span
                className="mode-strip"
                title={
                  valued.length === 0
                    ? tr('list.modes.title')
                    : tr('list.modes.titleValued', { letters: valued.join(' ') })
                }
              >
                {modeSet}
              </span>
            )}
            {window.e2e && <LockIcon size={14} className="title-icon" />}
            {window.muted && <BellOffIcon size={14} className="title-icon" />}
          </h2>
          <p title={isChannel ? topicTitle : undefined}>
            {isChannel ? (
              <>
                {membersLabel}
                {created === null ? null : ` · ${tr('list.createdAt', { day: created })}`}
                {window.topic === '' && ` · ${tr('list.topicNone')}`}
                {window.topic ? (
                  <>
                    {' · '}
                    <RichText
                      text={window.topicPlain ?? window.topic ?? ''}
                      runs={window.topicRuns}
                      onChannel={onChannel}
                      strip={strip}
                    />
                  </>
                ) : null}
              </>
            ) : isServer ? (
              // The network's own window is where this account's standing on it
              // belongs: the verdict is the gate the server reads, and `null` is
              // «not said yet», never «not identified».
              <>
                {identity === null
                  ? tr('list.networkSubtitle')
                  : identity.identified
                    ? identity.account === null
                      ? tr('list.identity.identifiedNoName')
                      : tr('list.identity.identified', { account: identity.account })
                    : tr('list.identity.not')}
                {arriving > 0 && ` · ${tc('live.e2eArriving', arriving)}`}
              </>
            ) : (
              dmSubtitle
            )}
          </p>
        </div>
        <button
          className={`icon-button ${search !== null ? 'is-on' : ''}`}
          aria-label={tr('list.searchInThread')}
          aria-pressed={search !== null}
          title={tr('list.searchInThread')}
          onClick={() => setSearch(search === null ? '' : null)}
        >
          <SearchIcon size={20} />
        </button>
        {/* A conversation has no member list, so there is nothing to open. */}
        {window.kind === 'channel' && (
          <button
            className={`icon-button ${infoOpen ? 'is-on' : ''}`}
            aria-label={tr('list.membersPanel')}
            aria-pressed={infoOpen}
            title={tr('list.members')}
            onClick={onToggleInfo}
          >
            <UsersIcon size={20} />
          </button>
        )}
        <div className="head-menu">
          <button
            className={`icon-button ${moreOpen ? 'is-on' : ''}`}
            aria-label={tr('list.moreActions')}
            aria-expanded={moreOpen}
            title={tr('list.moreActions')}
            onClick={() => setMoreOpen(!moreOpen)}
          >
            <MenuIcon size={20} />
          </button>
          {moreOpen && (
            <div className="head-menu-panel" role="menu">
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  // The topic is set by a verb, so the way to type one is the
                  // composer: the menu hands over a half-written command.
                  setDraft(withCommand(draftRef.current, '/topic '));
                  setRecalled(-1);
                  setMoreOpen(false);
                  field.current?.focus();
                }}
              >
                {tr('list.more.topic')}
              </button>
              <button
                type="button"
                role="menuitem"
                disabled={!isChannel}
                onClick={() => {
                  // Same shape as the topic: the invite is a verb, so the composer
                  // is the place it is written.
                  setDraft(withCommand(draftRef.current, '/invite '));
                  setRecalled(-1);
                  setMoreOpen(false);
                  field.current?.focus();
                }}
              >
                {tr('list.more.invite')}
              </button>
              <button
                type="button"
                role="menuitem"
                disabled={!isChannel}
                onClick={() => {
                  setMoreOpen(false);
                  setNamesOpen(true);
                }}
              >
                {tr('list.more.names')}
              </button>
              <button
                type="button"
                role="menuitem"
                disabled={!isChannel}
                onClick={() => {
                  setMoreOpen(false);
                  setModeOpen(true);
                }}
              >
                {tr('shell.modeMenu')}
              </button>
              <button
                type="button"
                role="menuitem"
                disabled={!isServer}
                onClick={() => {
                  setMoreOpen(false);
                  setUmodeOpen(true);
                }}
              >
                {tr('shell.umodeMenu')}
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setMoreOpen(false);
                  onRefreshMembers();
                }}
              >
                {tr('list.more.refreshMembers')}
              </button>
              <button
                type="button"
                role="menuitem"
                disabled={!isChannel}
                onClick={() => {
                  setMoreOpen(false);
                  void onSend('/part');
                }}
              >
                {tr('list.more.part')}
              </button>
            </div>
          )}
        </div>
      </header>

      {namesOpen && (
        <NamesDialog
          window={window}
          onAsk={onAskNames}
          onClose={() => setNamesOpen(false)}
        />
      )}

      {umodeOpen && (
        // The dialog holds the switches, the session turns them into the one set
        // (`compose::umode_change`), the composer sends the verb. `null` is «nothing
        // moved», and a line nobody asked for does not leave.
        <UmodeDialog
          window={window}
          onClose={() => setUmodeOpen(false)}
          onApply={(wanted) => {
            void applyUmode(wanted);
          }}
        />
      )}

      {modeOpen && (
        // The same shape one line down: the table and the snapshot are already on the
        // window, and the `MODE` line they become (`compose::mode_change`) is the
        // session's arithmetic, not this file's.
        <ModeDialog
          window={window}
          onClose={() => setModeOpen(false)}
          onApply={(wanted) => {
            void applyMode(wanted);
          }}
        />
      )}

      {/* A stranger's file, waiting: drawn where the payload named the window
          and never in one of its own (§4b). Above the thread because the answer
          is a decision, not a line of conversation. */}
      {/* The banner asks the server for the offers it is holding, and the
          *event* that would announce a new one only exists above a floor: on an
          older server the strip would be a question nobody ever answers. */}
      {session !== undefined && speaks(protocol, FLOORS.dccOffers) && (
        <DccBanner
          server={session.server}
          token={session.token}
          network={window.network}
          channel={window.name}
          offers={offers}
        />
      )}

      {search !== null && (
        <div className="thread-search">
          <SearchIcon size={16} />
          <input
            ref={searchField}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') setSearch(null);
            }}
            placeholder={tr('list.searchInThread')}
            aria-label={tr('list.searchInThread')}
          />
          <span className="thread-search-count">
            {search.trim() === ''
              ? ''
              : tr('list.searchInThread.count', {
                  n: shown.length,
                  total: messages.length,
                })}
          </span>
          <button
            className="icon-button"
            aria-label={tr('list.searchInThread.close')}
            onClick={() => setSearch(null)}
          >
            <CloseIcon size={16} />
          </button>
        </div>
      )}

      {search !== null && search.trim() !== '' && shown.length === 0 ? (
        // An empty search is not an empty thread: say which one this is, so the
        // "no scrollback" line is not read as an answer.
        <p className="thread-search-none">
          {tr('list.searchInThread.none', { query: search })}
        </p>
      ) : (
      <MessageList
        messages={shown}
        unread={window.unread}
        // A network's window is not a conversation: the boot note («33
        // conversazioni · 1378 righe dallo scrollback») counts the whole room, and
        // the sentence about the shape of the rows is about a scrollback this
        // window does not have.
        note={window.kind === 'server' ? tr('list.networkEmpty') : note}
        emptyHint={window.kind === 'server' ? tr('list.networkEmptyHint') : undefined}
        theme={theme}
        strip={strip}
        loadingOlder={loadingOlder}
        hasOlder={hasOlder && search === null}
        total={total}
        avatars={avatars}
        onLoadOlder={onLoadOlder}
        onReply={quoteReply}
        onChannel={onChannel}
        // A card that offers a line runs it through the composer's own path: one
        // spelling for «a command», whether a human typed it or a row offered it.
        onCommand={onSend}
      />
      )}

      {/* A server window is read, not written: what arrives there is the
          network talking about itself, and a composer would have to post a
          message to a channel called like a network. */}
      {window.kind !== 'server' && (
      <footer className="composer-area">
        <div className="composer">
          <button
            className="icon-button"
            aria-label={tr('list.attachFile')}
            title={tr('list.attach')}
            onClick={() => fileInput.current?.click()}
          >
            <PaperclipIcon size={20} />
          </button>
          <input
            ref={fileInput}
            type="file"
            hidden
            aria-hidden="true"
            tabIndex={-1}
            onChange={(event) => {
              const picked = event.target.files?.[0];
              // Reset before uploading: picking the same file twice must fire
              // again, and a cancelled dialog must not.
              event.target.value = '';
              if (picked) onUploadFile(picked);
            }}
          />

          <textarea
            ref={field}
            rows={1}
            value={draft}
            onChange={(event) => {
              setDraft(event.target.value);
              // Typing takes the composer back: the next arrow starts from what
              // is being written, not from a line recalled before it.
              setRecalled(-1);
              liveDraft.current = event.target.value;
              caret.current = event.target.selectionStart;
            }}
            onPaste={(event) => {
              // An image on the clipboard is an upload, not text: it goes
              // through the paperclip's door and the link lands in the draft's
              // channel, not as a pasted path.
              const pasted = Array.from(event.clipboardData?.files ?? []);
              if (pasted.length === 0) return;
              event.preventDefault();
              for (const file of pasted) onUploadFile(file);
            }}
            onSelect={(event) => {
              caret.current = event.currentTarget.selectionStart;
            }}
            onKeyDown={(event) => {
              // An input method (Japanese, Chinese, a dead-key composition) uses Enter to
              // *accept a candidate*: sending there posts the half-composed line and eats
              // the character the reader was choosing.
              if (event.nativeEvent.isComposing) return;
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                void send();
                return;
              }
              // Up and down walk what this window already sent, but only from
              // the edge of the draft: inside a multi-line message the arrows
              // still move the caret, and Shift is left to the field.
              if (
                (event.key === 'ArrowUp' || event.key === 'ArrowDown') &&
                !event.shiftKey &&
                !event.altKey &&
                !event.ctrlKey &&
                !event.metaKey
              ) {
                const node = event.currentTarget;
                const atEdge =
                  event.key === 'ArrowUp'
                    ? node.selectionStart === 0 && node.selectionEnd === 0
                    : node.selectionStart === draft.length && node.selectionEnd === draft.length;
                if (atEdge) {
                  if (recalled === -1) liveDraft.current = draft;
                  const walked = recall(
                    history,
                    recalled,
                    event.key === 'ArrowUp' ? 'up' : 'down',
                    recalled === -1 ? draft : liveDraft.current,
                  );
                  if (walked.text !== draft || walked.at !== recalled) {
                    event.preventDefault();
                    setDraft(walked.text);
                    setRecalled(walked.at);
                    requestAnimationFrame(() => {
                      const end = walked.text.length;
                      field.current?.setSelectionRange(end, end);
                    });
                    return;
                  }
                }
              }
              // Tab finishes the word under the caret and nothing else. When it
              // has no answer the key is left alone, so it keeps its own meaning
              // (leaving the field) in a draft with nothing to finish.
              if (event.key === 'Tab' && !event.ctrlKey && !event.metaKey && !event.altKey) {
                const next = complete(draft, event.currentTarget.selectionStart, completeWith);
                if (next === null) return;
                event.preventDefault();
                setDraft(next.draft);
                caret.current = next.caret;
                const node = field.current;
                // The value lands on the next paint: place the caret after it.
                requestAnimationFrame(() => node?.setSelectionRange(next.caret, next.caret));
              }
            }}
            placeholder={tr('list.compose.placeholder', { name: window.name })}
            aria-label={tr('list.compose.placeholder', { name: window.name })}
          />

          <div className="composer-tools">
            <button
              className={`icon-button ${emojiOpen ? 'is-on' : ''}`}
              aria-label={tr('list.emoji')}
              aria-expanded={emojiOpen}
              title={tr('list.emoji')}
              onClick={() => {
                // The picker inserts where the caret was when it opened: a
                // click on the button must not move the insertion point.
                caret.current = field.current?.selectionStart ?? null;
                setEmojiOpen(!emojiOpen);
                // Closing it with the same click that opened it must leave the keyboard
                // where typing goes, not on this button.
                if (emojiOpen) field.current?.focus();
              }}
            >
              <SmileIcon size={20} />
            </button>
            {emojiOpen && (
              <div className="emoji-panel" role="group" aria-label={tr('list.emoji')}>
                {EMOJI.map((face) => (
                  <button
                    key={face}
                    type="button"
                    className="emoji-face"
                    onClick={() => {
                      const next = insertAt(draft, face, caret.current);
                      setDraft(next.draft);
                      caret.current = next.caret;
                      setEmojiOpen(false);
                      const node = field.current;
                      if (node) {
                        node.focus();
                        // The value is applied on the next paint, so the
                        // caret is placed after it, not before.
                        requestAnimationFrame(() =>
                          node.setSelectionRange(next.caret, next.caret),
                        );
                      }
                    }}
                  >
                    {face}
                  </button>
                ))}
              </div>
            )}
          </div>
          <button
            className="send-button"
            onClick={send}
            disabled={draft.trim() === ''}
            aria-label={tr('list.send')}
            title={tr('list.send')}
          >
            <SendIcon size={19} />
          </button>
        </div>

        <div className="composer-hint">
          <span>
            <kbd>{tr('list.key.enter')}</kbd> {tr('list.hint.send')} · <kbd>Shift</kbd>+
            <kbd>{tr('list.key.enter')}</kbd> {tr('list.hint.newline')}
            {' · '}
            <kbd>/</kbd> {tr('list.hint.commands')}
          </span>
          <span className="composer-count">{draft.length > 0 ? draft.length : ''}</span>
        </div>
      </footer>
      )}
    </section>
  );
}
