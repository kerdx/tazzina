import type { BootAssembly } from './boot';
import type { Message } from './types';
import type { DisplayPrefs } from './displayPrefs';
import type { PasskeyAssertionWire, PasskeyOptionsWire } from './passkeys';
import type { E2ePassRows } from './e2eLines';
import type { Roster } from './members';
import type { WireSlash } from './slash';

export interface Probe {
  server: string;
  version: string;
  protocol: number;
  floor: number;
  push: string | null;
}

export interface LoginReply {
  token: string;
  /** `AuthJSONSubjectWire`: a user carries a `name`, a visitor does not. */
  subject: { kind: 'user' | 'visitor' | string; id?: string; name?: string } | null;
  /**
   * Present instead of `token` when the account has TOTP: grappa's 202 body
   * is `{"two_factor_required": true, "challenge_token": "…"}`. Answer it
   * with `totpVerify`.
   */
  challenge_token?: string;
  /**
   * Present instead of `challenge_token` when the account's second factor is a
   * **passkey**: grappa's 202 carries `passkey_options`, the same options
   * `POST /auth/passkeys/options` hands out. The assertion goes to
   * `passkeySecondFactor`, not to `totpVerify`.
   */
  passkey_options?: PasskeyOptionsWire;
}

/** One step of the sign-in: the token, or a challenge waiting for its code. */
export type LoginStep =
  | { kind: 'ok'; reply: LoginReply }
  | { kind: 'totp'; challengeToken: string }
  | { kind: 'passkey'; options: PasskeyOptionsWire };

type Invoke = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;

/**
 * Two transports, one surface. Inside Tauri the commands are Rust and the
 * network never touches the webview (grappa sends no CORS headers, so a plain
 * `fetch` from a `tauri://` origin would be refused). In a browser, the dev
 * proxy in `crates/tazzina-serve` does the same job over HTTP.
 */
function invoke(): Invoke | null {
  const internals = (
    window as unknown as { __TAURI_INTERNALS__?: { invoke?: Invoke } }
  ).__TAURI_INTERNALS__;
  return internals?.invoke ?? null;
}

