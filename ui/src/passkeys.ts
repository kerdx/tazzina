/**
 * The WebAuthn ceremony, translated from what grappa says into what the browser
 * wants and back.
 *
 * Two shapes meet here and neither is negotiable:
 *
 * * grappa speaks **snake_case options** — `{challenge_id, public_key: {challenge,
 *   rp_id, timeout, user_verification, allow_credentials?}}` — and takes back a
 *   **flat snake_case assertion** (`{challenge_id, raw_id, authenticator_data,
 *   client_data_json, signature, user_handle}`), every binary base64url. Read off
 *   `lib/grappa/accounts/webauthn.ex`: `authenticate/3` keys the ceremony store on
 *   `params["challenge_id"]`, and `verify_assertion/3` decodes exactly those four
 *   fields;
 * * the browser speaks **camelCase and ArrayBuffers**, in
 *   `PublicKeyCredentialRequestOptions` in and a `PublicKeyCredential` out.
 *
 * Everything in this file is pure and takes its `navigator` as an argument where it
 * needs one, because the interesting cases are the ones a desktop app cannot have:
 * no ceremony at all, and an origin the server's RP ID does not cover.
 */

/** One entry of `allow_credentials`, as grappa spells it. */
export interface PasskeyDescriptorWire {
  type: 'public-key';
  id: string;
  transports?: string[];
}

/**
 * `public_key`, the inner half of the options: the W3C members in snake_case.
 * `rp_id` is the server's RP ID, and it is the one field that decides whether the
 * ceremony can run at all on this origin.
 */
export interface PasskeyRequestWire {
  challenge: string;
  rp_id: string;
  timeout?: number;
  user_verification?: string;
  allow_credentials?: PasskeyDescriptorWire[];
}

/** `POST /auth/passkeys/options` — or `passkey_options` inside a 202 login. */
export interface PasskeyOptionsWire {
  challenge_id: string;
  public_key: PasskeyRequestWire;
}

/** What `POST /auth/passkeys/{verify,second-factor}` expects back. */
export interface PasskeyAssertionWire {
  challenge_id: string;
  raw_id: string;
  authenticator_data: string;
  client_data_json: string;
  signature: string;
  user_handle: string | null;
}

const BASE64URL = /^[A-Za-z0-9_-]*={0,2}$/;

/**
 * base64url → bytes. Unpadded, URL-safe alphabet, per RFC 4648 §5.
 *
 * A malformed string throws instead of decoding to nonsense: the bytes go into a
 * cryptographic ceremony, and a silently truncated challenge is a signature the
 * server refuses with no way to tell why.
 */
export function base64urlToBytes(text: string): Uint8Array {
  if (!BASE64URL.test(text)) throw new Error(`not base64url: ${text}`);
  const padded = text.replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(padded.padEnd(Math.ceil(padded.length / 4) * 4, '='));
  return Uint8Array.from(raw, (char) => char.charCodeAt(0));
}

