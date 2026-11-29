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
export function systemLine(
  kind: string,
  sender: string,
  meta: Record<string, unknown> = {},
): string | null {
  switch (kind) {
    case 'join':
      return t('rows.join', { sender });
    case 'part':
      return t('rows.part', { sender });
    case 'quit':
      return t('rows.quit', { sender });
    case 'nick_change':
      return t('rows.nickChange', { sender });
    case 'kick':
      return t('rows.kick', { sender });
    case 'mode': {
      // The letters and their arguments are the only content a mode row has: a
      // row that says merely "changed modes" makes `+v` indistinguishable from
      // `+b`.
      const modes = typeof meta.modes === 'string' ? meta.modes.trim() : '';
      const args = Array.isArray(meta.args) ? meta.args.map(String).filter(Boolean) : [];
      const said = [modes, ...args].filter(Boolean).join(' ');
      return said ? t('rows.modeSet', { sender, said }) : t('rows.modeChanged', { sender });
    }
    case 'topic':
      return t('rows.topicChanged', { sender });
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
    default:
      return null;
  }
}
