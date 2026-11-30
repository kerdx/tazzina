import { useState } from 'react';
import { useT } from '../i18n';
import { presenceOf } from '../watch';
import type { WatchState } from '../watch';
import type { NetworkRef } from '../boot';
import { Avatar } from './Avatar';
import { CloseIcon } from './Icons';

interface Props {
  watch: WatchState;
  /** `/boot`'s id → slug pairs: events name a network by id, REST takes a slug. */
  networks: NetworkRef[];
  /** Add (watching=false) or remove (watching=true) a nick, by network slug. */
  onSet: (network: string, nick: string, watching: boolean) => void;
  /**
   * `presence_error` per network id: the server's own word that its tracking
   * list is full. Without it a nick added from another device is a row whose dot
   * never lights and nobody is told why.
   */
  errors?: Record<string, string>;
}

/**
 * The watch list, one block per network: the nicks grappa notifies about, the
 * presence it tracks for them, and the field that adds one.
 *
 * It was drawn at the foot of the sidebar, where it competed with the
 * conversations for width and height. It is a setting — something a reader
 * changes about how the client behaves — so it is drawn on the settings screen,
 * with the same state and the same callbacks.
 */
export function Watchlist({ watch, networks, onSet, errors = {} }: Props) {
  const tr = useT();
  /** The nick being added to a network's list, per network slug. */
  const [draft, setDraft] = useState<Record<string, string>>({});

  return (
    <div className="watch-lists">
      {networks.map((ref) => {
        const nicks = watch.lists[String(ref.id)] ?? [];
        const typed = draft[ref.slug] ?? '';
        return (
          <div className="watch-net" key={ref.slug}>
            <div className="watch-net-head">{ref.slug}</div>
            {errors[String(ref.id)] !== undefined && (
              <p className="settings-note watch-full">
                {tr('list.watchFull', { detail: errors[String(ref.id)] })}
              </p>
            )}
            {nicks.length > 0 && (
              <ul className="watch-rows">
                {nicks.map((watched) => {
                  const presence = presenceOf(watch, ref.id, watched);
                  return (
                    <li key={watched} className="watch-row">
                      <Avatar
                        name={watched}
                        size={20}
                        presence={presence === 'online' ? 'online' : presence === 'offline' ? 'offline' : null}
                      />
                      <span className="truncate">{watched}</span>
                      <button
                        type="button"
                        className="watch-remove"
                        aria-label={tr('list.unwatch', { nick: watched })}
                        title={tr('list.unwatch', { nick: watched })}
                        onClick={() => onSet(ref.slug, watched, true)}
                      >
                        <CloseIcon size={12} />
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
            <form
              className="watch-add"
              onSubmit={(event) => {
                event.preventDefault();
                const nick = typed.trim();
                if (nick === '') return;
                onSet(ref.slug, nick, false);
                setDraft((current) => ({ ...current, [ref.slug]: '' }));
              }}
            >
              <input
                value={typed}
                onChange={(event) => setDraft((current) => ({ ...current, [ref.slug]: event.target.value }))}
                placeholder={tr('list.watchAdd')}
                aria-label={tr('list.watchAddAria', { network: ref.slug })}
                spellCheck={false}
                autoComplete="off"
              />
            </form>
          </div>
        );
      })}
    </div>
  );
}
