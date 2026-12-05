/**
 * The slash commands, as the webview reads them.
 *
 * The parsing left the browser with the `slash` lot: the words, the arguments
 * and the meaning of a line are `tazzina_doors::slash`, whose vocabulary is
 * `tazzina_core::command::VERBS` — the events the relay actually accepts. What
 * is left here are the two things a browser owns: the **shape** the app switches
 * on, and the **sentence** of a refusal.
 *
 * A refusal arrives as a code (`needNick`, `notChannel`, …), never as text: the
 * catalogue under `locales/` holds both languages, and only this side knows
 * which one is on screen: `withText` is that last step, and there is nothing left
 * to parse.
 */

import { t, type Key } from './i18n';

/**
 * One line, classified. The Rust answer, with the notice's sentence resolved.
 *
 * A variant's fields are the caller's own units: a `verb` is a control line for
 * the socket, a `join`/`part`/`rejoin`/`decline` is a REST call, a `names` is a
 * row the client draws, a `query`/`close` is a window, and `notify` is the
 * message door one field apart.
 */
export type Slash =
  | { kind: 'text'; body: string }
  | { kind: 'verb'; event: string; payload: Record<string, unknown> }
  /** A window, not a verb: these two go over REST, never the socket. */
  | { kind: 'join'; channel: string; key?: string }
  | { kind: 'part'; reason?: string }
  /** Out of the channel and straight back in. */
  | { kind: 'rejoin'; key?: string }
  /** Refuse an invitation — its own window by default. */
  | { kind: 'decline'; channel: string }
  /** A sentence: `/list`, `/raw`, `/oper`, `/me`, `/help`, or what is missing. */
  | { kind: 'notice'; body: string }
  /** A conversation with one person, opened by the client and named by them. */
  | { kind: 'query'; nick: string; body?: string }
  /** The member list of the window, written into its thread. */
  | { kind: 'names' }
  /** A NOTICE: same door as a message, one field apart (`notice_target`). */
  | { kind: 'notify'; target: string; body: string }
  /** Close a conversation, and the window with it. */
  | { kind: 'close'; nick: string };

/** The window the line was typed in: `tazzina_doors::slash::Context`. */
export interface SlashContext {
  /** `/boot`'s numeric network id: the WS verbs are keyed by it, not by the slug. */
  network: number | null;
  /** The window the composer belongs to. */
  channel: string;
  /** The account's own nick, for the commands that default to you. */
  nick: string;
}

/**
 * The codes `tazzina_doors::slash::Notice` can answer with — one per catalogue
 * entry under `commands.`, so a code the Rust side invents without a sentence is
 * a compile error here rather than a blank line in a thread.
 */
export type NoticeCode =
  | 'empty'
  | 'noNetwork'
  | 'needNick'
  | 'needChannel'
  | 'needMask'
  | 'needMode'
  | 'needModes'
  | 'needAway'
  | 'needNotice'
  | 'notChannel'
  | 'notConversation'
  | 'noList'
  | 'raw'
  | 'oper'
  | 'me'
  | 'unknown'
  | 'help';

/** One answer from the `slash` door: `Slash`, with the sentence still a code. */
export type WireSlash =
  | Exclude<Slash, { kind: 'notice' }>
  | { kind: 'notice'; code: NoticeCode; params?: Record<string, string> };

/**
 * The sentence for each code, in the catalogue's own key.
 *
 * A `Record<NoticeCode, Key>` and not a lookup by template: the compiler then
 * refuses a code without a sentence, which is the failure that would reach a
 * reader as an empty row. Exported because the test beside this file walks it:
 * one sentence per code, with no placeholder left unfilled.
 */
export const NOTICE_KEYS: Record<NoticeCode, Key> = {
  empty: 'commands.empty',
  noNetwork: 'commands.noNetwork',
  needNick: 'commands.needNick',
  needChannel: 'commands.needChannel',
  needMask: 'commands.needMask',
  needMode: 'commands.needMode',
  needModes: 'commands.needModes',
  needAway: 'commands.needAway',
  needNotice: 'commands.needNotice',
  notChannel: 'commands.notChannel',
  notConversation: 'commands.notConversation',
  noList: 'commands.noList',
  raw: 'commands.raw',
  oper: 'commands.oper',
  me: 'commands.me',
  unknown: 'commands.unknown',
  help: 'commands.help',
};

/** The whole list of commands in one line, for `/help`. Translated; not parsed. */
export function helpText(): string {
  return t('commands.help');
}

/**
 * The door's answer, in the words of the reader's language.
 *
 * Everything but a notice is handed back untouched — those fields are the
 * wire's, and a client that rewrote them would be inventing a second spelling.
 *
 * A code with no line in `NOTICE_KEYS` — the Rust side grew one and this file
 * has not caught up — reads as its own catalogue key, the way `t` reports any
 * missing key: a visible `commands.foo` in a screenshot is a bug report, where
 * an empty row is a mystery.
 */
export function withText(answer: WireSlash): Slash {
  if (answer.kind !== 'notice') return answer;
  const key = (NOTICE_KEYS as Record<string, Key | undefined>)[answer.code];
  return {
    kind: 'notice',
    body: key === undefined ? `commands.${answer.code}` : t(key, answer.params),
  };
}
