import { useEffect, useRef, useState } from 'react';
import type { Theme } from '../theme';
import type { Identity } from '../types';
import { boot, login, probe } from '../api';
import { conversationsFromBoot } from '../boot';
import type { Conversation } from '../boot';
import { t, tc, useT } from '../i18n';
import { blamesAddress, explain, hostOf } from '../doorError';
import type { Locale } from '../i18n';
import {
  CheckIcon,
  EyeIcon,
  EyeOffIcon,
  GlobeIcon,
  InfoIcon,
  LockIcon,
  UsersIcon,
} from './Icons';
import { LanguagePicker } from './LanguagePicker';
import { ThemePicker } from './ThemePicker';

interface Props {
  initialServer: string;
  theme: Theme;
  onTheme: (theme: Theme) => void;
  locale: Locale;
  onLocale: (locale: Locale) => void;
  onDemo: () => void;
  onConnected: (
    identity: Identity,
    conversation: Conversation | null,
    note: string,
    token: string,
  ) => void;
}

type Credential = 'token' | 'password';

import { SUGGESTED_SERVERS } from '../servers';

/** The reveal button names the field it is about to unmask, not "the secret". */
type SecretLabel = 'door.passwordShow' | 'door.passwordHide' | 'door.tokenShow' | 'door.tokenHide';

function secretLabel(credential: Credential, revealed: boolean): SecretLabel {
  if (credential === 'token') return revealed ? 'door.tokenHide' : 'door.tokenShow';
  return revealed ? 'door.passwordHide' : 'door.passwordShow';
}

/**
 * The door. The server address is a first-class field because a grappa instance
 * lives wherever its operator put it — a LAN box, a VPS, localhost — and this
 * client assumes nothing about that.
 *
 * It also carries the language switch, because the first screen is where a
 * reader who cannot read the app needs to fix that, not four menus deep.
 */
