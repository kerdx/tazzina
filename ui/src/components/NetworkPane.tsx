import { useCallback, useEffect, useState } from 'react';
import { useT } from '../i18n';
import {
  networkIdentity,
  networkKeepNick,
  networkProfile,
  networkState,
  networks as fetchNetworks,
} from '../api';
import type { Credential, NetworkRow } from '../api';
import type { NetworkRef } from '../boot';
import type { Key } from '../i18n';
import {
  BLANK_DRAFT,
  draftOf,
  identityChange,
  knownState,
  mergeCredential,
  profileChange,
} from '../network';
import type { NetworkDraft, NetworkField } from '../network';
import './network.css';

interface Props {
  server: string;
  token: string;
  /** `/boot`'s id → slug pairs: the rows are per network, and the slug is the path. */
  networks: NetworkRef[];
}

/**
 * The network's own settings: park/connect, the identity it takes upstream, the
 * CTCP USERINFO profile, and the keepnick switch.
 *
 * The form opens on `GET /networks`, never on blanks, because every write here is
 * omit-versus-blank: a blank field that was never read would erase whatever the
 * reader did not ask about. For the same reason each save sends only the keys
 * that changed — `""` when a box was emptied — and the answer, the credential the
 * server stored, is what the screen draws afterwards.
 *
 * The identity and the profile part company at the wire: a new nick bounces the
 * upstream connection, while the profile rides the settings bridge to the session
 * already up and never reconnects. The screen says so where it matters instead of
 * pretending the two are the same write.
 */
export function NetworkPane({ server, token, networks }: Props) {
  const tr = useT();
  const [slug, setSlug] = useState(() => networks[0]?.slug ?? '');
  const [rows, setRows] = useState<NetworkRow[] | null>(null);
  const [draft, setDraft] = useState<NetworkDraft>(BLANK_DRAFT);
  const [parkReason, setParkReason] = useState('');
  const [saved, setSaved] = useState<Key | null>(null);
  const [error, setError] = useState<string | null>(null);

  const row = rows?.find((entry) => entry.slug === slug) ?? null;

  const load = useCallback(() => {
    if (slug === '') return;
    void fetchNetworks(server, token)
      .then((answer) => {
        setRows(answer);
        setDraft(draftOf(answer.find((entry) => entry.slug === slug) ?? null));
      })
      .catch((why: unknown) => setError(String(why)));
  }, [server, token, slug]);

  useEffect(() => {
    setError(null);
    setSaved(null);
    setDraft(BLANK_DRAFT);
    load();
  }, [load]);

  const write = (label: Key, run: Promise<Credential>) => {
    setError(null);
    setSaved(null);
    void run
      .then((credential) => {
        setRows((current) =>
          (current ?? []).map((entry) =>
            entry.slug === slug ? mergeCredential(entry, credential) : entry,
          ),
        );
        setSaved(label);
      })
      .catch((why: unknown) => setError(String(why)));
  };

  const saveIdentity = () => {
    const change = identityChange(row, draft);
    if (Object.keys(change).length === 0) return;
    write('shell.network.saved', networkIdentity(server, token, slug, change));
  };

  const saveProfile = () => {
    const change = profileChange(row, draft);
    if (Object.keys(change).length === 0) return;
    write('shell.network.saved', networkProfile(server, token, slug, change));
  };

  const stateWord =
    knownState(row) === 'connected'
      ? tr('shell.network.connected')
      : knownState(row) === 'parked'
        ? tr('shell.network.parked')
        : (row?.connection_state ?? tr('shell.network.unknown'));

  const field = (id: NetworkField, label: Key) => (
    <label className="network-field" key={id}>
      <span>{tr(label)}</span>
      <input
        type="text"
        value={draft[id]}
        spellCheck={false}
        autoComplete="off"
        onChange={(event) => {
          const value = event.target.value;
          setSaved(null);
          setDraft((current) => ({ ...current, [id]: value }));
        }}
      />
    </label>
  );

  return (
    <div className="watch-lists">
      {networks.length > 1 && (
        <span className="settings-select">
          <select
            value={slug}
            onChange={(event) => setSlug(event.target.value)}
            aria-label={tr('shell.network.pick')}
          >
            {networks.map((network) => (
              <option key={network.slug} value={network.slug}>
                {network.slug}
              </option>
            ))}
          </select>
        </span>
      )}

      {row === null ? (
        <p className="settings-note">{tr('shell.pref.network.away')}</p>
      ) : (
        <>
          <p className="settings-note">
            {tr('shell.network.state', { state: stateWord })}
            {row.connection_state_reason ? ` — ${row.connection_state_reason}` : ''}
          </p>

          <div className="network-actions">
            <input
              type="text"
              className="network-reason"
              value={parkReason}
              spellCheck={false}
              placeholder={tr('shell.network.reason')}
              aria-label={tr('shell.network.reason')}
              onChange={(event) => setParkReason(event.target.value)}
            />
            <button
              type="button"
              className="perform-save"
              disabled={knownState(row) === 'connected'}
              onClick={() => write('shell.network.connecting', networkState(server, token, slug, 'connected'))}
            >
              {tr('shell.network.connect')}
            </button>
            <button
              type="button"
              className="perform-save"
              disabled={knownState(row) === 'parked'}
              onClick={() =>
                write(
                  'shell.network.parking',
                  networkState(
                    server,
                    token,
                    slug,
                    'parked',
                    parkReason === '' ? undefined : parkReason,
                  ),
                )
              }
            >
              {tr('shell.network.park')}
            </button>
          </div>

          <h4 className="network-title">{tr('shell.network.identity.title')}</h4>
          <div className="network-fields">
            {field('nick', 'shell.network.field.nick')}
            {field('ident', 'shell.network.field.ident')}
            {field('realname', 'shell.network.field.realname')}
          </div>
          <p className="settings-note">{tr('shell.network.identity.note')}</p>
          <div className="perform-actions">
            <button type="button" className="perform-save" onClick={saveIdentity}>
              {tr('shell.network.save')}
            </button>
            {saved === 'shell.network.saved' && (
              <span className="perform-saved">{tr('shell.network.saved')}</span>
            )}
          </div>

          <h4 className="network-title">{tr('shell.network.profile.title')}</h4>
          <div className="network-fields">
            {field('age', 'shell.network.field.age')}
            {field('gender', 'shell.network.field.gender')}
            {field('location', 'shell.network.field.location')}
            {field('languages', 'shell.network.field.languages')}
            {field('custom', 'shell.network.field.custom')}
          </div>
          <p className="settings-note">{tr('shell.network.profile.note')}</p>
          <div className="perform-actions">
            <button type="button" className="perform-save" onClick={saveProfile}>
              {tr('shell.network.save')}
            </button>
            {saved === 'shell.network.saved' && (
              <span className="perform-saved">{tr('shell.network.saved')}</span>
            )}
          </div>

          <label className="network-keep">
            <input
              type="checkbox"
              checked={row.keep_nick === true}
              onChange={(event) =>
                write(
                  'shell.network.saved',
                  networkKeepNick(server, token, slug, event.target.checked),
                )
              }
            />
            <span>
              {tr('shell.network.keep')}
              <span className="settings-note">{tr('shell.network.keep.note')}</span>
            </span>
          </label>
        </>
      )}

      {(saved === 'shell.network.connecting' || saved === 'shell.network.parking') && (
        <span className="perform-saved">{tr('shell.network.saved')}</span>
      )}

      {error !== null && (
        <p className="settings-error">{tr('shell.network.refused', { reason: error })}</p>
      )}
    </div>
  );
}