/** bytes → base64url, unpadded: the shape grappa decodes with `Base.url_decode64`. */
export function bytesToBase64url(bytes: Uint8Array): string {
  let raw = '';
  for (const byte of bytes) raw += String.fromCharCode(byte);
  return btoa(raw).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function bufferOf(bytes: Uint8Array): ArrayBuffer {
  // A copy of exactly the bytes: `Uint8Array` may be a view into a larger buffer,
  // and handing the library more bytes than it asked for is not a detail.
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  return copy;
}

/** The container the two ceremonies live on, or nothing off a secure context. */
type CredentialsLike = {
  create?: unknown;
  get?: unknown;
};

/**
 * Can a ceremony run here?
 *
 * `navigator.credentials` is `[SecureContext]`-only, and grappa is self-hosted:
 * an operator serving tazzina over `http://` on a LAN is a supported deployment.
 * The predicate asks the honest question — are the two functions this module calls
 * there — rather than `isSecureContext`, which is the cause and not the symptom.
 */
export function passkeysAvailable(nav?: { credentials?: CredentialsLike }): boolean {
  const credentials = nav?.credentials ?? (globalThis.navigator?.credentials as CredentialsLike);
  return typeof credentials?.create === 'function' && typeof credentials?.get === 'function';
}

/**
 * Does `hostname` fall under the server's RP ID?
 *
 * WebAuthn accepts a credential only on an origin whose registrable domain the RP
 * ID is a suffix of, so `grappa.example.org` with `rp_id: "example.org"` works and
 * `127.0.0.1` — or `tauri://localhost`, whose host is `localhost` — does not. A
 * client served from anywhere else gets a browser `SecurityError` it can do nothing
 * with, so this client checks first and says so in words.
 */
export function rpIdCovers(rpId: string, hostname: string): boolean {
  const rp = rpId.trim().toLowerCase();
  const host = hostname.trim().toLowerCase();
  if (rp === '' || host === '') return false;
  return host === rp || host.endsWith(`.${rp}`);
}

/**
 * Options in, `publicKey` out.
 *
 * The `challenge_id` travels back with the request options rather than being kept
 * beside them: the assertion has to name the ceremony it belongs to, and the pair
 * cannot then be mismatched by a caller juggling two pieces of state.
 */
export function requestFromOptions(options: PasskeyOptionsWire): {
  challengeId: string;
  publicKey: PublicKeyCredentialRequestOptions;
} {
  const wire = options.public_key;
  const publicKey: PublicKeyCredentialRequestOptions = {
    challenge: bufferOf(base64urlToBytes(wire.challenge)),
    rpId: wire.rp_id,
    timeout: wire.timeout,
    userVerification: wire.user_verification as UserVerificationRequirement | undefined,
    allowCredentials: (wire.allow_credentials ?? []).map((item) => ({
      type: item.type,
      id: bufferOf(base64urlToBytes(item.id)),
      ...(item.transports === undefined
        ? {}
        : { transports: item.transports as AuthenticatorTransport[] }),
    })),
  };
  return { challengeId: options.challenge_id, publicKey };
}

/** The credential the browser produced, in the flat snake_case grappa decodes. */
export function assertionFromCredential(
  challengeId: string,
  credential: PublicKeyCredential,
): PasskeyAssertionWire {
  const response = credential.response as AuthenticatorAssertionResponse;
  return {
    challenge_id: challengeId,
    raw_id: bytesToBase64url(new Uint8Array(credential.rawId)),
    authenticator_data: bytesToBase64url(new Uint8Array(response.authenticatorData)),
    client_data_json: bytesToBase64url(new Uint8Array(response.clientDataJSON)),
    signature: bytesToBase64url(new Uint8Array(response.signature)),
    user_handle:
      response.userHandle === null || response.userHandle === undefined
        ? null
        : bytesToBase64url(new Uint8Array(response.userHandle)),
  };
}

/**
 * Run the ceremony and hand back the assertion, or `null` for a cancellation.
 *
 * A user who dismisses the authenticator sheet is not an error: there is nothing to
 * report and nothing to retry on their behalf. Everything else — no container, an
 * RP ID that does not cover this origin, a server that answered no options — is
 * thrown, and the door says it in words.
 */
export async function runCeremony(
  options: PasskeyOptionsWire,
  nav?: { credentials?: CredentialsLike; hostname?: string },
): Promise<PasskeyAssertionWire | null> {
  const origin = nav?.hostname ?? globalThis.location?.hostname ?? '';
  if (!passkeysAvailable(nav)) throw new Error('passkey_unsupported');
  if (!rpIdCovers(options.public_key.rp_id, origin)) throw new Error('passkey_wrong_origin');
  const { challengeId, publicKey } = requestFromOptions(options);
  const credentials = (nav?.credentials ??
    globalThis.navigator.credentials) as CredentialsContainer;
  const credential = (await credentials.get({ publicKey })) as PublicKeyCredential | null;
  if (credential === null) return null;
  return assertionFromCredential(challengeId, credential);
}
