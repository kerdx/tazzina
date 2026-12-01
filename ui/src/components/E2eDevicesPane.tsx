import { useCallback, useEffect, useState } from 'react';
import { useT } from '../i18n';
import { e2eDevices as fetchDevices, e2eList as fetchList } from '../api';
import type { NetworkRef } from '../boot';
import { listedButMissing } from '../e2eDevices';
import type { DressedDevice } from '../e2eDevices';
import { E2eRequestsPane } from './E2eRequestsPane';
import { ChevronDownIcon } from './Icons';

interface Props {
  server: string;
  token: string;
  /** `/boot`'s id → slug pairs: the identity is per network, and the slug is the path. */
  networks: NetworkRef[];
  /** Bumped by `e2e_request`/`e2e_request_gone`: the consent pane re-reads. */
  consentPing?: number;
}

/**
 * The account's E2E identity on one network, as grappa holds it.
 *
 * Read-only on purpose, and the copy says why: the devices are registered by whatever
 * holds the private keys, and this shell cannot seal or open a message yet — an
 * identity created here would be keys with nowhere to live and no session to use
 * them. What the pane is good for is the question a reader actually asks: *which*
 * devices does my account have, and which of them has stopped reading its inbox.
 *
 * The list is the master's voucher for those devices, so it is read beside them: a
 * key the list names with no registered device is a peer encrypting to a key nobody
 * will ever read, and it is called out rather than hidden.
 *
 * The rows arrive dressed from Rust (`e2e_lines::with_e2e_devices`): the `label` each
 * device is called by (empty when it has no name), whether it has ever read its inbox,
 * and the server's own order. That order is kept, not re-sorted: the first row is the
 * device that created the identity, and «which one do I revoke» is a question about age
 * as much as about names.
 */
export function E2eDevicesPane({ server, token, networks, consentPing }: Props) {
  const tr = useT();
  const [slug, setSlug] = useState(() => networks[0]?.slug ?? '');
  const [devices, setDevices] = useState<DressedDevice[] | null>(null);
  const [listed, setListed] = useState<string[] | undefined>(undefined);
  /** Distinguishes «no identity yet» (a 404) from «the read failed». */
  const [noIdentity, setNoIdentity] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    (network: string) => {
      if (network === '') return;
      setDevices(null);
      setNoIdentity(false);
      void fetchDevices(server, token, network)
        // The rows arrive dressed (`e2e_lines::with_e2e_devices`): `label` and `lastSeen`
        // are the crate's reading, and in the order the server keeps them — oldest
        // first, which is the order this pane draws and never sorts.
        .then((answer) => setDevices(answer.devices as DressedDevice[]))
        .catch((why: unknown) => setError(String(why)));
      void fetchList(server, token, network)
        .then((answer) => setListed(answer.devices ?? []))
        .catch(() => {
          // No list is not a failure: it is an account that never made an identity.
          setListed(undefined);
          setNoIdentity(true);
        });
    },
    [server, token],
  );

  useEffect(() => {
    setError(null);
    load(slug);
  }, [load, slug]);

  const missing = listedButMissing(listed, devices ?? undefined);

  return (
    <div className="watch-lists">
      {networks.length > 1 && (
        <span className="settings-select">
          <select
            value={slug}
            onChange={(event) => setSlug(event.target.value)}
            aria-label={tr('list.e2eNetwork')}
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

      {devices === null ? (
        <p className="settings-note">{error ?? tr('shell.e2e.reading')}</p>
      ) : devices.length === 0 ? (
        <p className="settings-note">
          {noIdentity ? tr('shell.e2e.none') : tr('shell.e2e.empty')}
        </p>
      ) : (
        <>
          <p className="settings-note">
            {listed === undefined
              ? tr('shell.e2e.noList', { n: devices.length })
              : tr('shell.e2e.list', { n: devices.length, ver: listed.length })}
          </p>
          <ul className="watch-rows">
            {devices.map((device) => (
              <li key={device.did ?? device.ed25519 ?? 'device'} className="watch-row">
                <span className="truncate">
                  {device.label === '' ? tr('shell.e2e.unnamed') : device.label}
                  <span className="settings-note">
                    {device.lastSeen === null
                      ? tr('shell.e2e.neverSeen')
                      : tr('shell.e2e.lastSeen', { at: device.lastSeen })}
                    {device.inserted_at
                      ? ` · ${tr('shell.e2e.added', { at: device.inserted_at })}`
                      : ''}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        </>
      )}

      {missing.length > 0 && (
        <p className="settings-note">{tr('shell.e2e.missing', { n: missing.length })}</p>
      )}
      {error !== null && devices !== null && <p className="settings-note">{error}</p>}

      {/* Consent lives on the same page as the identity because it needs the same
          thing: the devices this account has here, one of whose `did`s signs the
          line an accept sends. */}
      <E2eRequestsPane
        server={server}
        token={token}
        network={slug}
        devices={devices ?? []}
        reloadKey={consentPing}
      />
    </div>
  );
}
