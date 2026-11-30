import { afterEach, describe, expect, it, vi } from 'vitest';
import { networkPassword, serverPass } from './api';

/**
 * The two secrets are write-only at the wire, and each has one rule that a
 * spread can silently get wrong: the services password is *required* (a blank
 * one is a 400 upstream, never «clear it»), and the server password is
 * addressed by presence — an absent key *reads*, `""` *clears*.
 *
 * Read off `networks_controller.ex`: `server_pass_params` defaults the key to
 * nothing so the action can tell the read from the write, and `password` is
 * fetched with `fetch!` and refused when blank.
 */

type Sent = { url: string; body: Record<string, unknown> };

const capture = (answer: unknown = {}): Sent[] => {
  const sent: Sent[] = [];
  // The suite runs without a DOM: `call` only reads `window.__TAURI_INTERNALS__`
  // to pick its transport, and an empty object is exactly «a browser».
  vi.stubGlobal('window', {});
  vi.stubGlobal('fetch', (url: string, init: { body: string }) => {
    sent.push({ url: String(url), body: JSON.parse(init.body) as Record<string, unknown> });
    return Promise.resolve({ ok: true, json: () => Promise.resolve(answer) });
  });
  return sent;
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('serverPass', () => {
  it('reads with no `server_pass` key at all: absent is the read', async () => {
    const sent = capture({ server_pass_set: true });
    const answer = await serverPass('https://grappa.example', 'tok', 'azzurra');
    expect(sent).toHaveLength(1);
    expect(sent[0].url).toBe('/dev/server_pass');
    expect('server_pass' in sent[0].body).toBe(false);
    expect(answer.server_pass_set).toBe(true);
  });

  it('clears with the empty string, which is not the same as silence', async () => {
    const sent = capture({ server_pass_set: false });
    await serverPass('https://grappa.example', 'tok', 'azzurra', '');
    expect(sent[0].body.server_pass).toBe('');
  });

  it('sets the token it was given, and the answer is set-ness alone', async () => {
    const sent = capture({ server_pass_set: true });
    await serverPass('https://grappa.example', 'tok', 'azzurra', 's3greto');
    expect(sent[0].body).toMatchObject({
      server: 'https://grappa.example',
      token: 'tok',
      network: 'azzurra',
      server_pass: 's3greto',
    });
  });
});

describe('networkPassword', () => {
  it('goes through the network door with `kind`, and never as a read', async () => {
    const sent = capture({ network: 'azzurra' });
    await networkPassword('https://grappa.example', 'tok', 'azzurra', 'nuova');
    expect(sent[0].url).toBe('/dev/network');
    expect(sent[0].body).toMatchObject({
      network: 'azzurra',
      kind: 'password',
      password: 'nuova',
    });
  });
});
