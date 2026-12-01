import { useCallback, useEffect, useState } from 'react';
import { useT } from '../i18n';
import {
  clientTokenCreate,
  clientTokenDelete,
  clientTokens as fetchClientTokens,
  meTotp,
  shareTokenMint,
  totpConfirm,
  totpDisable,
  totpEnroll,
} from '../api';
import type { CredentialToken, TotpEnrollment, ShareLink } from '../api';

interface Props {
  server: string;
  token: string;
}

/**
 * The account's own credentials: the second factor, the tokens a client runs
 * with, and the link that hands this session to another device.
 *
 * All three ride the `:full_session` scope, which is a wall in front of a
 * **per-client token** and not in front of this shell, because this shell signs
 * in with a password and holds a session bearer (measured 2026-12-01: the same
 * call answers `200` for one and `403 client_token_scope` for the other). So the
 * pane says that once, at the top, instead of each row inventing a sentence, and
 * a `403` that does arrive is shown as what it is.
 *
 * The two secrets the server shows exactly once live here only as long as the
 * pane is open: a minted token and a list of recovery codes are drawn from local
 * state and never written down, because the whole point of «shown once» is that a
 * second copy is out of the server's hands.
 */
export function CredentialsPane({ server, token }: Props) {
  const tr = useT();
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [password, setPassword] = useState('');
  const [enrollment, setEnrollment] = useState<TotpEnrollment | null>(null);
  const [code, setCode] = useState('');
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [tokens, setTokens] = useState<CredentialToken[] | null>(null);
  const [label, setLabel] = useState('');
  const [minted, setMinted] = useState<{ label: string; token: string } | null>(null);
  const [share, setShare] = useState<ShareLink | null>(null);

  const fail = useCallback((why: unknown) => setError(String(why)), []);

  const loadStatus = useCallback(() => {
    void meTotp(server, token)
      .then((answer) => setEnabled(answer.enabled))
      .catch((why: unknown) => {
        setEnabled(null);
        fail(why);
      });
  }, [server, token, fail]);

  const loadTokens = useCallback(() => {
    void fetchClientTokens(server, token)
      .then((answer) => setTokens(answer.tokens ?? []))
      .catch((why: unknown) => {
        setTokens(null);
        fail(why);
      });
  }, [server, token, fail]);

  useEffect(() => {
    loadStatus();
    loadTokens();
  }, [loadStatus, loadTokens]);

  const startEnrollment = () => {
    setError(null);
    setRecoveryCodes(null);
    void totpEnroll(server, token, password)
      .then((answer) => {
        setEnrollment(answer);
        setPassword('');
      })
      .catch(fail);
  };

  const confirmEnrollment = () => {
    if (enrollment === null) return;
    setError(null);
    void totpConfirm(server, token, enrollment.enrollment_token, code)
      .then((answer) => {
        setRecoveryCodes(answer.recovery_codes ?? []);
        setEnrollment(null);
        setCode('');
        setEnabled(true);
      })
      .catch(fail);
  };

  const disarm = () => {
    setError(null);
    void totpDisable(server, token, password)
      .then((answer) => {
        setEnabled(answer.enabled);
        setPassword('');
        setRecoveryCodes(null);
      })
      .catch(fail);
  };

  const mint = () => {
    setError(null);
    void clientTokenCreate(server, token, label, password)
      .then((answer) => {
        setMinted({ label: answer.label, token: answer.token });
        setLabel('');
        setPassword('');
        loadTokens();
      })
      .catch(fail);
  };

  const revoke = (handle: string) => {
    setError(null);
    void clientTokenDelete(server, token, handle)
      .then(() => loadTokens())
      .catch(fail);
  };

  return (
    <div className="watch-lists">
      <p className="settings-note">{tr('shell.cred.note')}</p>
      {error !== null && <p className="settings-note settings-error">{error}</p>}

      <h4 className="network-title">{tr('shell.cred.totp.title')}</h4>
      <p className="settings-note">
        {enabled === null
          ? tr('shell.cred.totp.unknown')
          : enabled
            ? tr('shell.cred.totp.on')
            : tr('shell.cred.totp.off')}
      </p>
      {!enabled && enrollment === null && (
        <>
          <div className="watch-form">
            <input
              type="password"
              value={password}
              autoComplete="current-password"
              placeholder={tr('shell.cred.password')}
              aria-label={tr('shell.cred.password')}
              onChange={(event) => setPassword(event.target.value)}
            />
            <button type="button" disabled={password === ''} onClick={startEnrollment}>
              {tr('shell.cred.totp.start')}
            </button>
          </div>
          <p className="settings-note">{tr('shell.cred.totp.startNote')}</p>
        </>
      )}
      {enrollment !== null && (
        <>
          {/* The secret and the URI are what an authenticator needs; the URI is
              also what a QR code carries, and a desktop app has no camera. */}
          <p className="settings-note">{tr('shell.cred.totp.secret')}</p>
          <code className="cred-secret">{enrollment.secret}</code>
          <code className="cred-uri">{enrollment.provisioning_uri}</code>
          <div className="watch-form">
            <input
              value={code}
              inputMode="numeric"
              autoComplete="one-time-code"
              placeholder={tr('shell.cred.totp.code')}
              aria-label={tr('shell.cred.totp.code')}
              onChange={(event) => setCode(event.target.value)}
            />
            <button type="button" disabled={code === ''} onClick={confirmEnrollment}>
              {tr('shell.cred.totp.confirm')}
            </button>
          </div>
        </>
      )}
      {enabled === true && (
        <div className="watch-form">
          <input
            type="password"
            value={password}
            autoComplete="current-password"
            placeholder={tr('shell.cred.password')}
            aria-label={tr('shell.cred.password')}
            onChange={(event) => setPassword(event.target.value)}
          />
          <button type="button" disabled={password === ''} onClick={disarm}>
            {tr('shell.cred.totp.disable')}
          </button>
        </div>
      )}
      {recoveryCodes !== null && (
        <>
          {/* Once: the server will never answer these again, and neither will we. */}
          <p className="settings-note">{tr('shell.cred.totp.codes')}</p>
          <ul className="cred-codes">
            {recoveryCodes.map((one) => (
              <li key={one}>
                <code>{one}</code>
              </li>
            ))}
          </ul>
        </>
      )}

      <h4 className="network-title">{tr('shell.cred.tokens.title')}</h4>
      <p className="settings-note">{tr('shell.cred.tokens.note')}</p>
      {tokens === null ? null : tokens.length === 0 ? (
        <p className="settings-note">{tr('shell.cred.tokens.empty')}</p>
      ) : (
        <ul className="watch-rows">
          {tokens.map((row) => (
            <li key={row.handle} className="watch-row">
              <span className="truncate">
                {row.label}
                {/* The handle is the revocable half and the label is the human
                    one: both, because two tokens can share a label. */}
                <span className="cred-handle">{row.handle}</span>
              </span>
              <button type="button" onClick={() => revoke(row.handle)}>
                {tr('shell.cred.tokens.revoke')}
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="watch-form">
        <input
          value={label}
          placeholder={tr('shell.cred.tokens.label')}
          aria-label={tr('shell.cred.tokens.label')}
          onChange={(event) => setLabel(event.target.value)}
        />
        <input
          type="password"
          value={password}
          autoComplete="current-password"
          placeholder={tr('shell.cred.password')}
          aria-label={tr('shell.cred.password')}
          onChange={(event) => setPassword(event.target.value)}
        />
        <button type="button" disabled={label === '' || password === ''} onClick={mint}>
          {tr('shell.cred.tokens.create')}
        </button>
      </div>
      {minted !== null && (
        <>
          <p className="settings-note">{tr('shell.cred.tokens.once', { label: minted.label })}</p>
          <code className="cred-secret">{minted.token}</code>
        </>
      )}

      <h4 className="network-title">{tr('shell.cred.share.title')}</h4>
      <p className="settings-note">{tr('shell.cred.share.note')}</p>
      <div className="watch-form">
        <button
          type="button"
          onClick={() => {
            setError(null);
            void shareTokenMint(server, token)
              .then(setShare)
              .catch(fail);
          }}
        >
          {tr('shell.cred.share.mint')}
        </button>
      </div>
      {share !== null && (
        <>
          <p className="settings-note">{tr('shell.cred.share.expires', { when: share.expires_at })}</p>
          <code className="cred-secret">{share.token}</code>
        </>
      )}
    </div>
  );
}
