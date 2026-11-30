import { useCallback, useEffect, useRef, useState } from 'react';
import {
  directory as fetchDirectory,
  directoryRefresh,
  featured as fetchFeatured,
} from '../api';
import type { DirectoryEntry } from '../api';
import { canRefresh } from '../directoryScan';
import type { Scan } from '../directoryScan';
import { useT } from '../i18n';
import type { GrappaWindow } from '../types';
import { CloseIcon, GlobeIcon, StarIcon, UsersIcon } from './Icons';

interface Props {
  server: string;
  token: string;
  /** The one network whose channels this pane lists: the row that opened it. */
  network: string;
  windows: GrappaWindow[];
  /** Join a channel from the list: the same door `/join` uses. */
  onJoin: (network: string, channel: string) => void;
  /** The `/LIST` scan of this network, as the three pushes report it. */
  scan: Scan;
  /** Bumped when a scan ends: the snapshot it fed has to be read again. */
  signal: number;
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
export function DirectoryDialog({
  server,
  token,
  network,
  windows,
  onJoin,
  scan,
  signal,
  onClose,
}: Props) {
  const tr = useT();
  const panel = useRef<HTMLDivElement | null>(null);
  const [query, setQuery] = useState('');
  const [entries, setEntries] = useState<DirectoryEntry[]>([]);
  const [featured, setFeatured] = useState<DirectoryEntry[]>([]);
  const [total, setTotal] = useState<number | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  /** The `POST …/refresh` is in flight: the answer says only that it was taken. */
  const [asking, setAsking] = useState(false);
  const [askError, setAskError] = useState<string | null>(null);

  // One network for the whole pane: it is the one whose heading was pressed, so
  // there is nothing to switch and `network` is a constant of this mount.
  const load = useCallback(
    (next: string | null, append: boolean) => {
      setLoading(true);
      setError(null);
      void fetchDirectory(server, token, network, { limit: PAGE, cursor: next ?? undefined })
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
    [server, token, network],
  );

  useEffect(() => {
    setEntries([]);
    setCursor(null);
    load(null, false);
    void fetchFeatured(server, token, network)
      .then((reply) => setFeatured(reply.channels ?? []))
      .catch(() => setFeatured([]));
  }, [load, server, token, network]);

  // A scan ends, the snapshot behind it is fresh: the pane reads page one again.
  // The frames carry no rows, so this read is the only way the list can change.
  useEffect(() => {
    if (signal > 0) load(null, false);
  }, [signal, load]);

  const refresh = useCallback(() => {
    setAsking(true);
    setAskError(null);
    void directoryRefresh(server, token, network)
      .then(() => {
        // `202 {}`: asked, not done. The `directory_progress` frames are the
        // answer, and they arrive on the socket whether or not this pane asked.
      })
      .catch((problem: unknown) => {
        setAskError(problem instanceof Error ? problem.message : String(problem));
      })
      .finally(() => setAsking(false));
  }, [server, token, network]);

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
    windows.some((window) => window.network === network && window.name === entry.name);
  const shownFeatured = featured.filter(
    (entry) => needle === '' || entry.name.toLowerCase().includes(needle),
  );
  // A featured channel is offered once, above: the list below is everything else,
  // which is what the pane looked like it said before and did not.
  const offered = new Set(shownFeatured.map((entry) => entry.name));
  const shown = entries.filter(
    (entry) =>
      !offered.has(entry.name) &&
      (needle === '' || entry.name.toLowerCase().includes(needle)),
  );

  // What the scan knows about a channel, by name.
  //
  // `/featured` answers rows of the same shape as `/directory` but without the LIST
  // scan behind them, so its `topic` and `user_count` are the serde defaults — empty
  // and zero. A featured channel drawn from that alone shows neither. When the page
  // we have already loaded mentions the same channel, that is the real one, and the
  // featured row borrows it.
  const scanned = new Map(entries.map((entry) => [entry.name, entry]));

  /**
   * `recommended` is what the section above already says: a row drawn under «In
   * evidenza» is featured by construction, whether or not the server bothered to
   * set its `featured` flag — the field arrives false on those rows, so trusting it
   * alone meant the star never appeared.
   */
  const row = (entry: DirectoryEntry, recommended = false) => {
    const open = known(entry);
    const listed = scanned.get(entry.name);
    const users = entry.user_count || listed?.user_count || 0;
    const topic = entry.topic || listed?.topic || '';
    // Featuring is the server's opinion, and it travels with the row: a star says
    // it on the list below too, not only under the heading that already says it.
    const featured = recommended || entry.featured || listed?.featured || false;
    return (
      <li key={entry.name} className="dir-row">
        <div className="dir-row-main">
          <span className="dir-row-title">
            {featured && (
              <span className="dir-row-star" title={tr('list.directoryFeatured')}>
                <StarIcon size={12} fill="currentColor" />
              </span>
            )}
            <span className="dir-row-name truncate">{entry.name}</span>
          </span>
          <span className="dir-row-sub">
            {topic ? <span className="dir-row-topic truncate">{topic}</span> : null}
            {/* Nothing rather than a zero: a count nobody sent is not «empty
                channel». */}
            {users > 0 && (
              <span className="dir-row-meta">
                <UsersIcon size={12} />
                {users}
              </span>
            )}
          </span>
        </div>
        <button
          type="button"
          className="dir-join"
          disabled={open}
          onClick={() => onJoin(network, entry.name)}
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
        aria-label={tr('list.directoryTitle', { network: network })}
        tabIndex={-1}
        onClick={(event) => event.stopPropagation()}
      >
        <header className="settings-head dir-head">
          <GlobeIcon size={18} />
          <h2>{tr('list.directoryTitle', { network })}</h2>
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
              <ul className="dir-rows">{shownFeatured.map((entry) => row(entry, true))}</ul>
            </>
          )}
          {loading && entries.length === 0 ? (
            <p className="dir-status">{tr('list.directoryLoading')}</p>
          ) : shown.length === 0 && shownFeatured.length === 0 && !loading ? (
            <p className="dir-status">{tr('list.directoryEmpty')}</p>
          ) : (
            shown.length > 0 && <ul className="dir-rows">{shown.map((entry) => row(entry))}</ul>
          )}
        </div>

        <footer className="settings-foot dir-foot">
          <span>{total !== null ? tr('list.directoryTotal', { n: total }) : ''}</span>
          {/* The scan's own line: a tally while it streams, the total when it
              lands, and the server's reason when it gives up. Nothing here
              invents a progress bar — the frames are counts, not a denominator. */}
          <span className="dir-scan">
            {scan.status === 'running'
              ? tr('list.directoryScanRunning', { n: scan.count })
              : scan.status === 'done'
                ? tr('list.directoryScanDone', { n: scan.total })
                : scan.status === 'failed'
                  ? tr('list.directoryScanFailed', { reason: scan.reason })
                  : ''}
          </span>
          {askError !== null && <span className="dir-error">{tr('list.directoryScanError', { text: askError })}</span>}
          <button
            type="button"
            className="btn-quiet"
            disabled={asking || !canRefresh(scan)}
            onClick={refresh}
          >
            {tr('list.directoryRefresh')}
          </button>
          {cursor !== null && (
            <button
              type="button"
              className="btn-quiet"
              disabled={loading}
              onClick={() => load(cursor, true)}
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
