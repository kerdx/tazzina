import { useState } from 'react';
import type { Identity } from '../types';
import { boot, login, probe, windowsFromBoot } from '../api';
import type { GrappaWindow } from '../types';

interface Props {
  onConnected: (identity: Identity, windows: GrappaWindow[] | null, note: string) => void;
  onDemo: () => void;
  initialServer: string;
}

type Credential = 'token' | 'password';

/**
 * The door. The server URL is a first-class field because a grappa instance is
 * usually wherever its operator put it — a LAN box, a VPS, localhost — and
 * nothing about this client assumes otherwise.
 */
export function Onboarding({ onConnected, onDemo, initialServer }: Props) {
  const [server, setServer] = useState(initialServer);
  const [credential, setCredential] = useState<Credential>('token');
  const [identifier, setIdentifier] = useState('');
  const [secret, setSecret] = useState('');
  const [probeResult, setProbeResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'probe' | 'login' | null>(null);

  const normalise = (value: string) => value.trim().replace(/\/+$/, '');

  async function onProbe() {
    setBusy('probe');
    setError(null);
    setProbeResult(null);
    try {
      const info = await probe(normalise(server));
      setProbeResult(
        `grappa ${info.version} · protocollo ${info.protocol} (floor ${info.floor})${
          info.push ? ` · push ${info.push}` : ' · push assente'
        }`,
      );
    } catch (problem) {
      setError(explain(problem));
    } finally {
      setBusy(null);
    }
  }

  async function onConnect(event: React.FormEvent) {
    event.preventDefault();
    setBusy('login');
    setError(null);
    try {
      const base = normalise(server);
      const info = await probe(base);
      const who = credential === 'token' ? (identifier || 'token') : identifier;
      const reply = await login(base, who, secret);
      let windows: GrappaWindow[] | null = null;
      let note = `connesso a ${base}`;
      try {
        windows = windowsFromBoot(await boot(base, reply.token));
        if (!windows) {
          note =
            'connesso: questo server risponde, ma la forma di /boot non è ancora quella che disegno — sotto vedi la demo';
        }
      } catch {
        note = 'connesso, ma /boot non ha risposto: sotto vedi la demo';
      }
      onConnected(
        {
          server: base,
          nick: who,
          version: info.version,
          protocol: info.protocol,
        },
        windows,
        note,
      );
    } catch (problem) {
      setError(explain(problem));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="onboarding">
      <div className="onboarding-art" aria-hidden="true">
        <div className="cup">
          <span className="cup-handle" />
          <span className="cup-body" />
          <span className="cup-saucer" />
          <span className="steam s1" />
          <span className="steam s2" />
          <span className="steam s3" />
        </div>
      </div>

      <div className="onboarding-card">
        <h1 className="wordmark">
          tazzina<span className="dot">.</span>
        </h1>
        <p className="tagline">
          IRC a bolle, sempre connesso. Il tuo bouncer <em>grappa</em>, sul desktop.
        </p>

        <form onSubmit={onConnect} className="form">
          <label className="field">
            <span>Indirizzo del server</span>
            <input
              value={server}
              onChange={(event) => setServer(event.target.value)}
              placeholder="https://irc.example.org — oppure http://192.168.1.40:4000"
              spellCheck={false}
              autoComplete="off"
            />
            <small>
              Il tuo, dove l'hai messo: LAN, VPS, localhost. <code>http</code> va bene in casa.
            </small>
          </label>

          <button
            type="button"
            className="ghost"
            onClick={onProbe}
            disabled={busy !== null || server.trim().length === 0}
          >
            {busy === 'probe' ? 'Verifico…' : 'Verifica server'}
          </button>

          {probeResult && <div className="probe">{probeResult}</div>}

          <div className="segmented" role="tablist">
            <button
              type="button"
              aria-selected={credential === 'token'}
              className={credential === 'token' ? 'on' : ''}
              onClick={() => setCredential('token')}
            >
              Token per-client
            </button>
            <button
              type="button"
              aria-selected={credential === 'password'}
              className={credential === 'password' ? 'on' : ''}
              onClick={() => setCredential('password')}
            >
              Nick e password
            </button>
          </div>

          {credential === 'password' && (
            <label className="field">
              <span>Nick o email</span>
              <input
                value={identifier}
                onChange={(event) => setIdentifier(event.target.value)}
                placeholder="kerd"
                spellCheck={false}
                autoComplete="username"
              />
            </label>
          )}

          <label className="field">
            <span>{credential === 'token' ? 'Token (da /me/client-tokens)' : 'Password'}</span>
            <input
              type="password"
              value={secret}
              onChange={(event) => setSecret(event.target.value)}
              placeholder={credential === 'token' ? 'incolla il token' : '••••••••'}
              autoComplete="current-password"
            />
            {credential === 'token' && (
              <small>
                Si crea dal browser: <code>POST /me/client-tokens</code>. Non scade da fermo, e
                non può amministrare.
              </small>
            )}
          </label>

          {error && <div className="error">{error}</div>}

          <div className="actions">
            <button type="submit" className="primary" disabled={busy !== null}>
              {busy === 'login' ? 'Connetto…' : 'Connetti'}
            </button>
            <button type="button" className="link" onClick={onDemo}>
              Guarda la demo
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

function explain(problem: unknown): string {
  const text = problem instanceof Error ? problem.message : String(problem);
  if (/failed to fetch|networkerror|load failed/i.test(text)) {
    return `non riesco a raggiungere il server. Controlla l'indirizzo: da qui deve essere raggiungibile, e in LAN serve http://IP:PORTA. (${text})`;
  }
  if (/\b401\b|invalid_credentials/.test(text)) {
    return `credenziale rifiutata: il token è stato revocato, oppure non è un token per-client. (${text})`;
  }
  if (/\b403\b|client_token_scope/.test(text)) {
    return `questa operazione richiede una sessione browser: un token per-client non amministra. (${text})`;
  }
  return text;
}
