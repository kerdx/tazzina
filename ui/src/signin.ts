/**
 * What the door sends when the button is pressed: the credential, and whether
 * the session should be ephemeral.
 *
 * A **guest** is a login with a blank password — the server answers a `visitor`
 * subject for `{"identifier": nick, "password": ""}` (measured against a live
 * grappa, 2026-12-01) — so the blank travels as an empty string and never as a
 * missing field: `password: null` and an absent key are two other requests.
 *
 * A token is a credential of its own. It has no second factor to ask about and
 * no session of the account's to make ephemeral, so the flag does not apply.
 */
export type SignIn = { identifier: string; password: string; incognito: boolean };

export type DoorCredential = 'token' | 'password';

export function signIn(args: {
  credential: DoorCredential;
  identifier: string;
  secret: string;
  guest?: boolean;
  incognito?: boolean;
}): SignIn {
  const { credential, identifier, secret, guest = false, incognito = false } = args;
  if (credential === 'token') {
    // An empty label is the word the CLI sends: the token is the credential,
    // the identifier is only the name it is logged under.
    return { identifier: identifier || 'token', password: secret, incognito: false };
  }
  return { identifier, password: guest ? '' : secret, incognito };
}
