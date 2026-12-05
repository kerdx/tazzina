import { useCallback, useEffect, useState } from 'react';
import { useT } from '../i18n';
import { e2eDevices as fetchDevices, e2eList as fetchList, e2eTrust } from '../api';
import type { E2ePins } from '../api';
import type { NetworkRef } from '../boot';
import { identityMissing, listedButMissing, listedKeys } from '../e2eDevices';
import type { DressedDevice, SignedList } from '../e2eDevices';
import { explain } from '../doorError';
import type { Explanation } from '../doorError';
import { E2eRequestsPane } from './E2eRequestsPane';
import { ChevronDownIcon } from './Icons';

interface Props {
  server: string;
  token: string;
  /** `/boot`'s id → slug pairs: the identity is per network, and the slug is the path. */
  networks: NetworkRef[];
  /** Bumped by `e2e_request`/`e2e_request_gone`: the consent pane re-reads. */
  consentPing?: number;
  /**
   * What this network calls the session.
   *
   * The pins and the ratchet live in a profile keyed by `(server, account, network)`
   * — the same three values `e2e_engine` opens — so a page that reads them without
   * the nick reads a directory nothing else writes.
   */
  account?: string | null;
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
 * the `fingerprint` a person checks on the other device, and the server's own order. That
 * order is kept, not re-sorted: the first row is the device that created the identity,
 * and «which one do I revoke» is a question about age as much as about names.
 *
 * A failure is a **sentence**, not the transport's own words: `doorError::explain` turns
 * what the call threw into the reader's language and keeps the raw text in the title of
 * the paragraph, where a bug report can still find it. The one refusal that is not a
 * failure — a `404`, an account with no identity yet — has a sentence of its own, which
 * is only reachable if the *devices* read says so (`identityMissing`); a signed list we
 * could not read is not evidence that the identity is gone.
 */
export function E2eDevicesPane({ server, token, networks, consentPing, account = null }: Props) {
  const tr = useT();
  const [slug, setSlug] = useState(() => networks[0]?.slug ?? '');
  const [devices, setDevices] = useState<DressedDevice[] | null>(null);
  /**
   * The signed list, in the four words `e2eDevices.ts` keeps it in: a read that failed is
   * not «there is no list», and only a list we actually have may narrow the picker.
   */
  const [list, setList] = useState<SignedList>({ kind: 'reading' });
  /** Distinguishes «no identity yet» (a 404 on the devices read) from «the read failed». */
  const [noIdentity, setNoIdentity] = useState(false);
  /** What the failed read threw, before it is put into words. */
  const [error, setError] = useState<unknown>(null);
  /**
   * The keys this account trusts on the selected network, and the way to change them.
   *
   * A pin is the master key a peer's messages are sealed to. Trusting one and
   * **verifying** it are two acts, and the difference is the whole point: the first is
   * what happens by itself on first contact, the second is a human comparing the key on
   * the other device. Without this list an alarm had no way out — the note said «decidi
   * tu se rifidarti» and there was nothing to decide with.
   */
  const [pins, setPins] = useState<E2ePins['pins'] | null>(null);
  const [pinError, setPinError] = useState<unknown>(null);
  const [asking, setAsking] = useState<string | null>(null);

  const load = useCallback(
    (network: string) => {
      if (network === '') return;
      setDevices(null);
      setNoIdentity(false);
      setList({ kind: 'reading' });
      void fetchDevices(server, token, network)
        // The rows arrive dressed (`e2e_lines::with_e2e_devices`): `label` and `lastSeen`
        // are the crate's reading, and in the order the server keeps them — oldest
        // first, which is the order this pane draws and never sorts.
        .then((answer) => setDevices(answer.devices as DressedDevice[]))
        .catch((why: unknown) => {
          if (identityMissing(why)) {
            // «No identity on this network» is an answer, and the pane has the words
            // for it; it is the devices read that decides this, never the list beside it.
            setDevices([]);
            setNoIdentity(true);
            return;
          }
          setError(why);
        });
      void fetchList(server, token, network)
        .then((answer) => setList({ kind: 'keys', keys: answer.devices ?? [] }))
        // Three answers and not two: a 404 is an account that never made a list, and
        // anything else is a read that did not happen. Calling that «nessuna lista
        // firmata» would turn a 500 into a statement about the account.
        .catch((why: unknown) =>
          identityMissing(why)
            ? setList({ kind: 'absent' })
            : setList({ kind: 'failed', problem: why }),
        );
    },
    [server, token],
  );

  const loadPins = useCallback(
    async (network: string, action: 'read' | 'repin' | 'verify' | 'forget' = 'read',
      who: { peer?: string; master?: string } = {}) => {
      if (network === '' || account === null) return;
      setAsking(action);
      try {
        const answer = await e2eTrust(server, token, network, account, action, who);
        setPins(answer.pins ?? []);
        setPinError(null);
      } catch (why) {
        // A refusal is a sentence: the same rule as every other read on this page.
        setPinError(why);
      } finally {
        setAsking(null);
      }
    },
    [server, token, account],
  );

  useEffect(() => {
    setError(null);
    load(slug);
    // The pins are the same account and the same network, read once with them.
    void loadPins(slug);
  }, [load, loadPins, slug]);

  // A 404 never reaches this line — it is the identity-missing answer, handled where it
  // arrives — so everything here is a refusal and is explained as one.
  const explained: Explanation | null =
    error === null ? null : explain(error, server, tr, 'token');

  // The keys the list names, or `undefined` when the read did not say: the picker and
  // the «nobody vouched for these» note both hang off that distinction.
  const keys = listedKeys(list);
  const missing = listedButMissing(keys, devices ?? undefined);
  const listFailure: Explanation | null =
    list.kind === 'failed' ? explain(list.problem, server, tr, 'token') : null;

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
        explained === null ? (
          <p className="settings-note">{tr('shell.e2e.reading')}</p>
        ) : (
          <p className="settings-note" title={explained.detail}>
            {explained.text}
          </p>
        )
      ) : devices.length === 0 ? (
        <p className="settings-note">
          {noIdentity ? tr('shell.e2e.none') : tr('shell.e2e.empty')}
        </p>
      ) : (
        <>
          {keys !== undefined && (
            <p className="settings-note">
              {list.kind === 'absent'
                ? tr('shell.e2e.noList', { n: devices.length })
                : tr('shell.e2e.list', { n: devices.length, ver: keys.length })}
            </p>
          )}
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
                    {device.fingerprint === ''
                      ? ''
                      : ` · ${tr('shell.e2e.fingerprint', { key: device.fingerprint })}`}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        </>
      )}

      {listFailure !== null && (
        <p className="settings-note" title={listFailure.detail}>
          {listFailure.text}
        </p>
      )}
      {missing.length > 0 && (
        <p className="settings-note">{tr('shell.e2e.missing', { n: missing.length })}</p>
      )}
      {explained !== null && devices !== null && (
        <p className="settings-note" title={explained.detail}>
          {explained.text}
        </p>
      )}

      {account !== null && pins !== null && (
        <>
          <p className="settings-note">
            {pins.length === 0
              ? tr('shell.e2e.pinsEmpty')
              : tr('shell.e2e.pins', { n: pins.length })}
          </p>
          <ul className="watch-rows">
            {pins.map((pin) => (
              <li key={pin.peer} className="watch-row">
                <span className="truncate">
                  {pin.peer}
                  <span className="settings-note">
                    {pin.verified ? tr('shell.e2e.pinVerified') : tr('shell.e2e.pinUnverified')}
                    {` · ${tr('shell.e2e.fingerprint', { key: pin.master })}`}
                  </span>
                </span>
                <span>
                  {!pin.verified && (
                    <button
                      type="button"
                      className="btn-quiet"
                      disabled={asking !== null}
                      onClick={() => void loadPins(slug, 'verify', { peer: pin.peer })}
                    >
                      {tr('shell.e2e.pinVerify')}
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn-quiet"
                    disabled={asking !== null}
                    onClick={() => void loadPins(slug, 'forget', { peer: pin.peer })}
                  >
                    {tr('shell.e2e.pinForget')}
                  </button>
                </span>
              </li>
            ))}
          </ul>
          <p className="settings-note">{tr('shell.e2e.pinCaveat')}</p>
        </>
      )}
      {pinError !== null && (
        <p className="settings-note" title={explain(pinError, server, tr, 'token').detail}>
          {explain(pinError, server, tr, 'token').text}
        </p>
      )}

      {/* Consent lives on the same page as the identity because it needs the same
          thing: the devices this account has here, one of whose `did`s signs the
          line an accept sends. */}
      <E2eRequestsPane
        server={server}
        token={token}
        network={slug}
        devices={devices ?? []}
        listed={keys}
        reloadKey={consentPing}
      />
    </div>
  );
}
