import { useState } from 'react';
import type { GrappaWindow, Identity } from '../types';
import { boot, login, probe, windowsFromBoot } from '../api';
import { CheckIcon, InfoIcon, LockIcon } from './Icons';

interface Props {
  initialServer: string;
  onDemo: () => void;
  onConnected: (identity: Identity, windows: GrappaWindow[] | null, note: string) => void;
}

type Credential = 'token' | 'password';

/**
 * The door. The server address is a first-class field because a grappa instance
 * lives wherever its operator put it — a LAN box, a VPS, localhost — and this
 * client assumes nothing about that.
 */
export function Onboarding({ initialServer, onDemo, onConnected }: Props) {
  const [server, setServer] = useState(initialServer);
  const [credential, setCredential] = useState<Credential>('token');
  const [identifier, setIdentifier] = useState('');
  const [secret, setSecret] = useState('');
  const [probeResult, setProbeResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'probe' | 'connect' | null>(null);

  const normalise = (value: string) => value.trim().replace(/\/+$/, '');
  const ready = normalise(server).length > 0 && secret.length > 0;

  async function onProbe() {
    setBusy('probe');
    setError(null);
    setProbeResult(null);
    try {
      const info = await probe(normalise(server));
      setProbeResult(
        `grappa ${info.version} · protocollo ${info.protocol} · floor ${info.floor}${
          info.push ? ` · push ${info.push}` : ''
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
    if (!ready) return;
    setBusy('connect');
    setError(null);
    try {
      const base = normalise(server);
      const info = await probe(base);
      const reply = await login(base, credential === 'token' ? identifier || 'token' : identifier, secret);
      let windows: GrappaWindow[] | null = null;
      let note = `connesso a ${base}`;
      try {
        windows = windowsFromBoot(await boot(base, reply.token));
        if (!windows) {
          note = 'Connesso: /boot risponde, ma la sua forma non è ancora quella che disegno.';
        }
      } catch {
        note = 'Connesso, ma /boot non ha risposto.';
      }
      onConnected(
        { server: base, nick: credential === 'token' ? identifier || 'token' : identifier, version: info.version, protocol: info.protocol },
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
    <main className="door">
      <section className="door-art" aria-hidden="true">
        <div className="cup">
          <span className="cup-handle" />
          <span className="cup-body" />
          <span className="cup-saucer" />
          <span className="steam steam-1" />
          <span className="steam steam-2" />
          <span className="steam steam-3" />
        </div>
        <div className="door-art-caption">
          <span className="wordmark-xl">
            tazzina<span className="dot">.</span>
          </span>
          <p>IRC a bolle, sempre connesso.</p>
        </div>
      </section>

      <section className="door-card">
        <header className="door-head">
          <h1>
            Accedi al tuo bouncer<span className="dot">.</span>
          </h1>
          <p>
            Un <em>grappa</em> self-hosted, dove l'hai messo tu. Nessun server di terzi in mezzo.
          </p>
        </header>

        <form className="door-form" onSubmit={onConnect}>
          <label className="field">
            <span className="field-label">Indirizzo del server</span>
            <div className="input-shell">
              <InfoIcon size={17} className="input-icon" />
              <input
                value={server}
                onChange={(event) => setServer(event.target.value)}
                placeholder="https://irc.example.org"
                spellCheck={false}
                autoComplete="off"
                inputMode="url"
              />
            </div>
            <small>
              In LAN va bene <code>http://IP:PORTA</code> — è il tuo, e il TLS lo decide la tua rete.
            </small>
          </label>

          <div className="door-row">
            <button
              type="button"
              className="btn btn-quiet"
              onClick={onProbe}
              disabled={busy !== null || normalise(server).length === 0}
            >
              {busy === 'probe' ? 'Verifico…' : 'Verifica server'}
            </button>
            {probeResult && (
              <span className="probe-chip">
                <CheckIcon size={14} />
                {probeResult}
              </span>
            )}
          </div>

          <div className="segmented" role="tablist" aria-label="Tipo di credenziale">
            <button
              type="button"
              role="tab"
              aria-selected={credential === 'token'}
              className={credential === 'token' ? 'is-on' : ''}
              onClick={() => setCredential('token')}
            >
              Token per-client
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={credential === 'password'}
              className={credential === 'password' ? 'is-on' : ''}
              onClick={() => setCredential('password')}
            >
              Nick e password
            </button>
          </div>

          {credential === 'password' && (
            <label className="field">
              <span className="field-label">Nick o email</span>
              <div className="input-shell">
                <input
                  value={identifier}
                  onChange={(event) => setIdentifier(event.target.value)}
                  placeholder="kerd"
                  autoComplete="username"
                  spellCheck={false}
                />
              </div>
            </label>
          )}

          <label className="field">
            <span className="field-label">
              {credential === 'token' ? 'Token' : 'Password'}
            </span>
            <div className="input-shell">
              <LockIcon size={17} className="input-icon" />
              <input
                type="password"
                value={secret}
                onChange={(event) => setSecret(event.target.value)}
                placeholder={credential === 'token' ? 'incolla il token' : '••••••••••'}
                autoComplete="current-password"
              />
            </div>
            {credential === 'token' && (
              <small>
                Si crea dal browser con <code>POST /me/client-tokens</code>. Non scade da fermo e
                non può amministrare.
              </small>
            )}
          </label>

          {error && (
            <div className="alert" role="alert">
              {error}
            </div>
          )}

          <div className="door-actions">
            <button type="submit" className="btn btn-primary" disabled={!ready || busy !== null}>
              {busy === 'connect' ? 'Connetto…' : 'Connetti'}
            </button>
            <button type="button" className="btn btn-link" onClick={onDemo}>
              Guarda la demo
            </button>
          </div>
        </form>
      </section>
    </main>
  );
}

function explain(problem: unknown): string {
  const text = problem instanceof Error ? problem.message : String(problem);
  if (/failed to fetch|networkerror|load failed|error sending request/i.test(text)) {
    return `Non raggiungo il server. Controlla l'indirizzo: da qui dev'essere raggiungibile, e in LAN serve http://IP:PORTA. (${text})`;
  }
  if (/\b401\b|invalid_credentials/.test(text)) {
    return `Credenziale rifiutata: il token è stato revocato, o non è un token per-client. (${text})`;
  }
  if (/\b403\b|client_token_scope/.test(text)) {
    return `Questa operazione richiede una sessione browser: un token per-client non amministra. (${text})`;
  }
  return text;
}
