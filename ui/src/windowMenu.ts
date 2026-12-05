import { t } from './i18n';
import type { GrappaWindow } from './types';

/**
 * What the menu on a row of the conversation list offers.
 *
 * A channel keeps the two directions a window has — back into it and out of it —
 * and the way back changes with what the client believes: a window it thinks you
 * are in asks for a `/rejoin` (out first, because a JOIN for a channel the
 * session already holds is a `202` that does nothing), while a `kicked` window
 * asks for a plain `/join`. That belief is also why neither row is ever disabled:
 * a window can still read «dentro» after the server dropped the channel, and
 * that is exactly when the reader needs the way back in. A JOIN costs one
 * request and the server's answer; a grey row costs the whole channel until a
 * reload.
 *
 * A conversation has no PART and no JOIN, so its two rows are the two states it
 * can be in: `/close` while it is open (the server's row, not just this client's
 * window) and `/query` to open it again once it is closed. Both keep the
 * scrollback, which is the reason a closed conversation is a window at all.
 */
export interface WindowAction {
  /** The row this is, and the slash command it stands for. */
  id: 'join' | 'rejoin' | 'part' | 'close' | 'query';
  label: string;
  /** What the composer would have sent, had the reader typed it. */
  command: string;
  danger?: boolean;
  /** What the row knows that the reader does not, said on hover. */
  hint?: string;
}

export function windowActions(window: GrappaWindow): WindowAction[] {
  if (window.kind === 'dm') {
    // A conversation has no PART, so it has no "out and back in" either: the
    // one thing a DM window can do is stop being a live one. A closed window
    // keeps its scrollback and offers the way back (`/query` reopens it, and
    // the server holds the row again).
    return window.state === 'closed'
      ? [
          {
            id: 'query' as const,
            label: t('list.menu.reopen'),
            command: `/query ${window.name}`,
          },
        ]
      : [
          {
            id: 'close' as const,
            label: t('list.menu.close'),
            command: '/close',
            danger: true,
            hint: t('list.menu.closeHint'),
          },
        ];
  }
  if (window.kind !== 'channel') return [];
  const out = window.state === 'kicked';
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
