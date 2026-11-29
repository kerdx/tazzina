import { t } from './i18n';
import type { GrappaWindow } from './types';

/**
 * What the menu on a channel offers.
 *
 * Two rows, the two directions a window has: out of the channel, and back into
 * it. A channel you left keeps its row in the list (`state: 'left'`) and has no
 * session behind it, so re-joining is the only useful thing left to do with it;
 * a channel you are in has only the way out. A DM is neither: there is no PART
 * for a conversation with a person, so it gets no menu at all.
 */
export interface WindowAction {
  /** The row this is, and the slash command it stands for. */
  id: 'join' | 'part';
  label: string;
  /** What the composer would have sent, had the reader typed it. */
  command: string;
  enabled: boolean;
  danger?: boolean;
  hint?: string;
}

export function windowActions(window: GrappaWindow): WindowAction[] {
  if (window.kind !== 'channel') return [];
  const out = window.state === 'left' || window.state === 'kicked';
  return [
    {
      id: 'join',
      label: t('list.menu.join'),
      command: `/join ${window.name}`,
      enabled: out,
      ...(out ? {} : { hint: t('list.menu.joinHint') }),
    },
    {
      id: 'part',
      label: t('list.menu.part'),
      command: '/part',
      enabled: !out && window.state !== 'failed',
      danger: true,
      ...(out ? { hint: t('list.menu.partHint') } : {}),
    },
  ];
}
