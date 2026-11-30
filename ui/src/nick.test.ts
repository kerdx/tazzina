import { afterEach, describe, expect, it, vi } from 'vitest';
import { nickSet } from './api';

/**
 * `POST /networks/:slug/nick` — the rename of the **live session**.
 *
 * Read off `nick_controller.ex`: the body is one key, `{"nick": "…"}`, and the
 * answer is `202 {"ok": true}` — not a credential, because nothing was stored.
 * The settings pane's other nick write (`PATCH …/identity`) carries three
 * optional keys and answers the credential; confusing the two would reconnect a
 * session the reader only meant to rename.
 */

type Sent = { url: string; body: Record<string, unknown> };

const capture = (answer: unknown = {}): Sent[] => {
  const sent: Sent[] = [];
  // No DOM in this suite: `call` reads `window.__TAURI_INTERNALS__` only to pick
  // a transport, and an empty object is exactly «a browser».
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

describe('nickSet', () => {
  it('sends only the nick and the network, never the identity triple', async () => {
    const sent = capture({ ok: true });
    await nickSet('https://grappa.example', 'tok', 'azzurra', 'tazzina2');
    expect(sent).toHaveLength(1);
    expect(sent[0].url).toBe('/dev/nick');
    expect(sent[0].body).toEqual({
      server: 'https://grappa.example',
      token: 'tok',
      network: 'azzurra',
      nick: 'tazzina2',
    });
  });

  it('answers the ack, which says the frame went out and nothing more', async () => {
    capture({ ok: true });
    await expect(nickSet('https://grappa.example', 'tok', 'azzurra', 'x')).resolves.toEqual({
      ok: true,
    });
  });
});
