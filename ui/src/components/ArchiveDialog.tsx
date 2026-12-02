import { useCallback, useEffect, useState } from 'react';
import { useT } from '../i18n';
import { archive as fetchArchive, archivePurge } from '../api';
import type { ArchiveEntry } from '../api';
import type { NetworkRef } from '../boot';
import { clockOf } from '../displayPrefs';
import { CloseIcon } from './Icons';

interface Props {
  server: string;
  token: string;
  /** `/boot`'s id → slug pairs: the archive is per network. */
  networks: NetworkRef[];
  /** The network the window was on when the pane opened. */
  network: string;
  /**
   * A counter the app bumps when `archive_changed`/`archive_purged` arrives.
   *
   * The pane is the only thing that wants the news, and it wants exactly one
   * thing from it: read the listing again. A counter rather than the event
   * itself, because two purges in a row are two refetches, not one.
   */
  signal?: number;
  onClose: () => void;
}

/**
 * The archive: what the network still keeps and no longer shows.
 *
 * The server excludes what you are in (joined channels, open queries), so every
 * row here is something you parted or closed and can still get back to — or
 * purge for good. `target` is the display name, which is what the `DELETE`
 * takes: there is no id, and a purge answers 204 with no body, so the row leaves
 * the list because the list was read again, not because the click said so.
 */
export function ArchiveDialog({ server, token, networks, network, signal = 0, onClose }: Props) {
  const tr = useT();
  const [slug, setSlug] = useState(network === '' ? (networks[0]?.slug ?? '') : network);
  const [entries, setEntries] = useState<ArchiveEntry[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(
    (name: string) => {
      if (name === '') return;
      setLoading(true);
      void fetchArchive(server, token, name)
        .then((answer) => {
          setEntries(answer.archive ?? []);
          setError(null);
        })
        .catch((why: unknown) => setError(String(why)))
        .finally(() => setLoading(false));
    },
    [server, token],
  );

  useEffect(() => {
    load(slug);
  }, [load, slug, signal]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
      }
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, [onClose]);

  const purge = (entry: ArchiveEntry) => {
    setError(null);
    void archivePurge(server, token, slug, entry.target)
      .then(() => load(slug))
      .catch((why: unknown) => setError(String(why)));
  };

  return (
    <div className="settings-backdrop" role="presentation" onClick={onClose}>
      <div
        className="settings-panel dir-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="archive-title"
        onClick={(event) => event.stopPropagation()}
      >
        <header className="settings-head dir-head">
          <h2 id="archive-title">{tr('list.archiveTitle', { network: slug })}</h2>
          {networks.length > 1 && (
            <div className="dir-networks" role="tablist" aria-label={tr('list.networks')}>
              {networks.map((ref) => (
                <button
                  key={ref.slug}
                  type="button"
                  role="tab"
                  aria-selected={ref.slug === slug}
                  className={ref.slug === slug ? 'is-on' : ''}
                  onClick={() => setSlug(ref.slug)}
                >
                  {ref.slug}
                </button>
              ))}
            </div>
          )}
          <button
            type="button"
            className="settings-close"
            aria-label={tr('common.close')}
            onClick={onClose}
          >
            Esc
          </button>
        </header>

        <div className="settings-body dir-body">
          {error !== null && (
            <p className="dir-error">{tr('list.archiveRefused', { reason: error })}</p>
          )}
          {loading ? (
            <p className="dir-status">{tr('list.archiveEmpty')}</p>
          ) : entries.length === 0 ? (
            <p className="dir-status">{tr('list.archiveEmpty')}</p>
          ) : (
            <ul className="dir-rows">
              {entries.map((entry) => (
                <li key={entry.target} className="dir-row">
                  <div className="dir-row-main">
                    <span className="dir-row-name truncate">{entry.target}</span>
                    <span className="dir-row-topic truncate">
                      {entry.kind === 'query'
                        ? tr('list.archiveKindQuery')
                        : tr('list.archiveKindChannel')}
                    </span>
                  </div>
                  <span className="dir-row-meta">
                    {typeof entry.last_activity === 'number'
                      ? clockOf(entry.last_activity)
                      : ''}
                  </span>
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={tr('list.archivePurge', { target: entry.target })}
                    title={tr('list.archivePurge', { target: entry.target })}
                    onClick={() => purge(entry)}
                  >
                    <CloseIcon size={14} />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
