import { describe, expect, it } from 'vitest';
import {
  assertionFromCredential,
  base64urlToBytes,
  bytesToBase64url,
  passkeysAvailable,
  requestFromOptions,
  rpIdCovers,
  runCeremony,
  type PasskeyOptionsWire,
} from './passkeys';

/**
 * The two shapes, pinned.
 *
 * Grappa's half is read off `lib/grappa/accounts/webauthn.ex`:
 * `authentication_options/3` builds `{challenge_id, public_key: {challenge, rp_id,
 * timeout, user_verification, allow_credentials?}}` and `authenticate/3` decodes
 * `challenge_id`, `raw_id`, `authenticator_data`, `client_data_json`, `signature`.
 * The browser's half is the W3C shape, camelCase and `ArrayBuffer`s.
 *
 * The tests that matter are the ones a desktop app actually meets: no
 * `navigator.credentials` off a secure context, and an RP ID that does not cover
 * the page's origin. Both were an uncaught `TypeError` in a client that did not
 * ask first.
 */
const options = (over: Partial<PasskeyOptionsWire> = {}): PasskeyOptionsWire => ({
  challenge_id: 'ch-1',
  public_key: {
    // "hi" — two bytes, the shortest string that still proves the decode.
    challenge: 'aGk',
    rp_id: 'example.org',
    timeout: 300_000,
    user_verification: 'required',
    ...(over.public_key ?? {}),
  },
  ...over,
});

const credential = (over: Record<string, unknown> = {}) =>
  ({
    rawId: Uint8Array.from([1, 2, 3]).buffer,
    response: {
      authenticatorData: Uint8Array.from([4, 5]).buffer,
      clientDataJSON: Uint8Array.from([123, 125]).buffer,
      signature: Uint8Array.from([250, 251, 252]).buffer,
      userHandle: null,
    },
    ...over,
  }) as unknown as PublicKeyCredential;

describe('base64url', () => {
  it('decodes the URL-safe alphabet, unpadded', () => {
    // 0xfb 0xff is " jul" in base64url: `-_8`, which standard base64 never spells.
    expect(Array.from(base64urlToBytes('-_8'))).toEqual([0xfb, 0xff]);
    expect(Array.from(base64urlToBytes('aGk'))).toEqual([0x68, 0x69]);
    expect(Array.from(base64urlToBytes(''))).toEqual([]);
  });

  it('encodes without padding and without + or /', () => {
    expect(bytesToBase64url(Uint8Array.from([0xfb, 0xff]))).toBe('-_8');
    expect(bytesToBase64url(Uint8Array.from([0x68, 0x69]))).toBe('aGk');
    expect(bytesToBase64url(new Uint8Array())).toBe('');
  });

  it('round-trips every length that changes the padding', () => {
    for (let length = 0; length < 8; length += 1) {
      const bytes = Uint8Array.from({ length }, (_, index) => (index * 37 + 11) % 256);
      expect(Array.from(base64urlToBytes(bytesToBase64url(bytes)))).toEqual(Array.from(bytes));
    }
  });

  it('refuses a string that is not base64url instead of decoding nonsense', () => {
    expect(() => base64urlToBytes('not base64!')).toThrow(/not base64url/);
  });
});

describe('passkeysAvailable', () => {
  it('is false when the container is withheld, which is what a plain-http origin does', () => {
    expect(passkeysAvailable({})).toBe(false);
    expect(passkeysAvailable({ credentials: {} })).toBe(false);
  });

  it('is true only when both ceremonies are callable', () => {
    expect(passkeysAvailable({ credentials: { create() {}, get() {} } })).toBe(true);
    expect(passkeysAvailable({ credentials: { create() {} } })).toBe(false);
  });
});

describe('rpIdCovers', () => {
  it('accepts the RP ID itself and anything under it', () => {
    expect(rpIdCovers('example.org', 'example.org')).toBe(true);
    expect(rpIdCovers('example.org', 'grappa.example.org')).toBe(true);
    expect(rpIdCovers('example.org', 'chat.grappa.example.org')).toBe(true);
  });

  it('refuses a lookalike suffix and a host the RP ID does not cover', () => {
    // `notexample.org` ends with `example.org` as a string but not as a label.
    expect(rpIdCovers('example.org', 'notexample.org')).toBe(false);
    expect(rpIdCovers('example.org', 'localhost')).toBe(false);
    expect(rpIdCovers('example.org', '127.0.0.1')).toBe(false);
  });

  it('is case-insensitive and refuses the empty side', () => {
    expect(rpIdCovers('Example.ORG', 'grappa.example.org')).toBe(true);
    expect(rpIdCovers('', 'example.org')).toBe(false);
    expect(rpIdCovers('example.org', '')).toBe(false);
  });
});