export function Onboarding({
  initialServer,
  theme,
  onTheme,
  locale,
  onLocale,
  onDemo,
  onConnected,
}: Props) {
  const tr = useT();
  const [server, setServer] = useState(initialServer);
  // Nick and password first: the token is the rarer door, created by hand from
  // a browser, while every account has a nick and a password.
  const [credential, setCredential] = useState<Credential>('password');
  const [identifier, setIdentifier] = useState('');
  const [secret, setSecret] = useState('');
  // The secret is written once, blind, and then never again: being able to read
  // back what the keyboard actually produced is not a preference.
  const [revealed, setRevealed] = useState(false);
  const [probeResult, setProbeResult] = useState<string | null>(null);
  // The failure itself, not its sentence: a language switch has to re-translate
  // an error that is still on screen, and the address field needs to know
  // whether it is the one being blamed.
  const [problem, setProblem] = useState<unknown>(null);
  const [busy, setBusy] = useState<'probe' | 'connect' | null>(null);
  const serverInput = useRef<HTMLInputElement | null>(null);

  const addressBad = problem !== null && blamesAddress(problem);
  // `tr`, not `t`: the module-level language changes one render after this one,
  // and an error left on screen has to flip with the rest of the door.
  const error = problem === null ? null : explain(problem, server, tr);

  useEffect(() => {
    if (problem === null || !blamesAddress(problem)) return;
    // The dead name is in this field, and the reflex is to retype the nick:
    // the caret goes where the mistake is, with the text selected so the next
    // character replaces it.
    serverInput.current?.focus();
    serverInput.current?.select();
  }, [problem]);

  const normalise = (value: string) => value.trim().replace(/\/+$/, '');
  const ready = normalise(server).length > 0 && secret.length > 0;

  async function onProbe(target: string = server) {
    setBusy('probe');
    setProblem(null);
    setProbeResult(null);
    try {
      const info = await probe(normalise(target));
      setProbeResult(
        tr(info.push ? 'door.probeChipPush' : 'door.probeChip', {
          version: info.version,
          protocol: info.protocol,
          floor: info.floor,
          push: info.push ?? '',
        }),
      );
    } catch (failure) {
      setProblem(failure);
    } finally {
      setBusy(null);
    }
  }

  async function onConnect(event: React.FormEvent) {
    event.preventDefault();
    if (!ready) return;
    setBusy('connect');
    setProblem(null);
    try {
      const base = normalise(server);
      const info = await probe(base);
      const reply = await login(base, credential === 'token' ? identifier || 'token' : identifier, secret);
      let conversation: Conversation | null = null;
      let note = t('door.noteConnected', { server: base });
      try {
        conversation = conversationsFromBoot(await boot(base, reply.token));
        const subjectNick = reply.subject?.kind === 'user' ? reply.subject.name : undefined;
        note = t('door.noteBoot', {
          windows: tc('door.noteWindows', conversation.windows.length),
          rows: tc('door.noteRows', conversation.messages.length),
        });
        onConnected(
          {
            server: base,
            nick: conversation.nick ?? subjectNick ?? t('common.you'),
            version: info.version,
            protocol: info.protocol,
          },
          conversation,
          note,
          reply.token,
        );
        return;
      } catch {
        note = t('door.noteNoBoot');
      }
      onConnected(
        {
          server: base,
          nick: identifier || t('common.you'),
          version: info.version,
          protocol: info.protocol,
        },
        conversation,
        note,
        reply.token,
      );
    } catch (failure) {
      setProblem(failure);
    } finally {
      setBusy(null);
    }
  }

  return (
    <main className="door">
      <header className="door-top">
        <span className="door-mark">
          tazzina<span className="dot">.</span>
        </span>
        <div className="door-theme">
          <LanguagePicker locale={locale} onLocale={onLocale} />
          <ThemePicker theme={theme} onTheme={onTheme} />
        </div>
      </header>

      <section className="door-art" aria-hidden="true">
        <div className="cup">
          <span className="cup-handle" />
          <span className="cup-body" />
          <span className="cup-saucer" />
          <span className="steam steam-1" />
          <span className="steam steam-2" />
          <span className="steam steam-3" />
        </div>
        <p className="door-tagline">{tr('door.tagline')}</p>
        <ul className="door-points">
          <li>
            <LockIcon size={16} />
            <span>{tr('door.point.any')}</span>
          </li>
          <li>
            <UsersIcon size={16} />
            <span>{tr('door.point.stay')}</span>
          </li>
          <li>
            <GlobeIcon size={16} />
            <span>{tr('door.point.nets')}</span>
          </li>
        </ul>
      </section>

      <section className="door-card">
        <header className="door-head">
          <h1>
            {tr('door.title')}
            <span className="dot">.</span>
          </h1>
          <p>
            {tr('door.pitch.before')}
            <em>grappa</em>
            {tr('door.pitch.after')}
          </p>
        </header>

        <form className="door-form" onSubmit={onConnect}>
          <label className={`field ${addressBad ? 'is-invalid' : ''}`}>
            <span className="field-label">{tr('door.server')}</span>
            <div className="input-shell">
              <InfoIcon size={17} className="input-icon" />
              <input
                ref={serverInput}
                value={server}
                aria-invalid={addressBad || undefined}
                onChange={(event) => setServer(event.target.value)}
                placeholder="https://irc.example.org"
                spellCheck={false}
                autoComplete="off"
                inputMode="url"
              />
            </div>
            <small>
              {tr('door.serverHint.before')}
              <code>{tr('door.serverHintExample')}</code>
              {tr('door.serverHint.after')}
            </small>
          </label>

          <div className="door-row">
            <button
              type="button"
              className="btn btn-quiet"
              onClick={() => void onProbe()}
              disabled={busy !== null || normalise(server).length === 0}
            >
              {busy === 'probe' ? tr('door.probing') : tr('door.probe')}
            </button>
            {probeResult && (
              <span className="probe-chip">
                <CheckIcon size={14} />
                {probeResult}
              </span>
            )}
          </div>

          <p className="door-suggest">
            <span>{tr('door.suggest')}</span>
            {SUGGESTED_SERVERS.map((url) => (
              <button
                key={url}
                type="button"
                onClick={() => {
                  setServer(url);
                  void onProbe(url);
                }}
              >
                {hostOf(url)}
              </button>
            ))}
          </p>

          <div className="door-divider" role="separator" />

          <div className="segmented" role="tablist" aria-label={tr('door.credential')}>
            <button
              type="button"
              role="tab"
              aria-selected={credential === 'token'}
              className={credential === 'token' ? 'is-on' : ''}
              onClick={() => setCredential('token')}
            >
              {tr('door.token')}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={credential === 'password'}
              className={credential === 'password' ? 'is-on' : ''}
              onClick={() => setCredential('password')}
            >
              {tr('door.password')}
            </button>
          </div>

          {credential === 'password' && (
            <label className="field">
              <span className="field-label">{tr('door.identifier')}</span>
              <div className="input-shell">
                <input
                  value={identifier}
                  onChange={(event) => setIdentifier(event.target.value)}
                  placeholder={tr('door.identifierPlaceholder')}
                  autoComplete="username"
                  spellCheck={false}
                />
              </div>
            </label>
          )}

          <label className="field">
            <span className="field-label">
              {credential === 'token' ? tr('door.tokenLabel') : tr('door.passwordLabel')}
            </span>
            <div className="input-shell">
              <LockIcon size={17} className="input-icon" />
              <input
                type={revealed ? 'text' : 'password'}
                value={secret}
                onChange={(event) => setSecret(event.target.value)}
                placeholder={
                  credential === 'token' ? tr('door.tokenPlaceholder') : '••••••••••'
                }
                autoComplete="current-password"
                spellCheck={false}
              />
              <button
                type="button"
                className="input-reveal"
                aria-pressed={revealed}
                aria-label={tr(secretLabel(credential, revealed))}
                title={tr(secretLabel(credential, revealed))}
                // The pointer must not steal the caret from the field it is
                // about to unmask: the button acts, the reader keeps writing.
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => setRevealed((value) => !value)}
              >
                {revealed ? <EyeIcon size={17} /> : <EyeOffIcon size={17} />}
              </button>
            </div>
            {credential === 'token' && (
              <small>
                {tr('door.tokenHint.before')}
                <code>POST /me/client-tokens</code>
                {tr('door.tokenHint.after')}
              </small>
            )}
          </label>

          {error && (
            <div className="alert" role="alert">
              <p>{error.text}</p>
              {error.detail !== undefined && (
                <p className="alert-detail" title={error.detail}>
                  {error.detail}
                </p>
              )}
            </div>
          )}

          <div className="door-actions">
            <button type="submit" className="btn btn-primary" disabled={!ready || busy !== null}>
              {busy === 'connect' ? tr('door.connecting') : tr('door.connect')}
            </button>
          </div>

          <p className="door-foot">
            {tr('door.demoAsk')}{' '}
            <button type="button" className="btn btn-link" onClick={onDemo}>
              {tr('door.demo')}
            </button>
          </p>
        </form>
      </section>
    </main>
  );
}
