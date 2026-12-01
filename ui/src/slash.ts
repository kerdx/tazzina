/**
 * The slash commands the webview can run.
 *
 * The set is exactly what the relay accepts (`verb_from` in
 * `crates/tazzina-serve/src/main.rs`): `op`, `deop`, `halfop`, `dehalfop`,
 * `voice`, `devoice`, `kick`, `ban`, `unban`, `mode`, `topic`. A command the
 * relay would refuse is answered here instead of being sent and silently
 * dropped by the far end.
 *
 * Nothing here touches the network: it either produces a verb for the socket,
 * a line for the thread, or the text to post.
 */

import { t } from './i18n';

export type Slash =
  | { kind: 'text'; body: string }
  | { kind: 'verb'; event: string; payload: Record<string, unknown> }
  /** A window, not a verb: these two go over REST, never the socket. */
  | { kind: 'join'; channel: string; key?: string }
  | { kind: 'part'; reason?: string }
  /** Out of the channel and straight back in — `/rejoin [key]`. */
  | { kind: 'rejoin'; key?: string }
  /** Refuse an invitation — `/decline [#channel]`, its own window by default. */
  | { kind: 'decline'; channel: string }
  | { kind: 'notice'; body: string }
  /** A conversation with one person, opened by the client and named by them. */
  | { kind: 'query'; nick: string; body?: string }
  /** The member list of the window you are typing in, written into its thread. */
  | { kind: 'names' }
  /** A NOTICE: same door as a message, one field apart (`notice_target`). */
  | { kind: 'notify'; target: string; body: string }
  /**
   * Close a conversation, and the window with it — `/close [nick]`.
   *
   * A verb *and* a local edit: the row is the server's (`close_query_window`),
   * so the window must go from every other client too, but the list this client
   * draws has to stop showing it live in the same breath.
   */
  | { kind: 'close'; nick: string };

export interface SlashContext {
  /** `/boot`'s numeric network id: the WS verbs are keyed by it, not by the slug. */
  network: number | null;
  /** The window the composer belongs to. */
  channel: string;
  /** The account's own nick, for the commands that default to you. */
  nick: string;
}

/** `/op` and friends: a grant word and the nicks it applies to. */
export const GRANTS = ['op', 'deop', 'halfop', 'dehalfop', 'voice', 'devoice'] as const;

/**
 * Every command this file accepts, one word each.
 *
 * Kept beside the parser because Tab and Enter must agree: a completion that
 * offers a word the parser refuses is worse than no completion. Nothing can
 * enforce that from the type system, so `slash.test.ts` reads this file and
 * fails when a `case '…'` below is missing from the list.
 */
export const COMMANDS: readonly string[] = [
  ...GRANTS,
  'kick',
  'invite',
  'ban',
  'unban',
  'mode',
  'whois',
  'close',
  'who',
  'whowas',
  'lusers',
  'info',
  'version',
  'motd',
  'admin',
  'links',
  'away',
  'back',
  'umode',
  'banlist',
  'recover',
  'oper',
  'names',
  'notice',
  'list',
  'query',
  'msg',
  'join',
  'part',
  'rejoin',
  'decline',
  'topic',
  'help',
  'raw',
  'me',
];

/** The whole list, one line per family; translated in `locales/commands.ts`. */
export function helpText(): string {
  return t('commands.help');
}

/** A bare nick is what a human means by «banna quello»: expand it to a mask. */
export function maskOf(argument: string): string {
  return /[!@*?]/.test(argument) ? argument : `${argument}!*@*`;
}

