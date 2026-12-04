import { afterEach, describe, expect, it, vi } from 'vitest';
import { compose, notifyRemove } from './api';

/**
 * The browser transport, and the one rule both transports share.
 *
 * `call` has two carriers: inside Tauri the command's `Result` decides — an `Err`
 * rejects, an `Ok` is the answer — and over HTTP the status decides, because
 * `crates/tazzina-serve`'s `Failure` keeps the code the door chose. A body is
 * therefore **never** a refusal on its own: `compose::alias` answers `{line, error}`
 * for an alias cycle on a *successful* call, and reading any `error` field as a
 * transport failure made that refusal silent in the browser while the Tauri build
 * printed the sentence.
 *
 * No DOM in this suite: `call` reads `window.__TAURI_INTERNALS__` only to pick a
 * transport, and an empty object is exactly «a browser».
 */

type Sent = { url: string; body: Record<string, unknown> };

/** One faked answer: the status, the body, and the bodies this side sent. */
const answering = (status: number, body: unknown): Sent[] => {
  const sent: Sent[] = [];
  vi.stubGlobal('window', {});
  vi.stubGlobal('fetch', (url: string, init: { body: string }) => {
    sent.push({ url: String(url), body: JSON.parse(init.body) as Record<string, unknown> });
    return Promise.resolve({
      ok: status >= 200 && status < 300,
      status,
      json: () => Promise.resolve(body),
    });
  });
  return sent;
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the transport', () => {
  it('takes a successful answer that carries an `error` key as the answer', async () => {
    // What `compose::alias` says for a cycle: `{line: <as typed>, error: <chain>}`,
    // on a 200, with the reader's own words handed back so the caller can quote them.
    const sent = answering(200, { line: '/a', error: 'alias expansion too deep (chain: a → b)' });
    const answer = await compose<{ line: string; error?: string }>('alias', {
      line: '/a',
      aliases: { a: '/b', b: '/a' },
    });
    expect(answer.error).toBe('alias expansion too deep (chain: a → b)');
    expect(answer.line).toBe('/a');
    // …and it is the door's own route, asked the way the other shell asks it.
    expect(sent).toEqual([
      { url: '/dev/compose', body: { kind: 'alias', args: { line: '/a', aliases: { a: '/b', b: '/a' } } } },
    ]);
  });

  it('keeps a refusal a rejection, with the sentence the door wrote', async () => {
    answering(401, { error: 'invalid_credentials' });
    await expect(compose('alias', { line: '/a', aliases: {} })).rejects.toThrow(
      'invalid_credentials',
    );
  });

  it('says which status it was when the refusal named nothing', async () => {
    // A proxy or an axum body parser can answer a non-2xx with no `error` field; the
    // status is still the fact, and a thrown `undefined` is not a sentence.
    answering(502, {});
    await expect(compose('alias', { line: '/a', aliases: {} })).rejects.toThrow('http 502');
  });
});

describe('notifyRemove', () => {
  it('sends a nick to remove one row, and no nick at all to clear the list', async () => {
    // `tazzina_doors::notify_remove` takes `Option<&str>`: present is one row, absent is
    // `DELETE …/notify`. An absent key is what the Tauri command's `Option<String>`
    // parses as `None`, and a blank nick is a caller's mistake that travels as typed —
    // it must never turn into «svuota la lista» by accident.
    const one = answering(200, { ok: true });
    await notifyRemove('https://grappa.example', 'tok', 'azzurra', 'anna');
    expect(one[0].body).toEqual({
      server: 'https://grappa.example',
      token: 'tok',
      network: 'azzurra',
      nick: 'anna',
    });
    vi.unstubAllGlobals();

    const rest = answering(200, { ok: true });
    await notifyRemove('https://grappa.example', 'tok', 'azzurra');
    await notifyRemove('https://grappa.example', 'tok', 'azzurra', '');
    expect(rest.map((sent) => sent.body)).toEqual([
      { server: 'https://grappa.example', token: 'tok', network: 'azzurra' },
      { server: 'https://grappa.example', token: 'tok', network: 'azzurra', nick: '' },
    ]);
  });
});
