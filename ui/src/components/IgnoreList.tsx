import { useCallback, useEffect, useState } from 'react';
import { useT } from '../i18n';
import { ignores as fetchIgnores, ignoreSet } from '../api';
import type { IgnoreEntry } from '../api';
import type { NetworkRef } from '../boot';
import { ChevronDownIcon, CloseIcon } from './Icons';

interface Props {
  server: string;
  token: string;
  /** `/boot`'s id → slug pairs: the list is per network, and the slug is the path. */
  networks: NetworkRef[];
}

/**
 * The ignore list: masks the server drops before the client ever sees them.
 *
 * Per network, and the pair is the entry — the same mask twice with two text
 * patterns is two rules (`grappa_web/controllers/ignores_json.ex` always emits
 * `text_pattern`, `null` for the mask alone). Nothing broadcasts a change, so
 * every answer here is the whole list and the screen shows that answer: the
 * server drops matching traffic whether or not this page is open.
 */
export function IgnoreList({ server, token, networks }: Props) {
  const tr = useT();
  const [slug, setSlug] = useState(() => networks[0]?.slug ?? '');
  const [entries, setEntries] = useState<IgnoreEntry[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [mask, setMask] = useState('');
  const [pattern, setPattern] = useState('');

  const load = useCallback(
    (network: string) => {
      if (network === '') return;
      void fetchIgnores(server, token, network)
        .then((answer) => setEntries(answer.entries ?? []))
        .catch((why: unknown) => setError(String(why)));
    },
    [server, token],
  );

  useEffect(() => {
    setError(null);
    setEntries([]);
    load(slug);
  }, [load, slug]);

  const write = (entry: IgnoreEntry, watching: boolean) => {
    setError(null);
    void ignoreSet(server, token, slug, entry.mask, entry.text_pattern, watching)
      .then(() => load(slug))
      .catch((why: unknown) => setError(String(why)));
  };

  return (
    <div className="watch-lists">
      {networks.length > 1 && (
        <span className="settings-select">
          <select
            value={slug}
            onChange={(event) => setSlug(event.target.value)}
            aria-label={tr('list.ignoreNetwork')}
          >
            {networks.map((ref) => (
              <option key={ref.slug} value={ref.slug}>
                {ref.slug}
              </option>
            ))}
          </select>
          <ChevronDownIcon size={16} className="setting-icon" />
        </span>
      )}

      {entries.length > 0 ? (
        <ul className="watch-rows">
          {entries.map((entry) => (
            <li key={JSON.stringify(entry)} className="watch-row">
              <span className="truncate">
                {entry.text_pattern === null ? entry.mask : `${entry.mask} · ${entry.text_pattern}`}
              </span>
              <button
                type="button"
                className="watch-remove"
                aria-label={tr('list.ignoreRemove', { mask: entry.mask })}
                title={tr('list.ignoreRemove', { mask: entry.mask })}
                onClick={() => write(entry, true)}
              >
                <CloseIcon size={12} />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="settings-note">{tr('list.ignoreEmpty')}</p>
      )}

      <form
        className="ignore-add"
        onSubmit={(event) => {
          event.preventDefault();
          const wanted = mask.trim();
          if (wanted === '') return;
          const text = pattern.trim();
          write({ mask: wanted, text_pattern: text === '' ? null : text }, false);
          setMask('');
          setPattern('');
        }}
      >
        <input
          value={mask}
          onChange={(event) => setMask(event.target.value)}
          placeholder={tr('list.ignoreMask')}
          aria-label={tr('list.ignoreMask')}
          spellCheck={false}
          autoComplete="off"
        />
        <input
          value={pattern}
          onChange={(event) => setPattern(event.target.value)}
          placeholder={tr('list.ignorePattern')}
          aria-label={tr('list.ignorePattern')}
          spellCheck={false}
          autoComplete="off"
        />
      </form>

      {error !== null && (
        <p className="settings-error">{tr('list.ignoreRefused', { reason: error })}</p>
      )}
    </div>
  );
}
