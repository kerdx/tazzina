import { describe, expect, it } from 'vitest';
import { signIn } from './signin';

describe('signIn', () => {
  it('sends the nick and the password as they were typed', () => {
    expect(signIn({ credential: 'password', identifier: 'azzurra', secret: 's3greto' })).toEqual({
      identifier: 'azzurra',
      password: 's3greto',
      incognito: false,
    });
  });

  it('makes a guest out of a blank password, as an empty string', () => {
    // Measured: a blank is what turns the answer into a visitor subject. An
    // absent key or a `null` would be two other requests.
    expect(
      signIn({ credential: 'password', identifier: 'probe', secret: 'ignored', guest: true }),
    ).toEqual({ identifier: 'probe', password: '', incognito: false });
  });

  it('carries the ephemeral flag on the password door only', () => {
    expect(signIn({ credential: 'password', identifier: 'x', secret: 'y', incognito: true })).toEqual(
      { identifier: 'x', password: 'y', incognito: true },
    );
    // A per-client token has no session of its own to delete.
    expect(signIn({ credential: 'token', identifier: 'laptop', secret: 'tok', incognito: true })).toEqual(
      { identifier: 'laptop', password: 'tok', incognito: false },
    );
  });

  it('names a token login `token` when no label was given', () => {
    expect(signIn({ credential: 'token', identifier: '', secret: 'tok' })).toEqual({
      identifier: 'token',
      password: 'tok',
      incognito: false,
    });
  });
});
