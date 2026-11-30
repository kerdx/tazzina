import { useCallback, useEffect, useState } from 'react';
import { useT } from '../i18n';
import { dccAutoAccept as fetchSwitch, dccAutoAcceptSet } from '../api';
import type { NetworkRef } from '../boot';
import { ChevronDownIcon } from './Icons';

interface Props {
  server: string;
  token: string;
  /** `/boot`'s id → slug pairs: the switch is per network, and the slug is the path. */
  networks: NetworkRef[];
}

/**
 * The DCC auto-accept switch, per network.
 *
 * Half a gate, and the copy says so: `enabled` means *take the offers of peers
 * this network already has a conversation with*, and the server owns the other
 * half of that decision (`CLIENT_PROTOCOL.md` §4c). A stranger's file still draws
 * the banner, which is why this is not «accept everything».
 *
 * The switch is drawn from the answer to the last write, never from the box the
 * reader just clicked: the write replaces what is stored, and a screen that
 * trusted its own body would show a position the server never took. An offer that
 * is auto-taken still arrives as `dcc_offer` then `dcc_offer_resolved`, so the
 * thread stays the place where files are reported.
 */
export function DccAutoAcceptPane({ server, token, networks }: Props) {
  const tr = useT();
  const [slug, setSlug] = useState(() => networks[0]?.slug ?? '');
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(
    (network: string) => {
      if (network === '') return;
      setEnabled(null);
      void fetchSwitch(server, token, network)
        .then((answer) => setEnabled(answer.enabled === true))
        .catch((why: unknown) => setError(String(why)));
    },
    [server, token],
  );

  useEffect(() => {
    setError(null);
    load(slug);
  }, [load, slug]);

  const write = (wanted: boolean) => {
    setError(null);
    setBusy(true);
    void dccAutoAcceptSet(server, token, slug, wanted)
      .then((answer) => setEnabled(answer.enabled === true))
      .catch((why: unknown) => setError(String(why)))
      .finally(() => setBusy(false));
  };

  return (
    <div className="watch-lists">
      {networks.length > 1 && (
        <span className="settings-select">
          <select
            value={slug}
            onChange={(event) => setSlug(event.target.value)}
            aria-label={tr('list.dccNetwork')}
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

      {enabled === null ? (
        <p className="settings-note">
          {error ?? tr('shell.dcc.reading')}
        </p>
      ) : (
        <label className="network-keep">
          <input
            type="checkbox"
            checked={enabled}
            disabled={busy}
            onChange={(event) => write(event.target.checked)}
          />
          <span>
            {tr('shell.dcc.enabled')}
            <span className="settings-note">{tr('shell.dcc.enabled.note')}</span>
          </span>
        </label>
      )}

      {error !== null && enabled !== null && <p className="settings-note">{error}</p>}
    </div>
  );
}