export function parseSlash(input: string, context: SlashContext): Slash {
  const line = input.trim();
  if (!line.startsWith('/')) return { kind: 'text', body: line };

  const match = /^\/(\S*)(?:\s+([\s\S]*))?$/.exec(line);
  const word = (match?.[1] ?? '').toLowerCase();
  const tail = (match?.[2] ?? '').trim();
  const args = tail === '' ? [] : tail.split(/\s+/);

  if (word === '') {
    return { kind: 'notice', body: t('commands.empty') };
  }

  const verb = (event: string, payload: Record<string, unknown>): Slash => {
    if (context.network === null) {
      return { kind: 'notice', body: t('commands.noNetwork', { word }) };
    }
    return { kind: 'verb', event, payload };
  };

  if ((GRANTS as readonly string[]).includes(word)) {
    // No nick means you: `/voice` is how you voice yourself in a channel that
    // already trusts you, and asking for your own nick is the same verb.
    const nicks = args.length > 0 ? args : [context.nick];
    return verb(word, { channel: context.channel, nicks });
  }

  switch (word) {
    case 'invite': {
      // `/invite nick` in a channel window, or `/invite nick #altro`. The channel
      // is second because that is how a human says it — and how RFC 2812's INVITE
      // reads on the wire (nick first, channel second), which is why the payload
      // names them in the other order.
      const [nick] = args;
      if (!nick) return { kind: 'notice', body: t('commands.needNick') };
      const named = args[1];
      const channel = named !== undefined && named.startsWith('#') ? named : context.channel;
      if (!channel) return { kind: 'notice', body: t('commands.needChannel') };
      return verb('invite', { channel, nick });
    }
    case 'kick': {
      const [nick] = args;
      if (!nick) return { kind: 'notice', body: t('commands.needNick') };
      // The reason is taken from the raw tail, not from the split arguments: a
      // reason is a sentence, and `basta   così` is not `basta così`.
      const reason = tail.slice(nick.length).replace(/^\s+/, '');
      return verb('kick', { channel: context.channel, nick, reason });
    }
    case 'ban': {
      const mask = args[0];
      if (!mask) {
        // Bare `/ban` is the join between the two halves of §2's `ban` row: the
        // masks an `/unban` needs are the ones the list holds, so the question
        // «what is banned here?» is the useful thing an argument-less ban can do.
        // A conversation has no ban list, and saying so is better than asking.
        if (!context.channel.startsWith('#') && !context.channel.startsWith('&')) {
          return { kind: 'notice', body: t('commands.needChannel') };
        }
        return verb('banlist', { channel: context.channel });
      }
      return verb('ban', { channel: context.channel, mask: maskOf(mask) });
    }
    case 'unban': {
      const mask = args[0];
      if (!mask) return { kind: 'notice', body: t('commands.needMask', { word }) };
      return verb('unban', { channel: context.channel, mask: maskOf(mask) });
    }
    case 'mode': {
      const modes = args[0];
      if (!modes) return { kind: 'notice', body: t('commands.needMode') };
      // The target is the window: `/mode #altro +o nick` is not a thing here,
      // and a stray channel argument would be applied to the wrong window.
      return verb('mode', {
        target: context.channel,
        modes,
        params: args.slice(1),
      });
    }
    case 'whois': {
      // No channel and no privilege: a whois is about a person, and the answer
      // lands in the window the question was asked from.
      const [nick] = args;
      if (!nick) return { kind: 'notice', body: t('commands.needNick') };
      return verb('whois', { nick });
    }
    case 'close': {
      // In a DM window the composer's "channel" IS the peer's nick, so the bare
      // word closes the conversation you are looking at.
      const nick = args[0] ?? context.channel;
      if (nick === '') return { kind: 'notice', body: t('commands.needNick') };
      return { kind: 'close', nick };
    }
    case 'who': {
      // A set, not a person: the channel is the default target, and anything
      // else (`*!*@host`, `+s server`) is passed through as the mask the
      // server itself parses. The field is `channel` even for a mask — that is
      // the name the frame has always carried (#221).
      const target = args[0] ?? context.channel;
      return verb('who', { channel: target });
    }
    case 'recover': {
      // «Recover my identity» (#581): one ask, no arguments, and the answer is a
      // sequence of rows on the user topic — `recover_progress` per step, then
      // one `recover_result`. A visitor is refused by the server, so nothing is
      // gated here: the refusal has a token and a sentence of its own.
      return verb('recover', {});
    }
    case 'lusers': {
      // `/lusers`, `/lusers <mask>`, `/lusers <mask> <server>`: a server with
      // no mask is refused upstream, so it is only sent when a mask is there.
      const [mask, server] = args;
      if (!mask) return verb('lusers', {});
      return verb('lusers', server ? { mask, server } : { mask });
    }
    case 'info':
    case 'version': {
      // The two bare server queries: no arguments at all, and the answer is one
      // ephemeral `server_reply` that lands in the `$server` window.
      return verb(word, {});
    }
    case 'motd':
    case 'admin': {
      // The same family, with an OPTIONAL target server. A blank argument is not
      // a target: it would be a 402 upstream, so nothing is sent for it.
      const [target] = args;
      return verb(word, target ? { target } : {});
    }
    case 'links': {
      // The network's own mesh: a bare `/links` is the whole topology, and a
      // mask narrows it to the servers whose name matches.
      const [mask] = args;
      return verb('links', mask ? { mask } : {});
    }
    case 'away': {
      // Explicit away: the reason is the sentence the network shows to whoever
      // messages you, and the wire wants it present, so it is not optional here.
      const reason = tail.trim();
      if (reason === '') return { kind: 'notice', body: t('commands.needAway') };
      if (context.network === null) {
        return { kind: 'notice', body: t('commands.noNetwork', { word }) };
      }
      // The slug the wire wants is the window's own network, which the verb
      // door knows (App.onVerb) and this parser does not.
      return { kind: 'verb', event: 'away', payload: { reason } };
    }
    case 'back': {
      if (context.network === null) {
        return { kind: 'notice', body: t('commands.noNetwork', { word }) };
      }
      return { kind: 'verb', event: 'away', payload: {} };
    }
    case 'whowas': {
      // The same person question as `/whois`, about someone who is not here.
      // One field fewer on the wire: no server, no source.
      const [nick] = args;
      if (!nick) return { kind: 'notice', body: t('commands.needNick') };
      return verb('whowas', { nick });
    }
    case 'banlist': {
      // The list is the window you are typing in, so no channel argument. An
      // optional letter asks for another type-A list (`e`, `I`, …); a letter the
      // network never published is refused by the server (`unsupported_list_mode`),
      // and its own default is `b`.
      const [mode] = args;
      return verb('banlist', { channel: context.channel, ...(mode ? { mode } : {}) });
    }
    case 'umode': {
      // Our own modes, not a channel's: `/umode +i` is `MODE own_nick +i`, and
      // the answer is `umode_changed` on the user topic — nothing here names a
      // window, so no channel is sent.
      const modes = args[0] ?? '';
      if (modes === '') return { kind: 'notice', body: t('commands.needModes') };
      return verb('umode', { modes });
    }
    case 'names':
      return { kind: 'names' };
    case 'notice': {
      // The target is part of the command, as in every other IRC client:
      // `/notice #canale testo` or `/notice nick testo`. Guessing which word is
      // a nick and which starts the sentence would get `a tutti` wrong.
      const [target] = args;
      const body = tail.slice(target?.length ?? 0).replace(/^\s+/, '');
      if (!target || body === '') {
        return { kind: 'notice', body: t('commands.needNotice') };
      }
      return { kind: 'notify', target, body };
    }
    case 'list':
      // The verb exists in IRC, not in this protocol's relay: saying so beats
      // answering with a list the client would have invented.
      return { kind: 'notice', body: t('commands.noList') };
    case 'query':
    case 'msg': {
      // The peer's nick is the whole address: a DM window has no `#` and its id
      // is the peer (§5l), so nothing here needs the network to be named.
      const [nick] = args;
      if (!nick) return { kind: 'notice', body: t('commands.needNick') };
      const body = tail.slice(nick.length).replace(/^\s+/, '');
      return { kind: 'query', nick, ...(body === '' ? {} : { body }) };
    }
    case 'join': {
      const channel = args[0];
      if (!channel) return { kind: 'notice', body: t('commands.needChannel') };
      if (!channel.startsWith('#') && !channel.startsWith('&')) {
        return { kind: 'notice', body: t('commands.notChannel', { channel }) };
      }
      return { kind: 'join', channel, ...(args[1] ? { key: args[1] } : {}) };
    }
    case 'part':
      // No channel argument: a PART is about the window you are typing in.
      return { kind: 'part', ...(tail === '' ? {} : { reason: tail }) };
    case 'rejoin': {
      // Also about this window. The optional word is the channel key, not a
      // reason: a PART takes the channel off autojoin with its key, so a `+k`
      // channel comes back only if it is said again.
      const key = args[0] ?? '';
      return { kind: 'rejoin', ...(key === '' ? {} : { key }) };
    }
    case 'decline': {
      // An invitation is a state of a window you are not in, so the name is the
      // one you were invited to — this window unless the line names another.
      const channel = args[0] ?? context.channel;
      if (!channel) return { kind: 'notice', body: t('commands.needChannel') };
      return { kind: 'decline', channel };
    }
    case 'topic':
      // An empty tail clears it: `topic_clear` on the wire, not a message.
      return verb('topic', { channel: context.channel, text: tail === '' ? null : tail });
    case 'help':
      return { kind: 'notice', body: helpText() };
    case 'raw':
      return {
        kind: 'notice',
        body: t('commands.raw'),
      };
    case 'oper':
      // Not a hole, and not an oversight: the composer keeps a history that
      // survives a reload (`drafts.ts`), so a password typed here would live on
      // disk. The two doors that do not are the oper form in the network pane
      // and the CLI.
      return {
        kind: 'notice',
        body: t('commands.oper'),
      };
    case 'me':
      return {
        kind: 'notice',
        body: t('commands.me'),
      };
    default:
      return { kind: 'notice', body: t('commands.unknown', { word }) };
  }
}
