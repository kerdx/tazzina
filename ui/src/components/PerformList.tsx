import { useCallback, useEffect, useState } from 'react';
import { useT } from '../i18n';
import { perform as fetchPerform, performSave } from '../api';
import type { Perform } from '../api';
import type { NetworkRef } from '../boot';
import { CloseIcon } from './Icons';

interface Props {
  server: string;
  token: string;
  /** `/boot`'s id → slug pairs: the list is per network, and the slug is the path. */
  networks: NetworkRef[];
}

/**
 * The on-connect perform list of one network.
 *
 * `perform_list` is ONE string, newline-separated, and the lines are raw IRC
 * text grappa runs server-side at 001 — before the built-in identify and
 * autojoin. So this screen edits text, not commands: nothing is parsed here, and
 * nothing is sent from here.
 *
 * `oper_pass` is write-only and leave-blank-to-keep: an empty box means «non
 * toccarla», and clearing it is its own button, because the two are different
 * requests (`PUT …/perform` with the key absent versus `""`). The only thing the
 * server tells us about the stored secret is whether there is one.
 *
 * Nothing broadcasts a change: the list is read at 001, so it applies on the next
 * reconnect, and saving here changes nothing about the live session.
 */
export function PerformList({ server, token, networks }: Props) {
  const tr = useT();
  const [slug, setSlug] = useState(() => networks[0]?.slug ?? '');
  const [state, setState] = useState<Perform>({ perform_list: null, oper_pass_set: false });
  const [list, setList] = useState('');
  const [secret, setSecret] = useState('');
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    (network: string) => {
      if (network === '') return;
      void fetchPerform(server, token, network)
        .then((answer) => {
          setState(answer);
          setList(answer.perform_list ?? '');
          setSecret('');
        })
        .catch((why: unknown) => setError(String(why)));
    },
    [server, token],
  );

  useEffect(() => {
    setError(null);
    setSaved(false);
    setState({ perform_list: null, oper_pass_set: false });
    setList('');
    setSecret('');
    load(slug);
  }, [load, slug]);

  const write = (change: { perform_list?: string; oper_pass?: string }) => {
    setError(null);
    setSaved(false);
    void performSave(server, token, slug, change)
      .then((answer) => {
        setState(answer);
        setList(answer.perform_list ?? '');
        setSecret('');
        setSaved(true);
      })
      .catch((why: unknown) => setError(String(why)));
  };

  return (
    <div className="watch-lists">
      {networks.length > 1 && (
        <span className="settings-select">
          <select
            value={slug}
            onChange={(event) => setSlug(event.target.value)}
            aria-label={tr('shell.perform.network')}
          >
            {networks.map((network) => (
              <option key={network.slug} value={network.slug}>
                {network.slug}
              </option>
            ))}
          </select>
        </span>
      )}

      <textarea
        className="perform-list"
        value={list}
        spellCheck={false}
        rows={8}
        aria-label={tr('shell.perform.list')}
        placeholder={tr('shell.perform.placeholder')}
        onChange={(event) => {
          setList(event.target.value);
          setSaved(false);
        }}
      />

      <div className="perform-secret">
        <input
          type="password"
          value={secret}
          autoComplete="off"
          spellCheck={false}
          aria-label={tr('shell.perform.operPass')}
          placeholder={
            state.oper_pass_set ? tr('shell.perform.operPassSet') : tr('shell.perform.operPassNone')
          }
          onChange={(event) => {
            setSecret(event.target.value);
            setSaved(false);
          }}
        />
        {state.oper_pass_set && (
          <button
            type="button"
            className="watch-remove perform-clear"
            onClick={() => write({ perform_list: list, oper_pass: '' })}
            title={tr('shell.perform.clearHint')}
            aria-label={tr('shell.perform.clear')}
          >
            <CloseIcon size={14} />
          </button>
        )}
      </div>

      <p className="settings-note">{tr('shell.perform.apply')}</p>

      <div className="perform-actions">
        <button
          type="button"
          className="perform-save"
          onClick={() =>
            write(secret === '' ? { perform_list: list } : { perform_list: list, oper_pass: secret })
          }
        >
          {tr('shell.perform.save')}
        </button>
        {saved && <span className="perform-saved">{tr('shell.perform.saved')}</span>}
      </div>

      {error !== null && (
        <p className="settings-error">{tr('shell.perform.refused', { reason: error })}</p>
      )}
    </div>
  );
}
