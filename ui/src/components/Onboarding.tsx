import { useEffect, useRef, useState } from 'react';
import type { Theme } from '../theme';
import type { Display } from '../settings';
import type { Identity } from '../types';
import {
  boot,
  login,
  me,
  passkeyOptions,
  passkeyRecover,
  passkeySecondFactor,
  passkeyVerify,
  probe,
  shareConsume,
  totpVerify,
} from '../api';
import type { LoginReply } from '../api';
import { passkeysAvailable, runCeremony } from '../passkeys';
import type { PasskeyOptionsWire } from '../passkeys';
import { conversationFrom } from '../boot';
import { signIn } from '../signin';
import { tokenOfLink } from '../share';
import { topicUserOf } from '../identity';
import type { Conversation } from '../boot';
import { t, tc, useT } from '../i18n';
import { modLabel } from '../keys';
import { blamesAddress, explain, hostOf, isCredentialRefusal, PROBE_SECONDS } from '../doorError';
import type { Locale } from '../i18n';
import {
  CheckIcon,
  EyeIcon,
  EyeOffIcon,
  GlobeIcon,
  LockIcon,
  SlidersIcon,
} from './Icons';
import { LanguagePicker } from './LanguagePicker';
import { ThemePicker } from './ThemePicker';
import cup from '../assets/tazzina.png';

interface Props {
  initialServer: string;
  theme: Theme;
  onTheme: (theme: Theme) => void;
  display: Display;
  onDisplay: (display: Display) => void;
  locale: Locale;
  onLocale: (locale: Locale) => void;
  onConnected: (
    identity: Identity,
    conversation: Conversation | null,
    note: string,
    token: string,
  ) => void;
}

type Credential = 'token' | 'password';

/** The two doors, in the order the segmented control draws them. */
const CREDENTIALS: Credential[] = ['token', 'password'];

