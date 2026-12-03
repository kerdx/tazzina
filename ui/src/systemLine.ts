import { t } from './i18n';

/**
 * The one sentence a system row is made of.
 *
 * Pure and translated at call time, so the same row reads Italian or English
 * depending on who is looking: `boot.ts` uses it to write the first snapshot,
 * `MessageList` calls it again on every render. `null` means "this is not a kind
 * I know", which the caller shows as the sender alone rather than inventing a
 * sentence.
 */
/**
 * The three lines a `lusers_bundle` is read as, in the order a reader wants
 * them: who is here, what serves them, then the connection tallies. Twelve
 * integers do not fit one row, and a modal for a snapshot nobody acts on is a
 * panel to open and close.
 */
export const LUSERS_SECTIONS = ['users', 'servers', 'connections'] as const;

export type LusersSection = (typeof LUSERS_SECTIONS)[number];

/** A count as text, with an em dash for the fields the ircd never sent. */
function count(counts: Record<string, number>, key: string): string {
  const value = counts[key];
  return typeof value === 'number' ? String(value) : '—';
}

/**
 * The `body` a row about the window carries: a part's or a quit's reason, a topic's text.
 *
 * The fold ships it in `meta` rather than as speech, because a reason is not a sentence
 * somebody typed in the channel — it belongs to the line that says they left.
 */
function reasonOf(meta: Record<string, unknown>): string {
  const body = meta.body;
  return typeof body === 'string' ? body.trim() : '';
}

export function systemLine(
  kind: string,
  sender: string,
  meta: Record<string, unknown> = {},
): string | null {
  switch (kind) {
    case 'join':
      return t('rows.join', { sender });
    case 'part': {
      // The reason a part carries is content: the fold hands it over in `meta.body`
      // (a quoted PART argument), and a sentence that dropped it said less than the
      // wire did.
      const reason = reasonOf(meta);
      return reason === '' ? t('rows.part', { sender }) : t('rows.partReason', { sender, reason });
    }
    case 'quit': {
      const reason = reasonOf(meta);
      return reason === '' ? t('rows.quit', { sender }) : t('rows.quitReason', { sender, reason });
    }
    case 'nick_change': {
      // `meta.args[0]` is the nick they became, which is what the member list already
      // renamed them to: the sentence used to leave the reader with a name nobody has.
      const became = Array.isArray(meta.args) ? meta.args[0] : undefined;
      return typeof became === 'string' && became !== ''
        ? t('rows.nickChangeTo', { sender, nick: became })
        : t('rows.nickChange', { sender });
    }
    case 'kick': {
      // The sender is who kicked; the argument is who left. The sentence must
      // name the one who left — before this, the thread said the kicker had
      // been kicked while the member list removed the victim.
      const victim = Array.isArray(meta.args) ? meta.args[0] : undefined;
      return typeof victim === 'string' && victim !== ''
        ? t('rows.kick', { sender, victim })
        : null;
    }
    case 'mode': {
      // The letters and their arguments are the only content a mode row has: a
      // row that says merely "changed modes" makes `+v` indistinguishable from
      // `+b`.
      const modes = typeof meta.modes === 'string' ? meta.modes.trim() : '';
      const args = Array.isArray(meta.args) ? meta.args.map(String).filter(Boolean) : [];
      const said = [modes, ...args].filter(Boolean).join(' ');
      return said ? t('rows.modeSet', { sender, said }) : t('rows.modeChanged', { sender });
    }
    case 'topic': {
      // The new topic is the row's body, and it is the whole content of the line.
      const topic = reasonOf(meta);
      return topic === ''
        ? t('rows.topicChanged', { sender })
        : t('rows.topicSet', { sender, topic });
    }
    case 'server_event':
      return sender === '' ? t('rows.serverEvent') : sender;
    // The two lookup answers are rows of their own, not panels (STATE §4.12):
    // they are read again on every render, so a reader who switches language
    // gets the answer in the language they switched to.
    case 'whowas': {
      if (meta.not_found === true) return t('rows.whowasNone', { target: sender });
      const user = typeof meta.user === 'string' ? meta.user.trim() : '';
      const host = typeof meta.host === 'string' ? meta.host.trim() : '';
      const identity = user !== '' && host !== '' ? `${sender}!${user}@${host}` : sender;
      const said = [t('rows.whowas', { target: sender, identity })];
      const realname = typeof meta.realname === 'string' ? meta.realname.trim() : '';
      if (realname !== '') said.push(`(${realname})`);
      const when = typeof meta.logoff_time === 'string' ? meta.logoff_time.trim() : '';
      if (when !== '') said.push(t('rows.whowasLeft', { when }));
      return said.join(' · ');
    }
    case 'banlist': {
      if (meta.empty === true) return t('rows.banlistEmpty', { channel: sender });
      const entry = (meta.entry ?? {}) as Record<string, unknown>;
      const mask = typeof entry.mask === 'string' ? entry.mask.trim() : '';
      // A row without a mask is not a ban: better no row than one that names
      // nothing (`nothing is invented`).
      if (mask === '') return null;
      const setter = typeof entry.setter === 'string' ? entry.setter.trim() : '';
      const by = setter === '' ? '' : t('rows.banlistBy', { setter });
      return t('rows.banlistEntry', { channel: sender, mask, by });
    }
    case 'who': {
      // One row per member of the roster. A `/who` that matched nobody still
      // says so: silence would read as a command that did nothing.
      if (meta.empty === true) return t('rows.whoEmpty', { target: sender });
      const user = (meta.user ?? {}) as Record<string, unknown>;
      const nick = typeof user.nick === 'string' && user.nick !== '' ? user.nick : sender;
      const modes = typeof user.modes === 'string' ? user.modes.trim() : '';
      const handle = typeof user.user === 'string' ? user.user.trim() : '';
      const host = typeof user.host === 'string' ? user.host.trim() : '';
      const identity = handle !== '' && host !== '' ? `${handle}@${host}` : '';
      const server = typeof user.server === 'string' ? user.server.trim() : '';
      const realname = typeof user.realname === 'string' ? user.realname.trim() : '';
      const channel = typeof user.channel === 'string' ? user.channel.trim() : '';
      const said = [modes === '' ? nick : `${nick} (${modes})`];
      if (identity !== '') said.push(identity);
      if (server !== '') said.push(server);
      if (realname !== '') said.push(`(${realname})`);
      if (channel !== '') said.push(channel);
      return said.join(' · ');
    }
    case 'lusers': {
      const counts = (meta.counts ?? {}) as Record<string, number>;
      switch (meta.section) {
        case 'servers':
          return t('rows.lusersServers', {
            servers: count(counts, 'servers'),
            operators: count(counts, 'operators'),
          });
        case 'connections':
          return t('rows.lusersConnections', {
            local: count(counts, 'current_local'),
            localMax: count(counts, 'max_local'),
            global: count(counts, 'current_global'),
            globalMax: count(counts, 'max_global'),
            clients: count(counts, 'local_clients'),
            serverCount: count(counts, 'local_servers'),
            unknown: count(counts, 'unknown_connections'),
          });
        default:
          return t('rows.lusersUsers', {
            total: count(counts, 'total_users'),
            invisible: count(counts, 'invisible'),
            channels: count(counts, 'channels_formed'),
          });
      }
    }
    default:
      return null;
  }
}
