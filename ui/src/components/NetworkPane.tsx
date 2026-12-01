import { useCallback, useEffect, useRef, useState } from 'react';
import { useT } from '../i18n';
import {
  avatarDelete,
  avatarPut,
  networkIdentity,
  networkKeepNick,
  networkPassword,
  networkProfile,
  networkState,
  networks as fetchNetworks,
  nickSet,
  serverPass,
  sessionAttach,
} from '../api';
import type { Credential, NetworkRow } from '../api';
import { avatarFilename, fromDataUrl, IMAGE_MIMES } from '../avatar';
import type { NetworkRef } from '../boot';
import type { Key } from '../i18n';
import {
  applyKeepNick,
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
  /**
   * Called after `POST /session/networks` succeeds, so the app can ask `/boot`
   * again: the attach answers 204 and the new network exists only from the next
   * read. Absent means the pane is not wired into a session that can re-boot.
   */
  onAttached?: () => void;
  /**
   * The last `keep_nick_changed` the session heard. The pane reads its rows when
   * it opens, so without this a switch moved on another device would stay drawn
   * as it was until the page was left and re-opened — and the write here is
   * idempotent, so a stale box is one click away from undoing a real change.
   */
  keepNick?: { slug: string; keepNick: boolean };
  /**
   * `recover` (#581): ask Services to give the nick back. The rows arrive on the
   * user topic — `recover_progress` per step, then `recover_result` — and land in
   * the network's `$server`, which is where the connection's own news goes.
   */
  onRecover?: (slug: string) => void;
  /**
   * `oper`: the ircd's own OPER, one per network. Two fields, and neither is
   * ever drawn back: the verb carries the pair upstream once, and the ircd's
   * answer arrives as a `$server` numeric.
   */
  onOper?: (slug: string, name: string, password: string) => void;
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
export function NetworkPane({
  server,
  token,
  networks,
  onAttached,
  keepNick,
  onRecover,
  onOper,
}: Props) {
  const tr = useT();
  const [slug, setSlug] = useState(() => networks[0]?.slug ?? '');
  const [rows, setRows] = useState<NetworkRow[] | null>(null);
  const [draft, setDraft] = useState<NetworkDraft>(BLANK_DRAFT);
  const [parkReason, setParkReason] = useState('');
  /** The two secrets: write-only fields, never filled from a read. */
  const [password, setPassword] = useState('');
  const [secret, setSecret] = useState('');
  /** The O:line, typed where it is spent: never read back, never stored. */
  const [operName, setOperName] = useState('');
  const [operPassword, setOperPassword] = useState('');
  /** The slug of the network to attach: a name, not a URL — the server has it. */
  const [attachSlug, setAttachSlug] = useState('');
  /** Whether a server password exists — the only thing the server tells about it. */
  const [secretSet, setSecretSet] = useState(false);
  const [saved, setSaved] = useState<Key | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** The avatar picker: opened by the button, filled by the OS. */
  const fileInput = useRef<HTMLInputElement | null>(null);

  const row = rows?.find((entry) => entry.slug === slug) ?? null;

  const load = useCallback(() => {
    if (slug === '') return;
    void Promise.all([fetchNetworks(server, token), serverPass(server, token, slug)])
      .then(([answer, pass]) => {
        setRows(answer);
        setDraft(draftOf(answer.find((entry) => entry.slug === slug) ?? null));
        setSecretSet(pass.server_pass_set);
      })
      .catch((why: unknown) => setError(String(why)));
  }, [server, token, slug]);

  useEffect(() => {
    if (!keepNick) return;
    setRows((current) => (current === null ? null : applyKeepNick(current, keepNick)));
  }, [keepNick]);

  useEffect(() => {
    setError(null);
    setSaved(null);
    setDraft(BLANK_DRAFT);
    setPassword('');
    setSecret('');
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

  /**
   * `PUT …/password` — and an empty box is not a request: upstream, a blank
   * password is a 400 and never «clear it», and there is no read to clear to.
   */
  const savePassword = () => {
    if (password === '') return;
    setPassword('');
    write('shell.network.password.saved', networkPassword(server, token, slug, password));
  };

  /**
   * `POST …/nick` — the other nick write: the live session renames, nothing is
   * stored and nothing reconnects. The box's value is what goes out; the row is
   * left alone because the credential's nick has not changed.
   */
  const renameNow = () => {
    if (draft.nick === '') return;
    setError(null);
    setSaved(null);
    void nickSet(server, token, slug, draft.nick)
      .then(() => setSaved('shell.network.nick.saved'))
      .catch((why: unknown) => setError(String(why)));
  };

  /**
   * `POST /session/networks` — one more network on this identity.
   *
   * The answer is a 204: the attach happened, and the network exists from the
   * next `/boot`. So the pane asks the app for that read (`onAttached`) instead
   * of drawing a row it did not get, and says what it did: the windows arrive
   * with the re-boot, not with this click.
   */
  const attach = () => {
    const name = attachSlug.trim();
    if (name === '') return;
    setError(null);
    setSaved(null);
    void sessionAttach(server, token, name)
      .then(() => {
        setAttachSlug('');
        setSaved('shell.network.attach.saved');
        onAttached?.();
      })
      .catch((why: unknown) => setError(String(why)));
  };

  /** `PUT …/server_pass`: a value sets, `""` clears, and the answer is set-ness. */  const writeSecret = (value: string, label: Key) => {
    setError(null);
    setSaved(null);
    setSecret('');
    void serverPass(server, token, slug, value)
      .then((answer) => {
        setSecretSet(answer.server_pass_set);
        setSaved(label);
      })
      .catch((why: unknown) => setError(String(why)));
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
            <button
              type="button"
              className="perform-save"
              disabled={draft.nick === ''}
              onClick={renameNow}
            >
              {tr('shell.network.nick.now')}
            </button>
            {onRecover && (
              // A ghost holds the nick: this asks Services for it back, and the
              // steps it walks arrive in `$server` — the pane stays open, because
              // a recovery is a sequence, not a click that ends.
              <button
                type="button"
                className="perform-save"
                disabled={slug === ''}
                onClick={() => onRecover(slug)}
              >
                {tr('shell.network.recover')}
              </button>
            )}
            {saved === 'shell.network.saved' && (
              <span className="perform-saved">{tr('shell.network.saved')}</span>
            )}
            {saved === 'shell.network.nick.saved' && (
              <span className="perform-saved">{tr('shell.network.nick.saved')}</span>
            )}
          </div>
          <p className="settings-note">{tr('shell.network.nick.note')}</p>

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

          <h4 className="network-title">{tr('shell.network.avatar.title')}</h4>
          <div className="network-avatar">
            {row.avatar_url ? (
              <img className="network-avatar-image" src={row.avatar_url} alt={tr('shell.network.avatar.alt')} />
            ) : (
              <span className="settings-note">{tr('shell.network.avatar.none')}</span>
            )}
            <input
              ref={fileInput}
              type="file"
              accept={IMAGE_MIMES.join(',')}
              className="network-avatar-file"
              aria-label={tr('shell.network.avatar.pick')}
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (!file) return;
                const reader = new FileReader();
                reader.onload = () => {
                  const upload = fromDataUrl(String(reader.result ?? ''), avatarFilename(file.name));
                  if (upload === null) {
                    // The type never left the machine: the server would have
                    // answered 415, and this says which file and why.
                    setError(tr('shell.network.avatar.type', { name: file.name }));
                    return;
                  }
                  write('shell.network.avatar.saved', avatarPut(server, token, slug, upload));
                };
                reader.onerror = () => setError(tr('shell.network.avatar.read', { name: file.name }));
                reader.readAsDataURL(file);
              }}
            />
            {row.avatar_url && (
              <button
                type="button"
                className="perform-save"
                onClick={() => write('shell.network.avatar.removed', avatarDelete(server, token, slug))}
              >
                {tr('shell.network.avatar.clear')}
              </button>
            )}
          </div>
          <p className="settings-note">{tr('shell.network.avatar.note')}</p>

          <h4 className="network-title">{tr('shell.network.password.title')}</h4>
          <div className="network-fields">
            <label className="network-field">
              <span>{tr('shell.network.password.field')}</span>
              <input
                type="password"
                value={password}
                spellCheck={false}
                autoComplete="new-password"
                placeholder={tr('shell.network.password.placeholder')}
                aria-label={tr('shell.network.password.field')}
                onChange={(event) => setPassword(event.target.value)}
              />
            </label>
          </div>
          <p className="settings-note">{tr('shell.network.password.note')}</p>
          <div className="perform-actions">
            <button
              type="button"
              className="perform-save"
              disabled={password === ''}
              onClick={savePassword}
            >
              {tr('shell.network.password.save')}
            </button>
            {saved === 'shell.network.password.saved' && (
              <span className="perform-saved">{tr('shell.network.password.saved')}</span>
            )}
          </div>

          <h4 className="network-title">{tr('shell.network.server_pass.title')}</h4>
          <p className="settings-note">
            {tr(
              secretSet ? 'shell.network.server_pass.present' : 'shell.network.server_pass.absent',
            )}
          </p>
          <div className="network-fields">
            <label className="network-field">
              <span>{tr('shell.network.server_pass.field')}</span>
              <input
                type="password"
                value={secret}
                spellCheck={false}
                autoComplete="new-password"
                placeholder={tr('shell.network.server_pass.placeholder')}
                aria-label={tr('shell.network.server_pass.field')}
                onChange={(event) => setSecret(event.target.value)}
              />
            </label>
          </div>
          <p className="settings-note">{tr('shell.network.server_pass.note')}</p>
          <div className="perform-actions">
            <button
              type="button"
              className="perform-save"
              disabled={secret === ''}
              onClick={() => writeSecret(secret, 'shell.network.server_pass.saved')}
            >
              {tr('shell.network.server_pass.set')}
            </button>
            {secretSet && (
              <button
                type="button"
                className="perform-save"
                onClick={() => writeSecret('', 'shell.network.server_pass.cleared')}
              >
                {tr('shell.network.server_pass.clear')}
              </button>
            )}
            {(saved === 'shell.network.server_pass.saved' ||
              saved === 'shell.network.server_pass.cleared') && (
              <span className="perform-saved">{tr(saved)}</span>
            )}
          </div>
        </>
      )}

      {onOper && (
        <>
          <h4 className="network-title">{tr('shell.network.oper.title')}</h4>
          <p className="settings-note">{tr('shell.network.oper.note')}</p>
          <div className="network-fields">
            <label className="network-field">
              <span>{tr('shell.network.oper.name')}</span>
              <input
                value={operName}
                spellCheck={false}
                autoComplete="off"
                aria-label={tr('shell.network.oper.name')}
                onChange={(event) => setOperName(event.target.value)}
              />
            </label>
            <label className="network-field">
              <span>{tr('shell.network.oper.password')}</span>
              <input
                type="password"
                value={operPassword}
                spellCheck={false}
                autoComplete="new-password"
                aria-label={tr('shell.network.oper.password')}
                onChange={(event) => setOperPassword(event.target.value)}
              />
            </label>
          </div>
          <div className="perform-actions">
            <button
              type="button"
              className="perform-save"
              disabled={slug === '' || operName === '' || operPassword === ''}
              onClick={() => {
                onOper(slug, operName, operPassword);
                // The password leaves the screen the moment it leaves the app:
                // a field still holding it is one screenshot away from a leak.
                setOperPassword('');
              }}
            >
              {tr('shell.network.oper.send')}
            </button>
          </div>
        </>
      )}

      {/* A network that is not on this identity yet: the server holds the list,
          we only hold a name. It answers 204 and nothing else, so the pane asks
          for the re-boot instead of drawing a row it was not given. */}
      <h4 className="network-title">{tr('shell.network.attach.title')}</h4>
      <div className="network-fields">
        <label className="network-field">
          <span>{tr('shell.network.attach.field')}</span>
          <input
            type="text"
            value={attachSlug}
            spellCheck={false}
            autoComplete="off"
            placeholder={tr('shell.network.attach.placeholder')}
            aria-label={tr('shell.network.attach.field')}
            onChange={(event) => setAttachSlug(event.target.value)}
          />
        </label>
      </div>
      <p className="settings-note">{tr('shell.network.attach.note')}</p>
      <div className="perform-actions">
        <button
          type="button"
          className="perform-save"
          disabled={attachSlug.trim() === ''}
          onClick={attach}
        >
          {tr('shell.network.attach.submit')}
        </button>
        {saved === 'shell.network.attach.saved' && (
          <span className="perform-saved">{tr('shell.network.attach.saved')}</span>
        )}
      </div>

      {(saved === 'shell.network.connecting' || saved === 'shell.network.parking') && (
        <span className="perform-saved">{tr('shell.network.saved')}</span>
      )}

      {error !== null && (
        <p className="settings-error">{tr('shell.network.refused', { reason: error })}</p>
      )}
    </div>
  );
}
