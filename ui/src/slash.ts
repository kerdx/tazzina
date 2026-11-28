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

export type Slash =
  | { kind: 'text'; body: string }
  | { kind: 'verb'; event: string; payload: Record<string, unknown> }
  /** A window, not a verb: these two go over REST, never the socket. */
  | { kind: 'join'; channel: string; key?: string }
  | { kind: 'part'; reason?: string }
  | { kind: 'notice'; body: string };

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

export const HELP = [
  '/join #canale [chiave] · /part [motivo]',
  '/op, /deop, /halfop, /dehalfop, /voice, /devoice [nick…] — senza nick: tu',
  '/kick nick [motivo] · /ban, /unban maschera (un nick diventa nick!*@*)',
  '/mode +i · /topic testo (senza testo: si cancella) · /help',
].join(' · ');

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
    return { kind: 'notice', body: 'Comando vuoto. /help per l’elenco.' };
  }

  const verb = (event: string, payload: Record<string, unknown>): Slash => {
    if (context.network === null) {
      return { kind: 'notice', body: `«/${word}» non è partito: nessuna rete mappata.` };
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
    case 'kick': {
      const [nick] = args;
      if (!nick) return { kind: 'notice', body: 'Serve un nick: /kick nick motivo' };
      // The reason is taken from the raw tail, not from the split arguments: a
      // reason is a sentence, and `basta   così` is not `basta così`.
      const reason = tail.slice(nick.length).replace(/^\s+/, '');
      return verb('kick', { channel: context.channel, nick, reason });
    }
    case 'ban':
    case 'unban': {
      const mask = args[0];
      if (!mask) return { kind: 'notice', body: `Serve una maschera: /${word} nick!*@*` };
      return verb(word, { channel: context.channel, mask: maskOf(mask) });
    }
    case 'mode': {
      const modes = args[0];
      if (!modes) return { kind: 'notice', body: 'Serve un modo: /mode +i' };
      // The target is the window: `/mode #altro +o nick` is not a thing here,
      // and a stray channel argument would be applied to the wrong window.
      return verb('mode', {
        target: context.channel,
        modes,
        params: args.slice(1),
      });
    }
    case 'join': {
      const channel = args[0];
      if (!channel) return { kind: 'notice', body: 'Serve un canale: /join #canale' };
      if (!channel.startsWith('#') && !channel.startsWith('&')) {
        return { kind: 'notice', body: `«${channel}» non è un canale: ci vuole il #` };
      }
      return { kind: 'join', channel, ...(args[1] ? { key: args[1] } : {}) };
    }
    case 'part':
      // No channel argument: a PART is about the window you are typing in.
      return { kind: 'part', ...(tail === '' ? {} : { reason: tail }) };
    case 'topic':
      // An empty tail clears it: `topic_clear` on the wire, not a message.
      return verb('topic', { channel: context.channel, text: tail === '' ? null : tail });
    case 'help':
      return { kind: 'notice', body: HELP };
    case 'raw':
      return {
        kind: 'notice',
        body: '«/raw» non passa dal webview: usa la CLI (`tazzina -- raw …`).',
      };
    case 'me':
      return {
        kind: 'notice',
        body: '«/me» non è ancora inviato: il protocollo accetta solo il testo del messaggio.',
      };
    default:
      return { kind: 'notice', body: `Comando sconosciuto: /${word}. /help per l’elenco.` };
  }
}
