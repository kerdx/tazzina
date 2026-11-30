import { useCallback, useEffect, useState } from 'react';
import { useT } from '../i18n';
import { vhost as fetchVhost, vhostSet } from '../api';
import type { VhostView } from '../api';

interface Props {
  server: string;
  token: string;
}

/**
 * The vhost a session binds from.
 *
 * Not per network: a vhost is a property of the **identity**, and grappa answers
 * one view for all of them (`GET /me/settings/vhost`). Each row is one address
 * with its reverse-DNS label, and the order of the chosen ones is the order the
 * server tries them in — so a click appends, and the list is shown in that order.
 *
 * Every address must be in the allowed set: the server answers
 * `403 forbidden_vhost` otherwise, and that refusal is shown rather than
 * swallowed, because a silently ignored selection is the state this screen
 * exists to end.
 */
export function VhostList({ server, token }: Props) {
  const tr = useT();
  const [view, setView] = useState<VhostView>({ available: [], selection: [] });
  const [selected, setSelected] = useState<string[]>([]);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    void fetchVhost(server, token)
      .then((answer) => {
        setView(answer);
        setSelected(answer.selection ?? []);
      })
      .catch((why: unknown) => setError(String(why)));
  }, [server, token]);

  useEffect(() => {
    setError(null);
    load();
  }, [load]);

  const toggle = (address: string) => {
    setSaved(false);
    setSelected((current) =>
      current.includes(address)
        ? current.filter((entry) => entry !== address)
        : [...current, address],
    );
  };

  const write = () => {
    setError(null);
    setSaved(false);
    void vhostSet(server, token, selected)
      .then((answer) => {
        setView(answer);
        setSelected(answer.selection ?? []);
        setSaved(true);
      })
      .catch((why: unknown) => setError(String(why)));
  };

  return (
    <div className="watch-lists">
      {view.available.length === 0 ? (
        <p className="settings-note">{tr('shell.vhost.empty')}</p>
      ) : (
        <ul className="watch-rows">
          {view.available.map((option) => (
            <li key={option.address} className="watch-row">
              <input
                type="checkbox"
                checked={selected.includes(option.address)}
                onChange={() => toggle(option.address)}
                aria-label={option.name}
              />
              <span className="truncate">
                {option.name}
                <span className="vhost-address">{option.address}</span>
              </span>
              {option.granted && <span className="member-watch">{tr('shell.vhost.granted')}</span>}
              {!option.in_pool && !option.granted && (
                <span className="member-watch">{tr('shell.vhost.outside')}</span>
              )}
            </li>
          ))}
        </ul>
      )}

      <p className="settings-note">{tr('shell.vhost.order')}</p>

      <div className="perform-actions">
        <button type="button" className="perform-save" onClick={write}>
          {tr('shell.vhost.save')}
        </button>
        {saved && <span className="perform-saved">{tr('shell.perform.saved')}</span>}
      </div>

      {error !== null && (
        <p className="settings-error">{tr('shell.vhost.refused', { reason: error })}</p>
      )}
    </div>
  );
}
