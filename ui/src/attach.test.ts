import { afterEach, describe, expect, it, vi } from 'vitest';
import { sessionAttach } from './api';

/**
 * `POST /session/networks` — one more network on this identity.
 *
 * Read off `session_controller.ex` (#481): body `{"network": "<slug>"}`, answer
 * **204 with no body**, so there is nothing to parse and the door's `{ok: true}`
 * is the only thing the screen sees. The refusals are ordinary answers, and they
 * are measured on the local instance: a network the subject already holds comes
 * back `403 network_not_visitor_enabled` (the operator's allowlist resolves
 * before the duplicate check), a slug the deployment has never heard of
 * `503 network_unconfigured`.
 */

type Sent = { url: string; body: Record<string, unknown> };

const capture = (answer: unknown = { ok: true }): Sent[] => {
  const sent: Sent[] = [];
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

describe('sessionAttach', () => {
  it('sends the slug the reader typed and nothing else', async () => {
    const sent = capture();
    await sessionAttach('https://grappa.example', 'tok', 'azzurra');
    expect(sent[0].url).toBe('/dev/session_attach');
    expect(sent[0].body).toEqual({
      server: 'https://grappa.example',
      token: 'tok',
      network: 'azzurra',
    });
  });

  it('answers the ack, which says the request was taken and no more', async () => {
    capture({ ok: true });
    await expect(sessionAttach('https://grappa.example', 'tok', 'azzurra')).resolves.toEqual({
      ok: true,
    });
  });
});
