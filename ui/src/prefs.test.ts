import { afterEach, describe, expect, it, vi } from 'vitest';
import { peerProfiles, uploadConfirm, uploadTtl } from './api';

/**
 * The three per-identity settings of `/me/settings/*`, as the wire states them
 * (`user_settings_json.ex`, and the router's own comment on each pair):
 *
 * * `upload-ttl-seconds` → `{upload_ttl_seconds}`, where **`null` is a value** —
 *   the sentinel «use the host's default» — and a positive integer up to a year
 *   is the other legal answer;
 * * `show-peer-profiles` → `{show_peer_profiles}`, one boolean;
 * * `upload-confirm-enabled` → `{upload_confirm_enabled}`, one boolean.
 *
 * The rule these tests pin is the one a spread can get wrong: an **absent** key
 * is the read, and `null` is a write that clears. Turning the second into the
 * first would silently read instead of clearing, and the screen would look like
 * it saved.
 */

type Sent = { url: string; body: Record<string, unknown> };

const capture = (answer: unknown = {}): Sent[] => {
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

describe('uploadTtl', () => {
  it('reads with no key at all', async () => {
    const sent = capture({ upload_ttl_seconds: 86_400 });
    const answer = await uploadTtl('https://grappa.example', 'tok');
    expect(sent[0].url).toBe('/dev/prefs');
    expect(sent[0].body).toMatchObject({ kind: 'ttl' });
    expect('upload_ttl_seconds' in sent[0].body).toBe(false);
    expect(answer.upload_ttl_seconds).toBe(86_400);
  });

  it('clears with null, which is a value and not silence', async () => {
    const sent = capture({ upload_ttl_seconds: null });
    const answer = await uploadTtl('https://grappa.example', 'tok', null);
    expect('upload_ttl_seconds' in sent[0].body).toBe(true);
    expect(sent[0].body.upload_ttl_seconds).toBeNull();
    expect(answer.upload_ttl_seconds).toBeNull();
  });

  it('pins a number', async () => {
    const sent = capture({ upload_ttl_seconds: 604_800 });
    await uploadTtl('https://grappa.example', 'tok', 604_800);
    expect(sent[0].body.upload_ttl_seconds).toBe(604_800);
  });
});

describe('the two switches', () => {
  it('read with no key, and write the boolean they were given', async () => {
    const read = capture({ show_peer_profiles: false });
    await peerProfiles('https://grappa.example', 'tok');
    expect('show_peer_profiles' in read[0].body).toBe(false);

    const write = capture({ show_peer_profiles: true });
    await peerProfiles('https://grappa.example', 'tok', true);
    expect(write[0].body).toMatchObject({ kind: 'peer_profiles', show_peer_profiles: true });
  });

  it('keep «false» a request, so a switch can be turned off', async () => {
    // `false` is falsy: a spread written with `||` would drop it and the PUT
    // would turn into a GET — the switch would flip back on the next open.
    const sent = capture({ upload_confirm_enabled: false });
    await uploadConfirm('https://grappa.example', 'tok', false);
    expect(sent[0].body).toMatchObject({ kind: 'upload_confirm', upload_confirm_enabled: false });
  });
});
