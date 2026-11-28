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
    default:
      return null;
  }
}