async function call<T>(
  command: string,
  args: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<T> {
  const tauri = invoke();
  // Rust has no cancellation to hand back: the caller stops waiting, the command
  // finishes on its own. A browser request is cancelled outright.
  if (tauri) return (await tauri(command, args)) as T;
  const response = await fetch(`/dev/${command}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(args),
    signal,
  });
  const body = (await response.json()) as T & { error?: unknown };
  // A refusal is the **status**, and nothing else. `Failure` in
  // `crates/tazzina-serve` carries the code the door chose (`Refusal::status`), so a
  // non-2xx here is exactly the `Err` Tauri rejects with on the other transport: one
  // rule, two carriers, and the caller reads the same sentence either way.
  //
  // A 2xx is the door's answer, *whatever keys it carries*: `compose::alias` answers
  // `{line, error}` for a cycle **on a successful call**, and this side reading any
  // `error` field as a transport failure made that refusal silent in the browser —
  // the sentence `App` prints for `expanded.error` never ran, and the reader's line
  // vanished with no word. The field belongs to the answer's shape, not to the
  // transport, and only the caller knows which keys its answer has.
  if (!response.ok) {
    const message = typeof body?.error === 'string' ? body.error : `http ${response.status}`;
    throw new Error(message);
  }
  return body;
}

export const probe = (server: string, signal?: AbortSignal) =>
  call<Probe>('probe', { server }, signal);

/**
 * `DELETE /auth/logout` — revoke the web session and close the socket.
 *
 * The server answers **204 with no body**, so there is nothing to read back: the
 * absence of an error is the whole answer. It does *not* quit IRC — a
 * registered subject's bouncer session keeps running upstream, which is the
 * difference between «esci» and «chiudi tutto»; a client that wants the latter
 * parks its networks first. Every later call with this token is a `401`.
 */
export const logout = (server: string, token: string) =>
  call<{ ok: boolean }>('logout', { server, token });

export const login = async (
  server: string,
  identifier: string,
  password: string,
  signal?: AbortSignal,
  incognito = false,
): Promise<LoginStep> => {
  const reply = await call<LoginReply>(
    'login',
    { server, identifier, password, incognito },
    signal,
  );
  if (reply.challenge_token) return { kind: 'totp', challengeToken: reply.challenge_token };
  // A passkey second factor is the same 202 with options instead of a token: the
  // door runs the ceremony and comes back through `passkeySecondFactor`.
  if (reply.passkey_options) return { kind: 'passkey', options: reply.passkey_options };
  return { kind: 'ok', reply };
};

/** `POST /auth/totp/verify` — the code against a login's challenge. */
export const totpVerify = (
  server: string,
  challengeToken: string,
  code: string,
  signal?: AbortSignal,
) => call<LoginReply>('totp_verify', { server, challenge_token: challengeToken, code }, signal);

/**
 * `POST /auth/passkeys/options` — the WebAuthn options for a **passwordless**
 * account.
 *
 * Every identifier that is not passwordless gets the same `401
 * invalid_credentials` a wrong password gets, so this door cannot be asked which
 * nicks have a passkey. Every call is counted and rate-limited: the abuse is
 * allocating challenges that only a completed ceremony reclaims.
 */
export const passkeyOptions = async (
  server: string,
  identifier: string,
  signal?: AbortSignal,
): Promise<PasskeyOptionsWire> => {
  const reply = await call<{ options: PasskeyOptionsWire }>(
    'passkey_options',
    { server, identifier },
    signal,
  );
  return reply.options;
};

/**
 * `POST /auth/passkeys/verify` — passwordless login: the assertion in, the login
 * envelope out.
 *
 * The one wire fact worth repeating here: an assertion whose `challenge_id` the
 * server never issued is a clean `401 invalid_two_factor`, but one posted with
 * **no** `challenge_id` is a `500` — `WebAuthnChallengeStore.take/2` has no clause
 * for `nil` and the raise escapes (`docs/STATE.md` §3). So the assertion always
 * carries the id it was minted with, and a failure here is reported as words, not
 * as a code to look up.
 */
export const passkeyVerify = (
  server: string,
  assertion: PasskeyAssertionWire,
  signal?: AbortSignal,
) => call<LoginReply>('passkey_verify', { server, assertion }, signal);

/** `POST /auth/passkeys/second-factor` — the passkey half of a two-step login. */
export const passkeySecondFactor = (
  server: string,
  assertion: PasskeyAssertionWire,
  signal?: AbortSignal,
) => call<LoginReply>('passkey_second_factor', { server, assertion }, signal);

/**
 * `POST /auth/passkeys/recover` — a lost authenticator, replaced by a recovery
 * code. The code is **spent by use**, so the door says so before it calls this.
 */
export const passkeyRecover = (
  server: string,
  identifier: string,
  recoveryCode: string,
  signal?: AbortSignal,
) => call<LoginReply>('passkey_recover', { server, identifier, recovery_code: recoveryCode }, signal);

/**
 * `POST /auth/share/consume` — a share link redeemed for a session.
 *
 * The answer is the **login** envelope (`share_token_controller.ex` hands the
 * verified payload to `AuthJSON.login/1`), so `LoginReply` is the type of both
 * doors and a client cannot learn a second shape for sharing. No second factor:
 * the link was minted by a session that had already cleared one. The token comes
 * from the URL's fragment — `share.ts::tokenOfLink` — and is spent once.
 */
export const shareConsume = (server: string, token: string, signal?: AbortSignal) =>
  call<LoginReply>('share_consume', { server, token }, signal);

/** The answer of `POST /api/uploads`: the link to post, and its slug. */
export interface UploadReply {
  url: string;
  slug: string;
  expires_at?: string | null;
}

/** `POST /api/uploads` — the bytes travel base64 so both shells take one shape. */
export const uploadFile = (
  server: string,
  token: string,
  file: { filename: string; mime?: string; data_b64: string; expire?: number },
) => call<UploadReply>('upload', { server, token, ...file });

/** `GET /networks/:slug/notify` → `{entries, presence}`. */
export interface NotifyState {
  entries: { network_id: number; nick: string; added_at?: string | null }[];
  presence: Record<string, string>;
}
export const notifyList = (server: string, token: string, network: string) =>
  call<NotifyState>('notify_list', { server, token, network });

/** `POST /networks/:slug/notify {"nicks": […]}`. */
export const notifyAdd = (server: string, token: string, network: string, nicks: string[]) =>
  call<unknown>('notify_add', { server, token, network, nicks });

/**
 * `DELETE /networks/:slug/notify/:nick`, or the bare path with no nick to clear.
 *
 * One door with two requests, and the only thing that tells them apart is the
 * **presence** of the field: `tazzina_doors::notify_remove` takes `Option<&str>`, a
 * nick removes that row and nothing removes the whole list. So `nick` is left out when
 * there is none and forwarded as given otherwise — a blank one is the caller's mistake
 * and travels as typed, to be refused, rather than quietly becoming «svuota la lista».
 * That is exactly the shape the Tauri command's `Option<String>` parses: absent is
 * `None`, anything else is `Some`.
 */
export const notifyRemove = (server: string, token: string, network: string, nick?: string) =>
  call<unknown>('notify_remove', { server, token, network, ...(nick === undefined ? {} : { nick }) });

/**
 * One ignore rule. The pair is the entry: the same mask twice with two text
 * patterns is two rules, and `text_pattern` is `null` for the mask alone.
 */
export interface IgnoreEntry {
  mask: string;
  text_pattern: string | null;
}

/** `GET /networks/:slug/ignores` → `{masks, entries}`. */
export interface IgnoreState {
  masks: string[];
  entries: IgnoreEntry[];
}

export const ignores = (server: string, token: string, network: string) =>
  call<IgnoreState>('ignores', { server, token, network });

/** `POST …/ignores` (watching=false) or `DELETE …/ignores/:mask` (watching=true). */
export const ignoreSet = (
  server: string,
  token: string,
  network: string,
  mask: string,
  text_pattern: string | null,
  watching: boolean,
) => call<unknown>('ignore_set', { server, token, network, mask, text_pattern, watching });

/**
 * The perform surface of one network.
 *
 * `perform_list` is ONE string, newline-separated: the lines are raw IRC text
 * grappa runs server-side at 001, before identify and autojoin. `oper_pass` is
 * write-only, so the only thing this side ever learns is whether one is stored
 * (`oper_pass_set`) — and an omitted secret on save means «keep it», while `""`
 * means «clear it».
 */
export interface Perform {
  perform_list: string | null;
  oper_pass_set: boolean;
}

export const perform = (server: string, token: string, network: string) =>
  call<Perform>('perform', { server, token, network });

export const performSave = (
  server: string,
  token: string,
  network: string,
  change: { perform_list?: string; oper_pass?: string },
) => call<Perform>('perform', { server, token, network, ...change, save: true });

/**
 * One address this identity may bind as a vhost.
 *
 * `name` is the reverse-DNS label the server resolves and never persists, so it
 * is always a string (the raw address when no PTR record exists). `granted`
 * means a grant on this subject, `in_pool` that the address is in the pool
 * everybody may use.
 */
export interface VhostOption {
  address: string;
  in_pool: boolean;
  granted: boolean;
  name: string;
}

/** `GET/PUT /me/settings/vhost` → `{available, selection}`. */
export interface VhostView {
  available: VhostOption[];
  selection: string[];
}

export const vhost = (server: string, token: string) =>
  call<VhostView>('vhost', { server, token });

export const vhostSet = (server: string, token: string, selection: string[]) =>
  call<VhostView>('vhost', { server, token, selection });

/**
 * The command aliases of one identity: `name → expansion`.
 *
 * The server normalises the **shape** (lower-cased names, trimmed expansions, a
 * count cap) and nothing else — expanding an alias is the client's job
 * (`alias.ts`), because the expansion is dispatch.
 */
export interface AliasMap {
  aliases: Record<string, string>;
}

export const aliases = (server: string, token: string) =>
  call<AliasMap>('aliases', { server, token });

export const aliasesSave = (server: string, token: string, map: Record<string, string>) =>
  call<AliasMap>('aliases', { server, token, aliases: map });

/**
 * `GET/PUT /me/settings/display-prefs` — the eight display keys of §8a (§449).
 *
 * One call, two modes: `prefs` absent reads, present replaces the whole map. The
 * `PUT` is a **full-map** replace, so a caller that only understands some keys
 * must send the others back exactly as it read them. `persisted` is what tells
 * «never written» from «written and equal to the defaults», which is the
 * difference between seeding the blob once and clobbering another device.
 */
export interface DisplayPrefsView {
  display_prefs: DisplayPrefs;
  persisted: boolean;
}

export const displayPrefs = (server: string, token: string, prefs?: DisplayPrefs) =>
  call<DisplayPrefsView>('prefs', {
    server,
    token,
    kind: 'display_prefs',
    ...(prefs === undefined ? {} : { display_prefs: prefs }),
  });

/**
 * The three per-identity switches of `/me/settings/*` a client can act on.
 *
 * All three ride one door with a `kind`, because they are one family of small
 * typed settings. Each read answers its own envelope, and the write returns the
 * stored value — never an echo of what was asked.
 */
export interface UploadTtl {
  /** `null` is the sentinel «use the host's default», not «unknown». */
  upload_ttl_seconds: number | null;
}

export interface ShowPeerProfiles {
  show_peer_profiles: boolean;
}

export interface UploadConfirm {
  upload_confirm_enabled: boolean;
}

/**
 * `GET /me/settings/upload-ttl-seconds`, and the `PUT` beside it when `seconds`
 * is given — `null` clears back to the host's default, a number pins it.
 *
 * A positive integer up to a year; anything else (0 included) is a `422`.
 */
export const uploadTtl = (server: string, token: string, seconds?: number | null) =>
  call<UploadTtl>('prefs', {
    server,
    token,
    kind: 'ttl',
    ...(seconds === undefined
      ? {}
      : {
          upload_ttl_seconds: seconds,
          // Three requests in one field: absent reads, `null` clears, a number pins.
          // The desktop cannot tell a `null` from a missing key, so presence says so.
          ttl_set: true,
        }),
  });

/** One theme as grappa's gallery and active pair carry it. */
export interface ThemeSlot {
  id: number;
  name: string;
  author?: string | null;
  built_in?: boolean;
  published?: boolean;
  apply_count?: number;
  in_use?: number;
  mine?: boolean;
  /** The closed token vocabulary: `{colors, font_family, background}`. */
  payload: Record<string, unknown>;
  inserted_at?: string | null;
}

/** `{light, dark}` — either slot may be `null` («no theme chosen»). */
export interface ActiveTheme {
  light?: ThemeSlot | null;
  dark?: ThemeSlot | null;
}

/** `GET /themes` — the gallery, built-ins included. */
export const themes = (server: string, token: string) =>
  call<{ themes: ThemeSlot[] }>('theme', { server, token, kind: 'list' });

/** `GET /me/theme` — what this account is wearing, per scheme. */
export const meTheme = (server: string, token: string) =>
  call<ActiveTheme>('theme', { server, token, kind: 'active' });

/**
 * `PUT /me/theme` — choose by id, and answer the resolved pair.
 *
 * The same id in both slots collapses to one choice server-side
 * (`Themes.collapse_same/2`), so the answer is the pair to draw, never the one
 * that was asked for.
 */
export const meThemeSet = (server: string, token: string, light: number, dark?: number) =>
  call<ActiveTheme>('theme', {
    server,
    token,
    kind: 'apply',
    light,
    ...(dark === undefined ? {} : { dark }),
  });

/** `GET /me/themes` — the themes this account **owns**, published or not. */
export const myThemes = (server: string, token: string) =>
  call<{ themes: ThemeSlot[] }>('theme', { server, token, kind: 'mine' });

/**
 * `POST /themes/:id/copy` — take a gallery theme into this account, `201`.
 *
 * The way to author without painting: the copy is yours and editable, the original
 * untouched. An account has a cap (`theme_cap_reached`), and the copy starts
 * unpublished.
 */
export const themeCopy = (server: string, token: string, id: number) =>
  call<ThemeSlot>('theme', { server, token, kind: 'copy', id });

/** `POST /themes/:id/publish` — put one of ours in the gallery. */
export const themePublish = (server: string, token: string, id: number) =>
  call<ThemeSlot>('theme', { server, token, kind: 'publish', id });

/** `POST /themes/:id/unpublish` — take it out again; whoever wears it keeps it. */
export const themeUnpublish = (server: string, token: string, id: number) =>
  call<ThemeSlot>('theme', { server, token, kind: 'unpublish', id });

/** `DELETE /themes/:id` — 204, owner only. */
export const themeDelete = (server: string, token: string, id: number) =>
  call<unknown>('theme', { server, token, kind: 'delete', id });

/** The canonical payload a theme write carries: 27 hexes, a family, a background. */
export interface ThemePayload {
  colors: Record<string, string>;
  font_family: string;
  background: { opacity: number; size: string; image_id?: string; builtin?: string };
}

/**
 * `POST /themes` — author a theme, `201` with the row it made.
 *
 * The payload is the server's whole token model or nothing: `sanitize/1` refuses a
 * palette with one key missing as a `422 validation_failed` that does not say
 * which key, so the editor builds all 27 (`themeDraft.ts::payloadOf`).
 */
export const themeCreate = (server: string, token: string, name: string, payload: ThemePayload) =>
  call<ThemeSlot>('theme', { server, token, kind: 'create', name, payload });

/**
 * `PATCH /themes/:id` — rewrite one of ours.
 *
 * Not a partial patch: the controller takes `name` and `payload`, so editing one
 * colour means resending the other twenty-six.
 */
export const themeUpdate = (
  server: string,
  token: string,
  id: number,
  name: string,
  payload: ThemePayload,
) => call<ThemeSlot>('theme', { server, token, kind: 'update', id, name, payload });

/**
 * `GET /themes/backgrounds` — the built-in catalogue.
 *
 * The keys are what `background.builtin` stores; the image files are served by
 * whatever fronts grappa, and this client carries the key without resolving it.
 */
export const themeBackgrounds = (server: string, token: string) =>
  call<unknown>('theme', { server, token, kind: 'backgrounds' });

/**
 * `POST /themes/background` with a URL — the **server** fetches and re-hosts it,
 * answering `{image_id}`.
 *
 * The refusals are the server's own doing: `ssrf_blocked` for an address it will
 * not dial, `not_raster` for something that is not an image, `fetch_failed`.
 */
export const themeBackgroundUrl = (server: string, token: string, url: string) =>
  call<{ image_id: string }>('theme', { server, token, kind: 'background_url', url });

/** `POST /themes/background` with bytes, base64 like every other upload here. */
export const themeBackgroundFile = (
  server: string,
  token: string,
  filename: string,
  mime: string,
  dataB64: string,
) =>
  call<{ image_id: string }>('theme', {
    server,
    token,
    kind: 'background_file',
    filename,
    mime,
    data_b64: dataB64,
  });

/**
 * One per-key setting of `/me/settings/*`, read or written.
 *
 * Six doors with one envelope (`{<field>: value}`): the ban mask, the auto-away
 * debounce / reason, the away nick suffix, the remembered quit/part reason, and
 * the notification map. `value` absent reads; `null` is a real value at four of
 * them («no preference»), which is why it is not the same as omitting it.
 */
export type SettingName =
  | 'ban_mask_form'
  | 'auto_away_debounce'
  | 'auto_away_reason'
  | 'away_nick_suffix'
  | 'quit_part_reason'
  | 'notification_prefs';

export const setting = <T>(server: string, token: string, name: SettingName, value?: unknown) =>
  call<T>('prefs', {
    server,
    token,
    kind: 'setting',
    setting: name,
    ...(value === undefined ? {} : { value }),
  });

/** `POST /me/settings/command-counts` — count one verb and take the map back. */
export const commandCount = (server: string, token: string, verb: string) =>
  call<{ command_counts: Record<string, number> }>('prefs', {
    server,
    token,
    kind: 'command_count',
    verb,
  });

/** `GET/PUT /me/settings/show-peer-profiles` — takes effect at the next respawn. */
export const peerProfiles = (server: string, token: string, enabled?: boolean) =>
  call<ShowPeerProfiles>('prefs', {
    server,
    token,
    kind: 'peer_profiles',
    ...(enabled === undefined ? {} : { show_peer_profiles: enabled }),
  });

/** `GET/PUT /me/settings/upload-confirm-enabled` — read at the next upload. */
export const uploadConfirm = (server: string, token: string, enabled?: boolean) =>
  call<UploadConfirm>('prefs', {
    server,
    token,
    kind: 'upload_confirm',
    ...(enabled === undefined ? {} : { upload_confirm_enabled: enabled }),
  });

/**
 * One inbound `DCC SEND` waiting for consent (`CLIENT_PROTOCOL.md` §4b).
 *
 * Every field beyond the handle is optional: the prompt says «alice offers
 * holiday.jpg», and a banner refused because a field it does not use was absent
 * would leave the peer unanswered.
 */
export interface DccOffer {
  offer_id: string;
  from?: string | null;
  filename?: string | null;
  size?: number | null;
  /** Where to **draw** the prompt — very often `$server`, never a window to make. */
  channel?: string | null;
  network?: string | null;
}

/** `GET …/dcc_offers` — the cold path: what a reload would otherwise lose. */
export const dccOffers = (server: string, token: string, network: string) =>
  call<{ offers: DccOffer[] }>('dcc', { server, token, network, kind: 'list' });

/**
 * `POST …/dcc_offers/:id/accept` — `202`, and `accepted` means **admitted**:
 * the bytes arrive later as an ordinary scrollback row.
 */
export const dccAccept = (server: string, token: string, network: string, offerId: string) =>
  call<{ ok?: boolean }>('dcc', { server, token, network, kind: 'accept', offer_id: offerId });

/**
 * `DELETE …/dcc_offers/:id` — `200`, and **nothing is sent to the peer**: IRC has
 * `DCC REJECT` and not using it is a choice, so the × must say what it does.
 */
export const dccRefuse = (server: string, token: string, network: string, offerId: string) =>
  call<{ ok?: boolean }>('dcc', { server, token, network, kind: 'refuse', offer_id: offerId });

/**
 * `GET …/dcc-auto-accept` — the per-network opt-in of §4c.
 *
 * `enabled` is not «accept everything»: the server only auto-takes offers from
 * peers this network already has a conversation with, and every other offer still
 * draws the banner. A server older than protocol 22 answers 404, which is the
 * honest «this switch does not exist here».
 */
export interface DccAutoAccept {
  enabled: boolean;
}

/** The read: what the box holds today, whether or not a session is up. */
export const dccAutoAccept = (server: string, token: string, network: string) =>
  call<DccAutoAccept>('dcc_auto_accept', { server, token, network, kind: 'status' });

/** The write, answered with the **stored** value — not with what was asked for. */
export const dccAutoAcceptSet = (
  server: string,
  token: string,
  network: string,
  enabled: boolean,
) =>
  call<DccAutoAccept>('dcc_auto_accept', {
    server,
    token,
    network,
    kind: 'apply',
    enabled,
  });

/**
 * One E2E device, as `GET …/e2e/devices` lists it.
 *
 * The id block plus the two instants grappa keeps. `did` is a routing label derived
 * from `ed25519` (base64url of the first 8 bytes of its SHA-256), never chosen; a
 * server older than protocol 56/57 omits `last_seen_at`/`inserted_at` rather than
 * sending `null`, and both are optional here for that reason.
 */
export interface E2eDevice {
  did?: string | null;
  ed25519?: string | null;
  curve25519?: string | null;
  last_seen_at?: string | null;
  inserted_at?: string | null;
}

/** The account's E2E devices on one network, oldest first, listed or not. */
/**
 * One row of the consent table (`CLIENT_PROTOCOL.md` §4i).
 *
 * `state` is the wire's word and is kept verbatim: `incoming` (the peer asked you),
 * `outgoing` (you asked), `accepted`/`refused` (their answer), `expired` (your
 * asking passed its deadline — **derived**, never stored). `payload` is `null` on
 * your own asking, because grappa keeps no copy of what you sent, and `expires_at`
 * is `null` on an answer: an answer has no deadline and waits for a dismissal.
 */
export interface E2eRequest {
  id: number;
  peer: string;
  state: 'incoming' | 'outgoing' | 'accepted' | 'refused' | 'expired' | string;
  payload?: string | null;
  at?: string | null;
  expires_at?: string | null;
}

/**
 * `GET /networks/:slug/e2e/requests` — the table as of now, oldest first.
 *
 * A read of the table, not of the session: it answers with no session too, and it
 * is not replayed, so a client asks on every (re)connect.
 */
export const e2eRequests = (server: string, token: string, network: string) =>
  call<{ requests: E2eRequest[] }>('e2e_requests', { server, token, network, kind: 'list' });

/**
 * `POST /networks/:slug/e2e/requests` — ask a peer to start an encrypted chat.
 *
 * `from` is the sending device's `did` and must be **listed** (`422
 * unknown_device`): a consent line comes from a device, not from the account. The
 * asking is consent, not trust — keys still travel the ordinary way.
 */
export const e2eRequestAsk = (
  server: string,
  token: string,
  network: string,
  target: string,
  from: string,
  payload?: string,
) =>
  call<{ request: E2eRequest }>('e2e_requests', {
    server,
    token,
    network,
    kind: 'ask',
    target,
    from,
    ...(payload === undefined ? {} : { payload }),
  });

/**
 * `POST …/e2e/requests/:id/accept` — yes, `{from, payload}` required.
 *
 * An accept starts the key exchange, so it cannot be sent for the user from `*`:
 * it needs a listed device, and the body.
 */
export const e2eRequestAccept = (
  server: string,
  token: string,
  network: string,
  id: number,
  from: string,
  payload?: string,
) =>
  call<{ msgid: string }>('e2e_requests', {
    server,
    token,
    network,
    kind: 'accept',
    id,
    from,
    ...(payload === undefined ? {} : { payload }),
  });

/**
 * `POST …/e2e/requests/:id/refuse` — no, and it needs no identity.
 *
 * Without `from`/`payload` grappa sends `REFUSE` from `*`, with payload `{"v":2}`:
 * saying no is the one answer an account with no device can give.
 */
/**
 * The keys this account trusts, and the three ways to change that.
 *
 * A pin is a master key a peer's messages are sealed to; `verified` says a human
 * compared it in person. The list lives on the disk beside the session
 * (`e2e_store`), not on the server, so this is one door with four actions:
 * `read` answers `{pins: [{peer, master, verified}]}`, `repin` trusts `master`
 * (`master` is required, and the result is trusted but **not** verified),
 * `verify` marks a peer's pin as compared in person, `forget` drops it.
 */
export interface E2ePins {
  pins: { peer: string; master: string; verified: boolean }[];
}

export const e2eTrust = (
  server: string,
  token: string,
  network: string,
  /** The account nick: the pins live in the profile `e2e_engine` opens, keyed by it. */
  account: string | null,
  action: 'read' | 'repin' | 'verify' | 'forget',
  who: { peer?: string; master?: string } = {},
) =>
  call<E2ePins>('e2e_trust', {
    server,
    token,
    network,
    account,
    action,
    ...(who.peer === undefined ? {} : { peer: who.peer }),
    ...(who.master === undefined ? {} : { master: who.master }),
  });

export const e2eRequestRefuse = (
  server: string,
  token: string,
  network: string,
  id: number,
  from?: string,
  payload?: string,
) =>
  call<{ msgid?: string }>('e2e_requests', {
    server,
    token,
    network,
    kind: 'refuse',
    id,
    ...(from === undefined ? {} : { from }),
    ...(payload === undefined ? {} : { payload }),
  });

/**
 * `DELETE …/e2e/requests/:id` — 204. A live `outgoing` request is **cancelled** (a
 * line, so `{from, payload}` is required); an answer or a lapsed `incoming` one just
 * goes.
 *
 * It is also the only way to free a room: a side is capped at 32 per network, and
 * one's own requests never lapse.
 */
export const e2eRequestDismiss = (
  server: string,
  token: string,
  network: string,
  id: number,
  from?: string,
  payload?: string,
) =>
  call<unknown>('e2e_requests', {
    server,
    token,
    network,
    kind: 'dismiss',
    id,
    ...(from === undefined ? {} : { from }),
    ...(payload === undefined ? {} : { payload }),
  });

/**
 * What the engine did with a frame (`e2e_engine::Effect`, serialised with an `effect`
 * tag).
 *
 * `line` is a person's message, decrypted; `own` means one of this account's other
 * devices sent it. The other four are news: `alarm` is a peer whose master changed
 * under a pinned nick, `refused` a peer that could not read something we sent,
 * `unreadable` a row this build could not open, `unsupported` an inner message it does
 * not render.
 */
export type E2eEffect =
  | {
      effect: 'line';
      network: string;
      peer: string;
      channel: string | null;
      body: string;
      own: boolean;
      msgid: string;
    }
  | { effect: 'ack'; id: number }
  | { effect: 'unreadable'; peer: string; msgid: string; why: string }
  | { effect: 'refused'; peer: string; msgid: string }
  | { effect: 'alarm'; peer: string; pinned: string; seen: string }
  | { effect: 'unsupported'; peer: string; kind: string };

/** What one pass produced: the rows to draw, and the ids the shell already acked. */
export interface E2ePass extends E2ePassRows {
  effects: E2eEffect[];
  acks: number[];
  refusals: unknown[];
}

/**
 * The engine door: hand it the frames that arrived and get rows back.
 *
 * The shell owns the ratchet — it is the side that can write the pickles and post the
 * `nack`s — so this is a call, not a fold: the UI never holds a session key.
 */
export const e2eEngine = (
  server: string,
  token: string,
  network: string,
  account: string | undefined,
  frames: unknown[],
) => call<E2ePass>('e2e_engine', { server, token, network, account, frames });

/**
 * The installation's preferences, on the disk instead of in `localStorage`.
 *
 * The shell is the only side that can write next to the token, so this is the whole
 * transport: read the document, patch it (`null` deletes a key), or replace it — the last
 * one for the one-time migration out of an old `localStorage`.
 */
export const localPrefs = {
  read: () => call<Record<string, string>>('local_prefs', { kind: 'read' }),
  merge: (patch: Record<string, string | null>) =>
    call<Record<string, string>>('local_prefs', { kind: 'merge', entries: patch }),
  replace: (entries: Record<string, string>) =>
    call<Record<string, string>>('local_prefs', { kind: 'replace', entries }),
};

/**
 * The slash vocabulary and one typed line, classified by the crate that owns both.
 *
 * `parse` is the door the Enter key goes through: the words it accepts, the masks
 * it expands, the grant it names and the sentence a missing argument deserves are
 * `tazzina_doors::slash`, which reads the same table `command::VERBS` is checked
 * against. `commands` is what Tab offers, read once at the start and not kept here
 * by hand — a completion list is a second copy of the vocabulary, and the two
 * drift.
 */
export const slashParse = (args: {
  line: string;
  network: number | null;
  channel: string;
  nick: string;
  /** What this network calls a channel (`CHANTYPES`), so `/join +chan` is a channel. */
  chantypes?: string[];
}) => call<WireSlash>('slash', { kind: 'parse', args });

/**
 * What the composer builds before a line leaves: a `MODE` line, a reply, an alias
 * expansion, the DCC fold, a user-mode line.
 *
 * One door over seven kinds because they are one subject — the reader's own input,
 * which cannot be decorated in advance because only this side has it. `null` means
 * «nothing moved»: the two mode dialogs use it to keep a request off the wire.
 */
export type ComposeKind =
  | 'alias'
  | 'appendQuote'
  | 'dccFold'
  | 'dccMerge'
  | 'modeChange'
  | 'quote'
  | 'umodeChange';

export const compose = <T = unknown>(kind: ComposeKind, args: unknown) =>
  call<T>('compose', { kind, args });

export const slashCommands = () =>
  call<{ commands: string[]; grants: string[] }>('slash', { kind: 'commands' });

export const e2eDevices = (server: string, token: string, network: string) =>
  call<{ devices: E2eDevice[] }>('e2e', { server, token, network, kind: 'devices' });

/**
 * `GET …/e2e/list` — the signed list grappa holds, or a refusal when there is none.
 *
 * `404 not_found` is the honest answer for an account with no E2E identity yet, and
 * it is why the pane draws «nessuna identità» rather than an empty list.
 */
export const e2eList = (server: string, token: string, network: string) =>
  call<{ master?: string; ver?: number; devices?: string[]; sig?: string }>('e2e', {
    server,
    token,
    network,
    kind: 'list',
  });

/**
 * One registered push device, as `GET /push/subscriptions` lists it.
 *
 * A **summary** and nothing more: the endpoint and the keys never come back, so a
 * roster row cannot re-derive another device's credentials. `user_agent` is
 * best-effort at the server, `label` exists only once somebody renamed the row.
 */
export interface PushDevice {
  id: number | string;
  provider?: string | null;
  user_agent?: string | null;
  label?: string | null;
  created_at?: string | null;
  last_used_at?: string | null;
}

/** The VAPID key, published material — this read needs no token. */
export const vapidPublicKey = (server: string) =>
  call<{ public_key: string }>('push', { server, kind: 'vapid' });

/** The account's push devices. Two devices pushing into one window is the point. */
export const pushDevices = (server: string, token: string) =>
  call<{ subscriptions: PushDevice[] }>('push', { server, token, kind: 'list' });

/**
 * `PATCH /push/subscriptions/:id` — the label is the only writable field, and
 * `null` is how a row is made nameless again.
 */
export const pushDeviceRename = (
  server: string,
  token: string,
  id: number | string,
  label: string | null,
) =>
  call<unknown>('push', {
    server,
    token,
    kind: 'rename',
    id: String(id),
    label,
    // The label's two meanings are one field on the wire and two on the IPC: the
    // desktop cannot tell a `null` from a missing key, so presence says so itself.
    label_set: true,
  });

/**
 * `POST /push/subscriptions` — register this device, with the three values
 * `PushManager.subscribe` handed the browser.
 *
 * Nothing here is derived: an endpoint and a keypair are the device's own, and a
 * client that could invent them could receive another device's pushes.
 * `supersedes` is the endpoint being replaced, so a re-subscribe prunes the ghost
 * row instead of leaving both alive.
 */
export const pushRegister = (
  server: string,
  token: string,
  keys: { endpoint: string; p256dh: string; auth: string },
  supersedes?: string | null,
) =>
  call<{ id: number | string; created_at?: string | null }>('push', {
    server,
    token,
    kind: 'register',
    endpoint: keys.endpoint,
    p256dh: keys.p256dh,
    auth: keys.auth,
    provider: 'webpush',
    supersedes: supersedes ?? undefined,
  });

/** `DELETE /push/subscriptions/:id` — 204, and the device is not told. */
export const pushDeviceForget = (server: string, token: string, id: number | string) =>
  call<unknown>('push', { server, token, kind: 'remove', id: String(id) });

/**
 * One `(subject, network)` credential, as `credential_to_json/1` renders it.
 *
 * The same row `/boot` is built from, which is why every settings write answers
 * with it: the screen draws the saved value instead of its own guess. The CTCP
 * USERINFO fields are un-prefixed on the wire (`age`, not `profile_age`).
 */
export interface Credential {
  network: string;
  nick: string | null;
  ident: string | null;
  realname: string | null;
  sasl_user: string | null;
  auth_method: string | null;
  auth_command_template: string | null;
  autojoin_channels: string[];
  connection_state: string | null;
  connection_state_reason: string | null;
  connection_state_changed_at: string | null;
  age: string | null;
  gender: string | null;
  location: string | null;
  languages: string | null;
  custom: string | null;
  keep_nick: boolean;
  avatar_url: string | null;
  inserted_at: string | null;
  updated_at: string | null;
}

/** One row of `GET /networks`: the credential plus the network's own names. */
export interface NetworkRow {
  kind?: string | null;
  id?: number | null;
  slug: string;
  services_flavor?: string | null;
  /** The live nick when a session is up, the stored one otherwise. */
  nick?: string | null;
  ident?: string | null;
  realname?: string | null;
  connection_state?: string | null;
  connection_state_reason?: string | null;
  connection_state_changed_at?: string | null;
  connection?: Record<string, unknown> | null;
  age?: string | null;
  gender?: string | null;
  location?: string | null;
  languages?: string | null;
  custom?: string | null;
  keep_nick?: boolean;
  avatar_url?: string | null;
  inserted_at?: string | null;
  updated_at?: string | null;
}

/**
 * `GET /networks` — every network, with the whole settings surface on it.
 *
 * The pane opens on these values rather than on blanks: every write here is
 * omit-versus-blank (`""` erases), so a form filled from nothing would erase
 * whatever it failed to ask about.
 */
export const networks = (server: string, token: string) =>
  call<NetworkRow[]>('networks', { server, token });

/**
 * `PUT /networks/:slug/avatar` — multipart `file`, image MIMEs only.
 *
 * The answer is the credential, so the screen draws the URL the server built.
 * Nothing reconnects: an avatar is read when a peer asks for it.
 */
export const avatarPut = (
  server: string,
  token: string,
  network: string,
  upload: { data: string; mime: string; filename?: string },
) =>
  call<Credential>('avatar', {
    server,
    token,
    network,
    data: upload.data,
    mime: upload.mime,
    ...(upload.filename === undefined ? {} : { filename: upload.filename }),
  });

/** `DELETE …/avatar` — a no-op success when there was none: the row says so. */
export const avatarDelete = (server: string, token: string, network: string) =>
  call<Credential>('avatar', { server, token, network });

/**
 * A peer's cached avatar, bytes base64 with the mime the server stored.
 *
 * `route` is the `avatar_url` the wire carried — a path naming the network
 * **id** — so it is passed through as it arrived and never rebuilt from a slug.
 * A `404 not_found` is the ordinary answer: the cache is filled only when a peer
 * answers a CTCP AVATAR, so most peers have none.
 */
export interface PeerAvatar {
  mime: string;
  data_b64: string;
}

export const peerAvatar = (server: string, token: string, route: string) =>
  call<PeerAvatar>('peer_avatar', { server, token, route });

/** `PATCH /networks/:slug` — park (with a QUIT reason) or connect again. */
export const networkState = (
  server: string,
  token: string,
  network: string,
  state: 'connected' | 'parked',
  reason?: string,
) =>
  call<Credential>('network', {
    server,
    token,
    network,
    kind: 'state',
    connection_state: state,
    ...(reason === undefined ? {} : { reason }),
  });

/** `PATCH …/identity` — omitted keys are left alone, `""` clears. */
export const networkIdentity = (
  server: string,
  token: string,
  network: string,
  change: { nick?: string; ident?: string; realname?: string },
) => call<Credential>('network', { server, token, network, kind: 'identity', ...change });

/** `PATCH …/profile` — the CTCP USERINFO fields, same omit-versus-blank rule. */
export const networkProfile = (
  server: string,
  token: string,
  network: string,
  change: {
    age?: string;
    gender?: string;
    location?: string;
    languages?: string;
    custom?: string;
  },
) => call<Credential>('network', { server, token, network, kind: 'profile', ...change });

/** `PATCH …/keep_nick` — a boolean and nothing else. */
export const networkKeepNick = (server: string, token: string, network: string, keep: boolean) =>
  call<Credential>('network', { server, token, network, kind: 'keep_nick', keep_nick: keep });

/**
 * `PUT …/password` — the services password, write-only.
 *
 * A blank password is a 400 upstream and never «clear it»: there is no read
 * beside this write, so the field can only be set, never shown back.
 */
export const networkPassword = (
  server: string,
  token: string,
  network: string,
  password: string,
) => call<Credential>('network', { server, token, network, kind: 'password', password });

/** What `GET …/server_pass` answers: whether there is one, never which. */
export interface ServerPass {
  server_pass_set: boolean;
}

/**
 * `GET …/server_pass` / `PUT …/server_pass` — the registration secret.
 *
 * The read answers set-ness only. On the write, an absent `secret` *reads* and
 * `""` clears: the direct call `serverPass(s, t, n, '')` is the erase.
 */
export const serverPass = (
  server: string,
  token: string,
  network: string,
  secret?: string,
) =>
  call<ServerPass>('server_pass', {
    server,
    token,
    network,
    ...(secret === undefined ? {} : { server_pass: secret }),
  });

/**
 * `POST /networks/:slug/nick` — rename the **live session**, no reconnect.
 *
 * The answer is `{ok: true}` and not a credential: it says the frame went out,
 * and the ircd's confirmation comes back as the `nick_change` event. The stored
 * credential keeps its own nick — that is `networkIdentity`, which reconnects.
 */
export const nickSet = (server: string, token: string, network: string, nick: string) =>
  call<{ ok: boolean }>('nick', { server, token, network, nick });

/**
 * `GET /boot`, walked: the windows, their network ids and their rows.
 *
 * The assembly is Rust's (`tazzina_doors::boot_fold`), so this is the shape the
 * door answers and not the shape the server sends. `ui/src/boot.ts::conversationFrom`
 * adds the two things only this machine can say: the clock in the reader's locale
 * and the sentence of a system row in their language.
 */
export const boot = (server: string, token: string) =>
  call<BootAssembly>('boot', { server, token });

/**
 * `POST /session/networks` — attach an additional network to this identity.
 *
 * The server answers **204 with no body**; `{ok: true}` is the door's ack, and
 * what makes the attach real is the next `/boot` — which is exactly why the
 * screen has to ask for one. The slug must be on the operator's self-serve
 * allowlist, so a refusal is an ordinary answer: measured on the local grappa,
 * a network already held answers `403 network_not_visitor_enabled` (the
 * allowlist resolves before the duplicate check) and a slug the deployment does
 * not carry `503 network_unconfigured`.
 */
export const sessionAttach = (server: string, token: string, network: string) =>
  call<{ ok: boolean }>('session_attach', { server, token, network });

/**
 * `POST …/messages`. The echo comes back here *and* on the channel topic.
 *
 * The row arrives **shaped** (`tazzina_doors::room::echo`): it is a message the thread can
 * append, not a wire row to be read. `nick` is the session's own, because `own` is a
 * comparison with it and this side is the one holding it.
 */
export const sendMessage = (
  server: string,
  token: string,
  network: string,
  channel: string,
  body: string,
  nick: string | null,
) =>
  call<{ row: Message | null }>('send', {
    server,
    token,
    network,
    channel,
    body,
    nick,
  });

/** The shell's own chrome — the tray menu — speaks the app's language. */
export const setLocale = (locale: string) => call<{ ok?: boolean }>('set_locale', { locale });

/** A desktop notification. In a browser it is a no-op the dev shell accepts. */
export const notify = (title: string, body: string) => call<{ ok?: boolean }>('notify', { title, body });

/** `POST …/messages` with `notice_target`: a NOTICE, not a message. */
export const notice = (
  server: string,
  token: string,
  network: string,
  channel: string,
  target: string,
  body: string,
  nick: string | null,
) =>
  call<{ row: Message | null }>('notice', {
    server,
    token,
    network,
    channel,
    target,
    body,
    nick,
  });

/** `GET …/members`: `{members: [{nick, modes: ["@"]}]}`. */
export interface DirectoryEntry {
  name: string;
  topic?: string;
  user_count?: number;
  featured?: boolean;
}

export interface Directory {
  status: string;
  total?: number;
  entries?: DirectoryEntry[];
  captured_at?: string | null;
  next_cursor?: string | null;
}

export interface Featured {
  channels?: DirectoryEntry[];
}

/** `GET …/directory?limit=&cursor=` — the cached LIST scan of one network. */
export const directory = (
  server: string,
  token: string,
  network: string,
  page: { limit?: number; cursor?: string } = {},
) =>
  call<Directory>('directory', {
    server,
    token,
    network,
    limit: page.limit,
    cursor: page.cursor,
  });

/**
 * `GET /api/server-settings` — the operator's block, read-only: the auto-away
 * default, the upload caps and the host aliases (`ui/src/serverFacts.ts` folds
 * it). The same block `server_settings_changed` pushes when it moves.
 */
export const serverSettings = (server: string, token: string) =>
  call<Record<string, unknown>>('server_settings', { server, token });

/**
 * `POST …/directory/refresh` — ask the bouncer for a fresh `LIST` scan.
 *
 * Measured on the local grappa: `202 {}`. The scan is a background job, so the
 * reply says «asked» and nothing else; `directory_progress`/`directory_complete`/
 * `directory_failed` are its report, and `GET …/directory`'s `captured_at` is
 * the snapshot's own word on when it was taken.
 */
export const directoryRefresh = (server: string, token: string, network: string) =>
  call<Record<string, unknown>>('directory_refresh', { server, token, network });

/** `GET …/featured` — the channels the server recommends on one network. */
export const featured = (server: string, token: string, network: string) =>
  call<Featured>('featured', { server, token, network });

export const members = (server: string, token: string, network: string, channel: string) =>
  call<{
    members?: { nick: string; modes?: string[]; rank?: number }[];
    // The roster this answer's members were ordered into (`with_roster`): the
    // cold start reads it before any frame, and the column is grouped from the
    // first paint.
    roster?: Roster;
  }>('members', {
    server,
    token,
    network,
    channel,
  });

/** `GET /me`: the badge, the per-window counters and the read cursors. */
export interface Unread {
  messages?: number;
  events?: number;
  mentions?: number;
  severity?: string;
}

export interface Me {
  id?: string;
  name?: string;
  kind?: string;
  badge_count?: number;
  /** `slug → window → counters`, exactly as the server keys it. */
  unread_counts?: Record<string, Record<string, Unread>>;
  read_cursors?: Record<string, Record<string, number>>;
}

export const me = (server: string, token: string) => call<Me>('me', { server, token });

/**
 * One page of scrollback, **newest first**. One cursor at a time: the six of
 * `before`/`after`/`around`/`before_time`/`after_time`/`around_time` are a
 * single mutually exclusive set on the server, which answers 400 to two.
 *
 * Three are row ids and three are epoch **milliseconds** — the number a row's
 * own `server_time` carries, sent back unconverted.
 */
export const history = (
  server: string,
  token: string,
  network: string,
  channel: string,
  page: {
    before?: number;
    after?: number;
    around?: number;
    before_time?: number;
    after_time?: number;
    around_time?: number;
    limit?: number;
  },
  nick: string | null,
) =>
  call<{ messages: Message[]; count: number }>('history', {
    server,
    token,
    network,
    channel,
    ...page,
    nick,
  });

/**
 * A page of one window, from the session's own rows when the shell still holds them.
 *
 * The archive is the truth and the room is a cache of it: a full page comes back from
 * memory, a short one is fetched and kept. `before` is the row the page stops *before* — the
 * one the reader is looking at. `count` is the page's, so a full page reads differently from
 * the end of the scrollback.
 */
export const roomPage = (
  server: string,
  token: string,
  user: string,
  network: string,
  channel: string,
  before: string | null,
  limit: number,
  nick: string | null,
) =>
  call<{ messages: Message[]; count: number; trimmed?: string[] }>('room_page', {
    server,
    token,
    user,
    network,
    channel,
    before,
    limit,
    nick,
  });

/**
 * `GET …/messages/count` — how many rows sit **after** an id (§5e).
 *
 * `count` is the raw number of rows a `?after=` page would return, own rows and
 * events included: it answers «is contiguous paging achievable», not «how much
 * is there to read». The display split (`messages` + `events`) is the same
 * partition `/me` seeds the unread pills with, and it is **absent** when a `cap`
 * was sent — a missing key is not a zero, so the caller reads `count === cap`
 * as «at least cap».
 */
export interface MessageCount {
  count: number;
  messages?: number;
  events?: number;
}

export const messageCount = (
  server: string,
  token: string,
  network: string,
  channel: string,
  after: number,
  cap?: number,
) =>
  call<MessageCount>('message_count', {
    server,
    token,
    network,
    channel,
    after,
    ...(cap === undefined ? {} : { cap }),
  });

/** `POST …/read-cursor`: the only write paging back needs. */
export const readCursor = (
  server: string,
  token: string,
  network: string,
  channel: string,
  messageId: number,
) => call<unknown>('read_cursor', { server, token, network, channel, message_id: messageId });

/**
 * `POST …/channels` — ask for a join. `202 {"ok":true}` means *asked*: the
 * window is drawn when `window_pending` and `joined` arrive on the user topic.
 */
export const join = (
  server: string,
  token: string,
  network: string,
  channel: string,
  key?: string,
) => call<{ ok?: boolean }>('join', { server, token, network, channel, ...(key ? { key } : {}) });

/** `DELETE …/channels/:id` — the PART, which also takes the channel off autojoin. */
export const part = (
  server: string,
  token: string,
  network: string,
  channel: string,
  reason?: string,
) =>
  call<unknown>('part', { server, token, network, channel, ...(reason ? { reason } : {}) });

/**
 * Out of a channel and straight back in — two requests, and the order is the
 * feature (`tazzina_doors::rejoin` holds it): a JOIN while the session still
 * holds the channel is a `202` that does nothing.
 *
 * The answer names the step that was refused, so the caller can print «non ti
 * ho fatto uscire» for one and «non ti ho fatto rientrare» for the other.
 */
export const rejoin = (
  server: string,
  token: string,
  network: string,
  channel: string,
  key?: string,
) =>
  call<{ ok: true } | { ok: false; step: 'part' | 'join'; text: string }>('rejoin', {
    server,
    token,
    network,
    channel,
    ...(key ? { key } : {}),
  });

/**
 * `DELETE …/invites/:channel` — refuse an invitation. Nothing goes upstream:
 * IRC has no DECLINE, so this only drops the server's own `:invited` key.
 */
export const declineInvite = (
  server: string,
  token: string,
  network: string,
  channel: string,
) => call<unknown>('invite_decline', { server, token, network, channel });

/**
 * Open a link in the browser, whichever shell this is.
 *
 * In the app the click crosses to Rust, which checks the scheme again and hands
 * the address to the system's own browser; in the dev shell it is a tab, and the
 * browser's rules apply. Either way the webview itself never navigates: the
 * window is the session.
 */
export const openUrl = async (url: string): Promise<void> => {
  if (invoke()) {
    await call<void>('open_url', { url });
    return;
  }
  window.open(url, '_blank', 'noopener,noreferrer');
};

/** One row of `GET /networks/:slug/archive`: a window kept and no longer shown. */
export interface ArchiveEntry {
  target: string;
  kind?: string | null;
  /** Newest `server_time` in the window, in milliseconds (same unit as a row's). */
  last_activity?: number | null;
}

export const archive = (server: string, token: string, network: string) =>
  call<{ archive: ArchiveEntry[] }>('archive', { server, token, network });

/** `DELETE …/archive/:target` — the target is the display name, not an id. */
export const archivePurge = (server: string, token: string, network: string, target: string) =>
  call<unknown>('archive_purge', { server, token, network, target });

/* ------------------------------------------------------------ credenziali */

/**
 * The account's own credential surfaces, in one door.
 *
 * They all answer a **per-client token** with `403 client_token_scope` and a
 * session bearer with the truth (measured 2026-12-01), which is why the pane that
 * draws them says so once instead of each row inventing a sentence.
 */
export interface CredentialToken {
  handle: string;
  label: string;
  created_at?: string | null;
  last_seen_at?: string | null;
  ip?: string | null;
  user_agent?: string | null;
}

export interface TotpStatus {
  enabled: boolean;
}

export interface TotpEnrollment {
  /** The signed token the confirm step takes; ten minutes at most. */
  enrollment_token: string;
  /** The base32 secret, for an authenticator that cannot scan the URI. */
  secret: string;
  /** `otpauth://totp/…` — what a QR code would carry. */
  provisioning_uri: string;
}

export interface TotpArmed {
  enabled: boolean;
  /** Shown **once**, here and never again: this is the only copy the client sees. */
  recovery_codes: string[];
}

export interface ShareLink {
  token: string;
  expires_at: string;
}

/**
 * One door, one argument bag: the fields differ per kind, and a command signature
 * that listed all of them would say nothing about which kind wants which. The
 * `kind` travels beside them so the Rust side matches on it first.
 */
const credentials = <T>(server: string, token: string, kind: string, args: Record<string, unknown> = {}) =>
  call<T>('credentials', { server, token, kind, args });

/** `GET /me/totp` — is a second factor armed? */
export const meTotp = (server: string, token: string) =>
  credentials<TotpStatus>(server, token, 'totp_status');

/** `POST /me/totp/enrollment {password}` — start arming one. */
export const totpEnroll = (server: string, token: string, password: string) =>
  credentials<TotpEnrollment>(server, token, 'totp_enroll', { password });

/** `POST /me/totp/enrollment/confirm` — arm it; the recovery codes come back once. */
export const totpConfirm = (server: string, token: string, enrollmentToken: string, code: string) =>
  credentials<TotpArmed>(server, token, 'totp_confirm', { enrollment_token: enrollmentToken, code });

/** `DELETE /me/totp {password}` — disarm it. */
export const totpDisable = (server: string, token: string, password: string) =>
  credentials<TotpStatus>(server, token, 'totp_disable', { password });

/** `GET /me/client-tokens` — the rows, never the secrets. */
export const clientTokens = (server: string, token: string) =>
  credentials<{ tokens: CredentialToken[] }>(server, token, 'client_tokens');

/** `POST /me/client-tokens {label, password}` — mint one; the token is shown once. */
export const clientTokenCreate = (server: string, token: string, label: string, password: string) =>
  credentials<CredentialToken & { token: string }>(server, token, 'client_token_create', {
    label,
    password,
  });

/** `DELETE /me/client-tokens/:handle` — revoke one (204, no body). */
export const clientTokenDelete = (server: string, token: string, handle: string) =>
  credentials<unknown>(server, token, 'client_token_delete', { handle });

/** `POST /me/share-token` — a short-lived link that hands this session to a device. */
export const shareTokenMint = (server: string, token: string) =>
  credentials<ShareLink>(server, token, 'share_token');