import { ServerMenu } from './ServerMenu';
import { SettingsSheet } from './SettingsSheet';
import { addServer as keepServer } from '../serverBook';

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
  display,
  onDisplay,
  locale,
  onLocale,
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
  // A guest is a blank password, and it is a choice rather than an accident: a
  // reader who forgot to type one gets a caret, not a temporary nick.
  const [guest, setGuest] = useState(false);
  // An ephemeral session: the server deletes it, history and all, when this
  // client goes away (`incognito` in the login body).
  const [incognito, setIncognito] = useState(false);
  // The answer, not its sentence: the chip has to flip language with the door.
  const [probeResult, setProbeResult] = useState<{ version: string; protocol: number } | null>(null);
  // Which address the chip on screen describes: an answer about another address
  // is not shown next to this one, and the same address is not asked twice.
  const [probed, setProbed] = useState<string | null>(null);
  // The failure itself, not its sentence: a language switch has to re-translate
  // an error that is still on screen, and the address field needs to know
  // whether it is the one being blamed.
  const [problem, setProblem] = useState<unknown>(null);
  // A failure of the address check and a failure of the login are the same kind
  // of news but not the same news: only the second one has the right to move
  // the caret back into the address field.
  const [problemFrom, setProblemFrom] = useState<'probe' | 'connect' | null>(null);
  // Two jobs, two flags: checking the address and signing in overlap every time
  // somebody types an address and presses Connect without leaving the field
  // first, and one shared flag made the second job wait on the first.
  const [probing, setProbing] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  // The field that stopped the login, named while it is still empty: a caret
  // that jumps is the right ending, but silence is not an answer.
  const [missing, setMissing] = useState<
    'address' | 'identifier' | 'secret' | 'code' | 'link' | 'recovery' | null
  >(null);
  const [connecting, setConnecting] = useState(false);
  // A TOTP account: the login answered 202 with a challenge, and the door is
  // now asking the second question. Null means the credential step is showing.
  const [challenge, setChallenge] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [verifying, setVerifying] = useState(false);
  // A passkey account: the second question is asked to the device, not typed. The
  // door offers «Accedi con una passkey» only where a ceremony can run at all, and
  // the recovery code is the way back in when the authenticator is gone — the one
  // field on this screen whose value is spent by pressing the button.
  const [recovering, setRecovering] = useState(false);
  const [recovery, setRecovery] = useState('');
  // A share link: the second way in that is not a credential of your own. The
  // token travels in the URL's **fragment** (`share_token_controller.ex` says
  // why: a fragment is the one part a browser never sends), so what the reader
  // pastes is the whole link and `tokenOfLink` takes it apart here.
  const [link, setLink] = useState('');
  const serverInput = useRef<HTMLInputElement | null>(null);
  // The probe in flight, so the reader can stop it; and two flags it needs to
  // tell a timeout from a cancellation when the rejection arrives.
  const probeAbort = useRef<AbortController | null>(null);
  const probeTimedOut = useRef(false);
  const cancelled = useRef(false);
  // The sign-in is the longer job of the two and the one a reader is most
  // likely to want to stop, so it carries the same deadline and the same way
  // out as the address check rather than a promise nobody keeps.
  const connectAbort = useRef<AbortController | null>(null);
  const connectTimedOut = useRef(false);
  const connectCancelled = useRef(false);
  const identifierInput = useRef<HTMLInputElement | null>(null);
  const secretInput = useRef<HTMLInputElement | null>(null);
  const codeInput = useRef<HTMLInputElement | null>(null);
  const recoveryInput = useRef<HTMLInputElement | null>(null);

  const normalise = (value: string) => value.trim().replace(/\/+$/, '');
  // A failure the door cannot name still came from the address it just asked:
  // the probe is the only thing that runs before a credential exists, so that
  // field takes the blame and the address that never answered is visible as
  // wrong instead of the reader retyping the nick.
  const addressBad = problem !== null && (problemFrom === 'probe' || blamesAddress(problem));
  const addressMissing = missing === 'address' && normalise(server).length === 0;
  const identifierMissing = missing === 'identifier' && identifier.length === 0;
  const secretMissing = missing === 'secret' && secret.length === 0;
  const codeMissing = missing === 'code' && code.length === 0;
  const recoveryMissing = missing === 'recovery' && recovery.trim().length === 0;
  const linkMissing = missing === 'link' && tokenOfLink(link) === '';
  const missingText = addressMissing
    ? tr('door.missingAddress')
    : identifierMissing
      ? tr('door.missingIdentifier')
      : secretMissing
        ? tr(credential === 'token' ? 'door.missingToken' : 'door.missingSecret')
        : codeMissing
          ? tr('door.totpMissing')
          : recoveryMissing
            ? tr('door.passkeyRecoveryMissing')
          : linkMissing
            ? tr('door.missingLink')
            : null;
  // The complaint about an empty field is printed under that field, where the
  // reader is looking, instead of in a box above the button that sent it: at
  // 1180×780 the two were 370px apart with a divider and a folded section in
  // between, and the box also made the card scroll. `role="status"` because the
  // caret jumps into the field: the sentence says why it moved.
  const missingNote = (flag: boolean) =>
    flag && missingText !== null ? (
      <small className="field-missing" role="status">
        {missingText}
      </small>
    ) : null;
  // `tr`, not `t`: the module-level language changes one render after this one,
  // and an error left on screen has to flip with the rest of the door.
  const secretBad = problemFrom === 'connect' && problem !== null && isCredentialRefusal(problem);
  const error =
    problem === null
      ? null
      : explain(problem, server, tr, credential === 'token' ? 'token' : 'password');

  useEffect(() => {
    if (!secretBad) return;
    // Not selected: a password is retyped from the start anyway, and selecting
    // it would hide how many characters the reader just replaced.
    secretInput.current?.focus();
  }, [secretBad]);

  useEffect(() => {
    if (problemFrom !== 'connect' || problem === null || !blamesAddress(problem)) return;
    // The dead name is in this field, and the reflex is to retype the nick:
    // the caret goes where the mistake is, with the text selected so the next
    // character replaces it.
    serverInput.current?.focus();
    serverInput.current?.select();
  }, [problem, problemFrom]);

  // Anything with a dot, a colon or a slash is meant as an address; a word being
  // typed is not, and the door must not check «h» the moment it is left.
  const looksLikeAddress = (value: string) => /[.:/]/.test(value) && value.length >= 8;

  /** The field a good address is worth: the one the reader was about to type. */
  function advanceFromAddress() {
    (credential === 'password' ? identifierInput : secretInput).current?.focus();
  }

  // The address check is a line of text, not a button: an address proves itself
  // when the field is left, and `quiet` is for the first render, where a
  // pre-filled address must not shout before anyone has typed.
  //
  // `advance` is Enter: a reader who typed an address and pressed it is done
  // with that field, and the address that already answered needs no second
  // question — the caret moves either way.
  async function checkAddress(target: string, quiet = false, advance = false) {
    const base = normalise(target);
    if (probing || connecting || !looksLikeAddress(base)) return;
    if (base === probed) {
      if (advance && !addressBad) advanceFromAddress();
      return;
    }
    // The old verdict goes before the question is asked: a green line about the
    // server you just left is worse than no line at all.
    setProbeResult(null);
    setProbing(true);
    if (!quiet) setProblem(null);
    // The question gets a deadline: an address that never answers is news, and
    // «Verifico…» forever is not an answer. The controller also gives the
    // reader a way out of the wait.
    const controller = new AbortController();
    probeAbort.current = controller;
    const deadline = setTimeout(() => {
      controller.abort();
      probeTimedOut.current = true;
    }, PROBE_SECONDS * 1000);
    try {
      const info = await probe(base, controller.signal);
      setProbeResult({ version: info.version, protocol: info.protocol });
      setProbed(base);
      if (advance) advanceFromAddress();
    } catch (failure) {
      setProbeResult(null);
      setProbed(null);
      // A cancelled probe is the reader's own doing: it clears the line and
      // blames nobody.
      if (!quiet && !cancelled.current) {
        setProblem(probeTimedOut.current ? new Error(`timeout after ${PROBE_SECONDS}s`) : failure);
        setProblemFrom('probe');
      }
    } finally {
      clearTimeout(deadline);
      probeTimedOut.current = false;
      cancelled.current = false;
      if (probeAbort.current === controller) probeAbort.current = null;
      setProbing(false);
    }
  }

  /** The reader changes their mind about an address they no longer want asked. */
  function cancelProbe() {
    cancelled.current = true;
    probeAbort.current?.abort();
  }

  /** The same, for a sign-in: eight seconds of nothing is already too long. */
  function cancelConnect() {
    connectCancelled.current = true;
    connectAbort.current?.abort();
  }

  // Once, on the address the door was opened with: a live instance answers with
  // its version before the reader has touched anything, which is the cheapest
  // proof that the address is the right one.
  const askedOnOpen = useRef(false);
  useEffect(() => {
    if (askedOnOpen.current) return;
    askedOnOpen.current = true;
    void checkAddress(initialServer, true);
  });

  /** Picking a saved server is typing its address, and nothing more. */
  function pickServer(url: string) {
    setServer(url);
    void checkAddress(url);
  }

  /**
   * Why a ceremony did not happen, in words a reader can act on.
   *
   * `runCeremony` throws two sentinels on purpose — `passkey_unsupported` (no
   * `navigator.credentials`: an origin without a secure context) and
   * `passkey_wrong_origin` (the server's RP ID is not a suffix of this page's
   * host) — because both are this deployment's limit, not the reader's mistake.
   * Everything else from the server lands on one sentence: a passkey refusal is a
   * `401 invalid_two_factor`, the same atom a wrong TOTP code uses, and «il codice
   * è sbagliato» is the wrong sentence for a device that simply had no passkey.
   */
  function ceremonyProblem(failure: unknown, base: string): Error {
    const raw = failure instanceof Error ? failure.message : String(failure);
    const host = hostOf(base);
    if (raw === 'passkey_unsupported') return new Error(tr('door.errorPasskeyUnsupported'));
    if (raw === 'passkey_wrong_origin') return new Error(tr('door.errorPasskeyOrigin', { host }));
    return new Error(tr('door.errorPasskey', { host }));
  }

  /**
   * Run the ceremony the server just asked for and redeem the assertion.
   *
   * The options ⇄ credential translation is `passkeys.ts`'s job — pure, and tested
   * against the two shapes — so what is here is the door's manners: a dismissed
   * sheet is not an error and reports nothing, while a real failure becomes a
   * sentence instead of a `SecurityError`.
   */
  async function ceremony(
    base: string,
    options: PasskeyOptionsWire,
    secondFactor: boolean,
    signal?: AbortSignal,
  ): Promise<LoginReply | null> {
    let assertion;
    try {
      assertion = await runCeremony(options);
    } catch (failure) {
      throw ceremonyProblem(failure, base);
    }
    if (assertion === null) return null;
    return secondFactor
      ? passkeySecondFactor(base, assertion, signal)
      : passkeyVerify(base, assertion, signal);
  }

  async function onConnect(event: React.FormEvent) {
    event.preventDefault();
    if (connecting) return;
    // The button stays the colour it will be when it works: pressing it with a
    // field still empty is not an error, it is a jump to the field that is
    // missing — a greyed slab is a worse answer than a caret in the right place.
    if (normalise(server).length === 0) {
      setMissing('address');
      serverInput.current?.focus();
      return;
    }
    if (credential === 'password' && identifier.length === 0) {
      setMissing('identifier');
      identifierInput.current?.focus();
      return;
    }
    // A guest has no secret to type; every other way in needs one.
    if (secret.length === 0 && !(credential === 'password' && guest)) {
      setMissing('secret');
      secretInput.current?.focus();
      return;
    }
    setMissing(null);
    // The sign-in asks the same address again, so a check still in flight is
    // superseded: two «sto aspettando» lines at once say the screen is unsure
    // of itself, and the second answer is the one that matters.
    if (probing) cancelProbe();
    setConnecting(true);
    setProblem(null);
    const controller = new AbortController();
    connectAbort.current = controller;
    const deadline = setTimeout(() => {
      controller.abort();
      connectTimedOut.current = true;
    }, PROBE_SECONDS * 1000);
    try {
      const base = normalise(server);
      const info = await probe(base, controller.signal);
      const sent = signIn({ credential, identifier, secret, guest, incognito });
      const step = await login(
        base,
        sent.identifier,
        sent.password,
        controller.signal,
        sent.incognito,
      );
      if (step.kind === 'totp') {
        // A TOTP account is a second question, not a refusal: the door asks
        // for the code instead of reporting an error nobody can act on.
        keepServer(base);
        setChallenge(step.challengeToken);
        setCode('');
        setMissing(null);
        setProblem(null);
        return;
      }
      if (step.kind === 'passkey') {
        // The same 202, with options instead of a challenge token: the second
        // factor is the device. The password was right, so the ceremony runs
        // straight away — one more tap on a button the reader just pressed would
        // be asking twice.
        keepServer(base);
        setMissing(null);
        setProblem(null);
        const reply = await ceremony(base, step.options, true, controller.signal);
        if (reply !== null) await enterWith(reply, info, base);
        return;
      }
      await enterWith(step.reply, info, base);
    } catch (failure) {
      // A cancelled sign-in is the reader's own doing: it clears the wait and
      // blames nobody, exactly like the address check.
      if (!connectCancelled.current) {
        setProblem(
          connectTimedOut.current ? new Error(`timeout after ${PROBE_SECONDS}s`) : failure,
        );
        setProblemFrom('connect');
      }
    } finally {
      clearTimeout(deadline);
      connectTimedOut.current = false;
      connectCancelled.current = false;
      if (connectAbort.current === controller) connectAbort.current = null;
      setConnecting(false);
    }
  }

  /**
   * A share link, redeemed.
   *
   * It is a login without the questions: the link was minted by a session that
   * had already cleared whatever second factor the identity carries, so there is
   * no TOTP step here and the answer is the same envelope `login` gives — which
   * is why it goes through the same `enterWith`. One shot: a link that has
   * already been redeemed answers `410 share_token_consumed`, and the door shows
   * the server's words rather than a login form that would ask for a password
   * the reader does not have.
   */
  async function onShareLink() {
    if (connecting) return;
    if (normalise(server).length === 0) {
      setMissing('address');
      serverInput.current?.focus();
      return;
    }
    const token = tokenOfLink(link);
    if (token === '') {
      setMissing('link');
      return;
    }
    setMissing(null);
    setProblem(null);
    setConnecting(true);
    try {
      const base = normalise(server);
      const info = await probe(base);
      const reply = await shareConsume(base, token);
      setLink('');
      await enterWith(reply, info, base);
    } catch (failure) {
      setProblem(failure);
      setProblemFrom('connect');
    } finally {
      setConnecting(false);
    }
  }

  /** Everything that happens once a token exists: remember the address, boot, enter. */
  /**
   * «Accedi con una passkey» — the passwordless way in, two requests and no
   * password: the options for this identifier, then whatever the device signs.
   *
   * Offered only where `passkeysAvailable()` is true, and the button says nothing
   * about whether *this* account has one: the server answers every other
   * identifier with the same refusal a wrong password gets, deliberately, and a
   * client that turned that into a hint would be giving away what the server
   * spent a comment hiding.
   */
  async function onPasskeySignIn() {
    if (connecting || verifying) return;
    const base = normalise(server);
    if (base.length === 0) {
      setMissing('address');
      serverInput.current?.focus();
      return;
    }
    if (identifier.length === 0) {
      setMissing('identifier');
      identifierInput.current?.focus();
      return;
    }
    setMissing(null);
    setConnecting(true);
    setProblem(null);
    try {
      const info = await probe(base);
      const options = await passkeyOptions(base, identifier);
      const reply = await ceremony(base, options, false);
      if (reply !== null) await enterWith(reply, info, base);
    } catch (failure) {
      setProblem(ceremonyProblem(failure, base));
      setProblemFrom('connect');
    } finally {
      setConnecting(false);
    }
  }

  /**
   * A lost authenticator, redeemed with a recovery code.
   *
   * The code is **spent by use** (`Accounts.consume_recovery_code/2`), so a typo
   * costs one: the note under the field says so before the reader commits, not
   * after. A refusal here is a 401 `invalid_two_factor` — the same atom as a wrong
   * code — and gets its own sentence rather than the TOTP one.
   */
  async function onRecover(event: React.FormEvent) {
    event.preventDefault();
    if (connecting) return;
    const base = normalise(server);
    if (base.length === 0) {
      setMissing('address');
      serverInput.current?.focus();
      return;
    }
    if (identifier.length === 0) {
      setMissing('identifier');
      identifierInput.current?.focus();
      return;
    }
    const code = recovery.replace(/\s+/g, '');
    if (code.length === 0) {
      setMissing('recovery');
      recoveryInput.current?.focus();
      return;
    }
    setMissing(null);
    setConnecting(true);
    setProblem(null);
    try {
      const info = await probe(base);
      const reply = await passkeyRecover(base, identifier, code);
      await enterWith(reply, info, base);
    } catch {
      setProblem(new Error(tr('door.errorPasskeyRecovery')));
      setProblemFrom('connect');
    } finally {
      setConnecting(false);
    }
  }

  async function enterWith(
    reply: LoginReply,
    info: { version: string; protocol: number },
    base: string,
  ) {
    // An address that answered is an address worth keeping, even if the
    // reader never saved it: the list is what they have been to.
    keepServer(base);
    let conversation: Conversation | null = null;
    let note = t('door.noteConnected', { server: base });
    // The socket's topics name the account, and the account's name is in the
    // login subject — `/me` says the same. The nick `/boot` reports is the
    // one a network shows, and a topic built with it is refused.
    let topicUser = topicUserOf(reply.subject);
    if (topicUser === null) {
      try {
        topicUser = topicUserOf(await me(base, reply.token));
      } catch {
        topicUser = null;
      }
    }
    try {
      conversation = conversationFrom(await boot(base, reply.token));
      const subjectNick = reply.subject?.kind === 'user' ? reply.subject.name : undefined;
      note = t('door.noteBoot', {
        windows: tc('door.noteWindows', conversation.windows.length),
        rows: tc('door.noteRows', conversation.messages.length),
      });
      onConnected(
        {
          server: base,
          nick: conversation.nick ?? subjectNick ?? t('common.you'),
          topicUser: topicUser ?? identifier,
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
        topicUser: topicUser ?? identifier,
        version: info.version,
        protocol: info.protocol,
      },
      conversation,
      note,
      reply.token,
    );
  }

  /**
   * The second factor. A wrong code is a 401 `invalid_two_factor` and burns
   * the challenge it was answered against (measured on the local bouncer), so
   * a failure asks for a fresh one before the reader tries again.
   */
  async function onVerifyCode(event: React.FormEvent) {
    event.preventDefault();
    if (verifying || challenge === null) return;
    const digits = code.replace(/\D/g, '');
    if (digits.length === 0) {
      setMissing('code');
      codeInput.current?.focus();
      return;
    }
    setMissing(null);
    setVerifying(true);
    setProblem(null);
    const base = normalise(server);
    try {
      const reply = await totpVerify(base, challenge, digits);
      await enterWith(reply, probeResult ?? { version: '', protocol: 0 }, base);
    } catch (failure) {
      setProblem(failure);
      setProblemFrom('connect');
      try {
        const step = await login(
          base,
          credential === 'token' ? identifier || 'token' : identifier,
          secret,
        );
        if (step.kind === 'totp') setChallenge(step.challengeToken);
      } catch {
        // The original failure stays on screen: the refresh is best-effort.
      }
    } finally {
      setVerifying(false);
    }
  }

  // The caret starts where the typing does, and the window does not follow it:
  // `autoFocus` on the nick scrolled the door past its own title at 200% zoom,
  // and the first thing a reader saw was «Ho un link di condivisione».
  useEffect(() => {
    identifierInput.current?.focus({ preventScroll: true });
  }, []);

  // The code field takes the caret when the second question appears.
  useEffect(() => {
    if (challenge === null) return;
    codeInput.current?.focus();
  }, [challenge]);

  // One block, two homes: an address that does not answer is news next to the
  // address, a refused credential is news next to the button that sent it.
  const alert = error && (
    <div className="alert" role="alert">
      <p>{error.text}</p>
      {error.detail !== undefined && (
        <details className="alert-details">
          <summary>{tr('door.details')}</summary>
          <p className="alert-detail">{error.detail}</p>
        </details>
      )}
    </div>
  );

  return (
    <main className="door">

      <div className="door-panels">
        <section className="door-art">
          {/* The program's own icon, not a drawing of one: the door and the dock
              show the same cup, and neither can drift from the other. */}
          <img className="door-icon" src={cup} alt="" width={72} height={72} />
          <p className="door-tagline">{tr('door.tagline')}</p>
          <p className="door-lead">
            {tr('door.pitch.before')}
            <em>grappa</em>
            {tr('door.pitch.after')}
          </p>
          {/* The two claims, said the way the product says everything else: as a
              conversation. Same sentences, one incoming and one outgoing, drawn with
              the thread's own bubble — so the first thing a reader sees on the door
              is the thing they are being sold, in the shape it will arrive in. */}
          <div className="door-say">
            <p className="door-bubble">{tr('door.point.stay')}</p>
            <p className="door-bubble is-out">{tr('door.point.nets')}</p>
          </div>
        </section>

        <div className="door-side">
          <section className="door-card">
            <header className="door-head">
              <h1>
                {tr('door.title')}
                <span className="dot">.</span>
              </h1>
            </header>

            <form
              className="door-form"
              onSubmit={(event) => {
                if (recovering) void onRecover(event);
                else if (challenge === null) void onConnect(event);
                else void onVerifyCode(event);
              }}
              aria-busy={connecting || verifying || undefined}
            >
              <label className={`field ${addressBad || addressMissing ? 'is-invalid' : ''}`}>
                <span className="field-label">{tr('door.server')}</span>
                <div className="input-shell">
                  <GlobeIcon size={17} className="input-icon" />
                  <input
                    ref={serverInput}
                    id="door-server"
                    value={server}
                    aria-describedby="door-server-note"
                    aria-invalid={addressBad || addressMissing || undefined}
                    onChange={(event) => {
                      setServer(event.target.value);
                      // A new address is not the address the line below answered
                      // for, and an error about the old one is no longer news.
                      setProbeResult(null);
                      setProbed(null);
                      setMissing(null);
                      if (problemFrom === 'probe' || addressBad) {
                        setProblem(null);
                        setProblemFrom(null);
                      }
                    }}
                    // Checked when the field is left, never per keystroke: a request
                    // per character would hammer a server we are not logged into.
                    onBlur={() => void checkAddress(server)}
                    onKeyDown={(event) => {
                      if (event.key !== 'Enter') return;
                      // Not the form's submit: an address is settled before the
                      // credential is typed, and Enter here means «done with this».
                      event.preventDefault();
                      void checkAddress(server, false, true);
                    }}
                    placeholder="https://irc.example.org"
                    spellCheck={false}
                    autoComplete="off"
                    inputMode="url"
                  />
                  <ServerMenu current={server} onSelect={pickServer} />
                </div>
                {addressMissing ? (
                  missingNote(addressMissing)
                ) : probeResult !== null && !addressBad ? (
                  // `role="status"`: the one good news of this screen has to be
                  // announced, not only drawn.
                  <small className="probe-chip" role="status" id="door-server-note">
                    <CheckIcon size={14} />
                    {tr('door.probeChip', probeResult)}
                  </small>
                ) : probing ? (
                  <small className="probe-wait" role="status" id="door-server-note">
                    {tr('door.probing')}
                    <button type="button" className="probe-cancel" onClick={cancelProbe}>
                      {tr('door.probeCancel')}
                    </button>
                  </small>
                ) : (
                  <small id="door-server-note">
                    {tr('door.serverHint.before')}
                    <code>{tr('door.serverHintExample')}</code>
                    {tr('door.serverHint.after')}
                  </small>
                )}
              </label>

              {addressBad && alert}

              <div className="door-divider" role="separator" />

              {/* The other way in: not a credential of your own, a link someone
                  sent. It stays folded — a reader with a password should not have
                  to read past a second door — and the token it carries comes out
                  of the URL's fragment, so the field asks for the whole link. */}
              <details className="door-share">
                <summary>{tr('door.shareSummary')}</summary>
                <label className={`field ${linkMissing ? 'is-invalid' : ''}`}>
                  <span className="field-label">{tr('door.shareLink')}</span>
                  <div className="input-shell">
                    <GlobeIcon size={17} className="input-icon" />
                    <input
                      id="door-share"
                      value={link}
                      aria-invalid={linkMissing || undefined}
                      onChange={(event) => {
                        setLink(event.target.value);
                        if (linkMissing) setMissing(null);
                      }}
                      placeholder={tr('door.sharePlaceholder')}
                      spellCheck={false}
                      autoComplete="off"
                      inputMode="url"
                    />
                  </div>
                  <small>{tr('door.shareNote')}</small>
                  {missingNote(linkMissing)}
                </label>
                <button
                  type="button"
                  // Quiet, not primary: this is the other way in, and it sits 8px
                  // above «Connetti». Two accent-filled commitments in one column
                  // make the reader choose the wrong one, and opening this block
                  // used to push the button they actually need off the window.
                  className="btn btn-quiet"
                  disabled={connecting}
                  onClick={() => void onShareLink()}
                >
                  {tr('door.shareSubmit')}
                </button>
              </details>

              {challenge !== null && (
                <div className="door-totp">
                  <p className="door-totp-ask">{tr('door.totpAsk')}</p>
                  <label className={`field ${codeMissing ? 'is-invalid' : ''}`}>
                    <span className="field-label">{tr('door.totpCode')}</span>
                    <div className="input-shell">
                      <LockIcon size={17} className="input-icon" />
                      <input
                        ref={codeInput}
                        id="door-code"
                        value={code}
                        aria-invalid={codeMissing || undefined}
                        onChange={(event) =>
                          setCode(event.target.value.replace(/\D/g, '').slice(0, 6))
                        }
                        placeholder={tr('door.totpCodePlaceholder')}
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        spellCheck={false}
                      />
                    </div>
                    {missingNote(codeMissing)}
                  </label>
                  <button
                    type="button"
                    className="btn btn-link"
                    onClick={() => {
                      setChallenge(null);
                      setCode('');
                      setProblem(null);
                      setProblemFrom(null);
                      (credential === 'password' ? identifierInput : secretInput).current?.focus();
                    }}
                  >
                    {tr('door.totpBack')}
                  </button>
                </div>
              )}

              {challenge === null && (
              <>
              {/* One Tab stop and arrows inside, the way a radio group behaves:
                  two Tab stops made the pair feel like two buttons that happen to
                  sit together. The visible label is the group's name, so what
                  decides which fields appear is not a silent pair of buttons. */}
              <div className="door-cred">
                <p className="field-label" id="door-credential-label">
                  {tr('door.credentialLabel')}
                </p>
                <div
                className="segmented"
                role="radiogroup"
                aria-labelledby="door-credential-label"
                onKeyDown={(event) => {
                  const { key } = event;
                  if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(key))
                    return;
                  event.preventDefault();
                  const at = CREDENTIALS.indexOf(credential);
                  const step = key === 'ArrowLeft' || key === 'ArrowUp' ? -1 : 1;
                  const next =
                    key === 'Home'
                      ? 0
                      : key === 'End'
                        ? CREDENTIALS.length - 1
                        : (at + step + CREDENTIALS.length) % CREDENTIALS.length;
                  setCredential(CREDENTIALS[next]);
                  event.currentTarget
                    .querySelectorAll<HTMLButtonElement>('button')
                    [next]?.focus();
                }}
              >
                {CREDENTIALS.map((option) => (
                  <button
                    key={option}
                    type="button"
                    role="radio"
                    aria-checked={credential === option}
                    tabIndex={credential === option ? 0 : -1}
                    className={credential === option ? 'is-on' : ''}
                    onClick={() => setCredential(option)}
                  >
                    {option === 'token' ? tr('door.token') : tr('door.password')}
                  </button>
                ))}
                </div>
                <p className="door-cred-note">
                  {credential === 'token'
                    ? tr('door.credentialToken')
                    : tr('door.credentialPassword')}
                </p>
              </div>

              {credential === 'password' && (
                <label className={`field ${identifierMissing ? 'is-invalid' : ''}`}>
                  <span className="field-label">{tr('door.identifier')}</span>
                  <div className="input-shell">
                    <input
                      ref={identifierInput}
                      id="door-identifier"
                      value={identifier}
                      aria-invalid={identifierMissing || undefined}
                      onChange={(event) => setIdentifier(event.target.value)}
                      placeholder={tr('door.identifierPlaceholder')}
                      autoComplete="username"
                      spellCheck={false}
                    />
                  </div>
                  {missingNote(identifierMissing)}
                </label>
              )}

              <label className={`field ${secretMissing || secretBad ? 'is-invalid' : ''}`}>
                <span className="field-label">
                  {credential === 'token' ? tr('door.tokenLabel') : tr('door.passwordLabel')}
                </span>
                <div className="input-shell">
                  <LockIcon size={17} className="input-icon" />
                  <input
                    ref={secretInput}
                    id="door-secret"
                    aria-describedby={credential === 'token' ? 'door-token-note' : undefined}
                    aria-invalid={secretMissing || secretBad || undefined}
                    disabled={credential === 'password' && guest}
                    type={revealed ? 'text' : 'password'}
                    value={secret}
                    onChange={(event) => setSecret(event.target.value)}
                    placeholder={
                      credential === 'token'
                        ? tr('door.tokenPlaceholder')
                        : tr('door.passwordPlaceholder')
                    }
                    autoComplete={credential === 'token' ? 'off' : 'current-password'}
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
                  <small id="door-token-note">{tr('door.tokenHint')}</small>
                )}
                {missingNote(secretMissing)}
              </label>

              {credential === 'password' && (
                <div className="door-options">
                  <label className="door-option">
                    <input
                      type="checkbox"
                      checked={guest}
                      onChange={(event) => {
                        setGuest(event.target.checked);
                        // A guest has no secret to be missing, so a caret parked
                        // on that field would be asking for something the choice
                        // just withdrew.
                        setMissing(null);
                      }}
                    />
                    <span>{tr('door.guest')}</span>
                  </label>
                  <label className="door-option">
                    <input
                      type="checkbox"
                      checked={incognito}
                      onChange={(event) => setIncognito(event.target.checked)}
                    />
                    <span>{tr('door.incognito')}</span>
                  </label>
                  {/* The consequence arrives with the choice, not before it: two
                      lines of small print about a session that does not exist yet
                      cost 35px of a card that has none to give. */}
                  {incognito && <small>{tr('door.incognitoNote')}</small>}
                </div>
              )}
              </>
              )}

            {!addressBad && alert}

              <button
                type="submit"
                className="btn btn-primary door-go"
                disabled={connecting || verifying}
                aria-busy={connecting || verifying || undefined}
              >
                {(connecting || verifying) && <span className="spinner" aria-hidden="true" />}
                {recovering
                  ? connecting
                    ? tr('door.connecting')
                    : tr('door.passkeyRecoverSubmit')
                  : challenge !== null
                    ? verifying
                      ? tr('door.totpVerifying')
                      : tr('door.totpSubmit')
                    : connecting
                      ? tr('door.connecting')
                      : tr('door.connect')}
              </button>

              {challenge === null && credential === 'password' && passkeysAvailable() && (
                <div className="door-passkey">
                  {!recovering && (
                    <>
                      {/* Two ways in that are not a password, both offered only
                          where a ceremony can run: `passkeysAvailable()` is false
                          on an origin without a secure context, and a button that
                          always fails is worse than its absence. The recovery
                          field is the one whose value is spent by pressing the
                          button, so its note goes above it. */}
                      <button
                        type="button"
                        className="btn btn-link"
                        disabled={connecting}
                        onClick={() => void onPasskeySignIn()}
                      >
                        {tr('door.passkeySubmit')}
                      </button>
                      <small>{tr('door.passkeyNote')}</small>
                      <button
                        type="button"
                        className="btn btn-link"
                        disabled={connecting}
                        onClick={() => {
                          setRecovering(true);
                          setRecovery('');
                          setProblem(null);
                          setProblemFrom(null);
                        }}
                      >
                        {tr('door.passkeyRecover')}
                      </button>
                    </>
                  )}
                  {recovering && (
                    <div className="door-passkey-recovery">
                      <p className="door-totp-ask">{tr('door.passkeyRecoverAsk')}</p>
                      <label className={`field ${recoveryMissing ? 'is-invalid' : ''}`}>
                        <span className="field-label">{tr('door.passkeyRecoverCode')}</span>
                        <div className="input-shell">
                          <LockIcon size={17} className="input-icon" />
                          <input
                            ref={recoveryInput}
                            id="door-recovery"
                            value={recovery}
                            aria-invalid={recoveryMissing || undefined}
                            onChange={(event) => {
                              setRecovery(event.target.value);
                              if (recoveryMissing) setMissing(null);
                            }}
                            autoComplete="off"
                            spellCheck={false}
                          />
                        </div>
                        {missingNote(recoveryMissing)}
                      </label>
                      <small>{tr('door.passkeyRecoverNote')}</small>
                      <button
                        type="button"
                        className="btn btn-link"
                        disabled={connecting}
                        onClick={() => {
                          setRecovering(false);
                          setRecovery('');
                          setMissing(null);
                          setProblem(null);
                          setProblemFrom(null);
                          identifierInput.current?.focus();
                        }}
                      >
                        {tr('door.passkeyRecoverBack')}
                      </button>
                    </div>
                  )}
                </div>
              )}

              {(connecting || verifying) && (
                <p className="door-wait" role="status">
                  {tr('door.connectingTo', { host: hostOf(normalise(server)) })}
                  <button type="button" className="probe-cancel" onClick={cancelConnect}>
                    {tr('door.probeCancel')}
                  </button>
                </p>
              )}

            </form>

            <details className="door-help">
              <summary>{tr('door.help.summary')}</summary>
              <p>{tr('door.help.bouncer')}</p>
              <p>{tr('door.help.address')}</p>
              <p>{tr('door.help.token')}</p>
            </details>
          </section>
        </div>
      </div>

      {/* The tools come after the form in the source and before it on screen:
          the primary action is what a keyboard or a screen reader is here for, and
          twelve Tab stops of language, theme and settings in front of «Connetti»
          made a login feel like a settings screen. `order` keeps the layout. */}
      <header className="door-top">
        <span className="door-mark">
          {tr('door.wordmark')}
          <span className="dot">.</span>
        </span>
        <div className="door-tools">
          <LanguagePicker locale={locale} onLocale={onLocale} />
          <ThemePicker theme={theme} onTheme={onTheme} withLabel />
          <button
            type="button"
            className="icon-button door-settings"
            aria-label={tr('common.settings')}
            title={tr('shell.settingsHint', { mod: modLabel() })}
            onClick={() => setSettingsOpen(true)}
          >
            <SlidersIcon size={18} />
          </button>
        </div>
      </header>

      {settingsOpen && (
        <SettingsSheet
          theme={theme}
          onTheme={onTheme}
          locale={locale}
          onLocale={onLocale}
          display={display}
          onDisplay={onDisplay}
          onClose={() => setSettingsOpen(false)}
        />
      )}
    </main>
  );
}