describe('requestFromOptions', () => {
  it('decodes the challenge and carries the challenge id along', () => {
    const { challengeId, publicKey } = requestFromOptions(options());
    expect(challengeId).toBe('ch-1');
    expect(Array.from(new Uint8Array(publicKey.challenge as ArrayBuffer))).toEqual([0x68, 0x69]);
    expect(publicKey.rpId).toBe('example.org');
    expect(publicKey.userVerification).toBe('required');
    expect(publicKey.timeout).toBe(300_000);
  });

  it('has no allowCredentials when the server exposed none, which passwordless never does', () => {
    expect(requestFromOptions(options()).publicKey.allowCredentials).toEqual([]);
  });

  it('decodes each descriptor id and keeps its transports', () => {
    const { publicKey } = requestFromOptions(
      options({
        public_key: {
          challenge: 'aGk',
          rp_id: 'example.org',
          allow_credentials: [
            { type: 'public-key', id: 'AQID', transports: ['internal', 'hybrid'] },
            { type: 'public-key', id: '-_8' },
          ],
        },
      }),
    );
    const [first, second] = publicKey.allowCredentials ?? [];
    expect(first.type).toBe('public-key');
    expect(Array.from(new Uint8Array(first.id as ArrayBuffer))).toEqual([1, 2, 3]);
    expect(first.transports).toEqual(['internal', 'hybrid']);
    expect(Array.from(new Uint8Array(second.id as ArrayBuffer))).toEqual([0xfb, 0xff]);
    // Absent, not an empty array: the library has to see "not told" as not told.
    expect('transports' in second).toBe(false);
  });
});

describe('assertionFromCredential', () => {
  it('spells the credential the flat snake_case grappa decodes', () => {
    expect(assertionFromCredential('ch-1', credential())).toEqual({
      challenge_id: 'ch-1',
      raw_id: 'AQID',
      authenticator_data: 'BAU',
      client_data_json: 'e30',
      signature: '-vv8',
      user_handle: null,
    });
  });

  it('carries a user handle only when the authenticator gave one', () => {
    const withHandle = credential({
      response: {
        authenticatorData: Uint8Array.from([1]).buffer,
        clientDataJSON: Uint8Array.from([1]).buffer,
        signature: Uint8Array.from([1]).buffer,
        userHandle: Uint8Array.from([9, 9]).buffer,
      },
    });
    expect(assertionFromCredential('ch-2', withHandle).user_handle).toBe('CQk');
  });
});

describe('runCeremony', () => {
  const quiet = { hostname: 'grappa.example.org', credentials: { create() {}, get() {} } };

  it('refuses off a secure context with a reason, not a TypeError', async () => {
    await expect(runCeremony(options(), { hostname: 'grappa.example.org' })).rejects.toThrow(
      'passkey_unsupported',
    );
  });

  it('refuses when the RP ID does not cover this origin', async () => {
    await expect(runCeremony(options(), { ...quiet, hostname: '127.0.0.1' })).rejects.toThrow(
      'passkey_wrong_origin',
    );
  });

  it('hands the browser decoded options and returns the assertion', async () => {
    let asked: PublicKeyCredentialRequestOptions | null = null;
    const nav = {
      hostname: 'grappa.example.org',
      credentials: {
        create() {},
        get: async ({ publicKey }: { publicKey: PublicKeyCredentialRequestOptions }) => {
          asked = publicKey;
          return credential();
        },
      },
    };
    const assertion = await runCeremony(options(), nav);
    expect(asked).not.toBeNull();
    expect(Array.from(new Uint8Array(asked!.challenge as ArrayBuffer))).toEqual([0x68, 0x69]);
    expect(assertion?.challenge_id).toBe('ch-1');
    expect(assertion?.raw_id).toBe('AQID');
  });

  it('answers null for a dismissed sheet: a cancellation is not a failure', async () => {
    const nav = { ...quiet, credentials: { create() {}, get: async () => null } };
    expect(await runCeremony(options(), nav)).toBeNull();
  });
});
