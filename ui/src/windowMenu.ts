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
 *
 * Neither row is ever disabled. The state here is what the *client* believes,
 * and a belief goes stale: a window can still read «dentro» after the server
 * dropped the channel, and that is exactly when the reader needs the way back
 * in. A JOIN for a channel you are already in costs one request and the
 * server's answer; a grey row costs the whole channel until a reload.
 */
export interface WindowAction {
  /** The row this is, and the slash command it stands for. */
  id: 'join' | 'rejoin' | 'part';
  label: string;
  /** What the composer would have sent, had the reader typed it. */
  command: string;
  danger?: boolean;
  /** What the row knows that the reader does not, said on hover. */
  hint?: string;
}

export function windowActions(window: GrappaWindow): WindowAction[] {
  if (window.kind !== 'channel') return [];
  const out = window.state === 'left' || window.state === 'kicked';
  return [
    // In a channel the way "back in" can only be a PART and a JOIN: a JOIN for
    // a channel the session already holds is a `202` that does nothing
    // (`rejoin.ts`). Out of one, it is the plain JOIN.
    out
      ? { id: 'join' as const, label: t('list.menu.join'), command: `/join ${window.name}` }
      : {
          id: 'rejoin' as const,
          label: t('list.menu.join'),
          command: '/rejoin',
          hint: t('list.menu.rejoinHint'),
        },
    {
      id: 'part',
      label: t('list.menu.part'),
      command: '/part',
      danger: true,
      ...(out ? { hint: t('list.menu.partHint') } : {}),
    },
  ];
}
