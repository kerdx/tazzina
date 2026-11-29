import { useCallback, useEffect, useRef, useState } from 'react';
import { directory as fetchDirectory, featured as fetchFeatured } from '../api';
import type { DirectoryEntry } from '../api';
import { useT } from '../i18n';
import type { GrappaWindow } from '../types';
import { CloseIcon, GlobeIcon, UsersIcon } from './Icons';

interface Props {
  server: string;
  token: string;
  /** The network slugs the session knows, in `/boot` order. */
  networks: string[];
  network: string;
  windows: GrappaWindow[];
  /** Join a channel from the list: the same door `/join` uses. */
  onJoin: (network: string, channel: string) => void;
  onClose: () => void;
}

const PAGE = 50;

/**
 * The channel directory of one network: `GET …/directory` (the bouncer's
 * cached LIST scan) plus `…/featured`, with a join button on every row.
 *
 * A channel the account does not have is otherwise unreachable: this pane is
 * the door to it. Rows already drawn as windows say so instead of offering a
 * second join.
 */
export function DirectoryDialog({ server, token, networks, network, windows, onJoin, onClose }: Props) {
  const tr = useT();
  const panel = useRef<HTMLDivElement | null>(null);
  const [slug, setSlug] = useState(network);
  const [query, setQuery] = useState('');
  const [entries, setEntries] = useState<DirectoryEntry[]>([]);
  const [featured, setFeatured] = useState<DirectoryEntry[]>([]);
  const [total, setTotal] = useState<number | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    (networkSlug: string, next: string | null, append: boolean) => {
      setLoading(true);
      setError(null);
      void fetchDirectory(server, token, networkSlug, { limit: PAGE, cursor: next ?? undefined })
        .then((page) => {
          setEntries((current) => (append ? [...current, ...(page.entries ?? [])] : page.entries ?? []));
          setTotal(page.total ?? null);
          setCursor(page.next_cursor ?? null);
        })
        .catch((problem: unknown) => {
          setError(problem instanceof Error ? problem.message : String(problem));
        })
        .finally(() => setLoading(false));
    },
    [server, token],
  );

  useEffect(() => {
    setEntries([]);
    setCursor(null);
    load(slug, null, false);
    void fetchFeatured(server, token, slug)
      .then((reply) => setFeatured(reply.channels ?? []))
      .catch(() => setFeatured([]));
    // A network change is a new list, not a page of the old one.
  }, [slug, load, server, token]);

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    panel.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      opener?.focus();
    };
  }, [onClose]);

  const needle = query.trim().toLowerCase();
  const known = (entry: DirectoryEntry) =>
    windows.some((window) => window.network === slug && window.name === entry.name);
  const shown = entries.filter(
    (entry) => needle === '' || entry.name.toLowerCase().includes(needle),
  );
  const shownFeatured = featured.filter(
    (entry) => needle === '' || entry.name.toLowerCase().includes(needle),
  );

  const row = (entry: DirectoryEntry) => {
    const open = known(entry);
    return (
      <li key={entry.name} className="dir-row">
        <div className="dir-row-main">
          <span className="dir-row-name truncate">{entry.name}</span>
          {entry.topic ? <span className="dir-row-topic truncate">{entry.topic}</span> : null}
        </div>
        <span className="dir-row-meta">
          <UsersIcon size={13} />
          {entry.user_count ?? 0}
        </span>
        <button
          type="button"
          className="btn-primary dir-join"
          disabled={open}
          onClick={() => onJoin(slug, entry.name)}
        >
          {open ? tr('list.directoryJoined') : tr('list.directoryJoin')}
        </button>
      </li>
    );
  };

  return (
    <div className="settings-backdrop" role="presentation" onClick={onClose}>
      <div
        ref={panel}
        className="settings-panel dir-panel"
        role="dialog"
        aria-modal="true"
        aria-label={tr('list.directoryTitle', { network: slug })}
        tabIndex={-1}
        onClick={(event) => event.stopPropagation()}
      >
        <header className="settings-head dir-head">
          <GlobeIcon size={18} />
          <h2>{tr('list.directoryTitle', { network: slug })}</h2>
          <div className="dir-networks" role="tablist" aria-label={tr('list.networks')}>
            {networks.map((name) => (
              <button
                key={name}
                type="button"
                role="tab"
                aria-selected={name === slug}
                className={name === slug ? 'is-on' : ''}
                onClick={() => setSlug(name)}
              >
                {name}
              </button>
            ))}
          </div>
          <input
            className="dir-search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={tr('list.search')}
            aria-label={tr('list.searchAria')}
            spellCheck={false}
          />
          <button type="button" className="settings-close" aria-label={tr('common.close')} onClick={onClose}>
            <CloseIcon size={16} />
          </button>
        </header>

        <div className="settings-body dir-body">
          {error !== null && <p className="dir-error">{tr('list.directoryError', { text: error })}</p>}
          {shownFeatured.length > 0 && (
            <>
              <h3 className="dir-section">{tr('list.directoryFeatured')}</h3>
              <ul className="dir-rows">{shownFeatured.map(row)}</ul>
            </>
          )}
          {loading && entries.length === 0 ? (
            <p className="dir-status">{tr('list.directoryLoading')}</p>
          ) : shown.length === 0 && !loading ? (
            <p className="dir-status">{tr('list.directoryEmpty')}</p>
          ) : (
            <ul className="dir-rows">{shown.map(row)}</ul>
          )}
        </div>

        <footer className="settings-foot dir-foot">
          <span>{total !== null ? tr('list.directoryTotal', { n: total }) : ''}</span>
          {cursor !== null && (
            <button
              type="button"
              className="btn-primary"
              disabled={loading}
              onClick={() => load(slug, cursor, true)}
            >
              {tr('list.directoryMore')}
            </button>
          )}
          <button type="button" className="btn-primary" onClick={onClose}>
            {tr('common.done')}
          </button>
        </footer>
      </div>
    </div>
  );
}
