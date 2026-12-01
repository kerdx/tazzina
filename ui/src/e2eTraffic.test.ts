import { describe, expect, it } from 'vitest';
import { arrivingCount, announce, dropReason, resolve } from './e2eTraffic';

/**
 * What is still the webview's about the E2E traffic: the set of announcements that are
 * open, and the words for a reason a send fell.
 *
 * The frames themselves are read by `tazzina_core::digest` — an announcement, a loss, a
 * drop and the key the first two share — and the Rust tests pin those cases, including
 * the ones these tests used to hold.
 */
describe('the announcement set', () => {
  const one = { network: 'azzurra', from: 'vjt', fromDid: 'aa', to: '*', msgid: 'm1' };

  it('holds one entry per announcement keyed by sender and msgid, so a repeat changes nothing', () => {
    // A msgid is unique per sender, so the key is the pair: `aa/m1`.
    const first = announce({}, one);
    expect(arrivingCount(first, 'azzurra')).toBe(1);
    expect(Object.keys(first.azzurra)).toEqual(['aa/m1']);
    // Delivery is at-least-once: the same announcement twice is the same entry.
    expect(announce(first, one)).toBe(first);
  });

  it('counts per network, so two networks never pool their counts', () => {
    const two = announce(announce({}, one), { ...one, network: 'libera' });
    expect(arrivingCount(two, 'azzurra')).toBe(1);
    expect(arrivingCount(two, 'libera')).toBe(1);
    expect(arrivingCount(two, 'nonesuch')).toBe(0);
  });

  it('is closed by the message that lands, and by a loss', () => {
    const open = announce({}, one);
    // The message closes it…
    expect(arrivingCount(resolve(open, one), 'azzurra')).toBe(0);
    // …and so does a `_lost`, which carries no nick but the same two fields.
    expect(arrivingCount(resolve(open, { network: 'azzurra', fromDid: 'aa', msgid: 'm1' }), 'azzurra')).toBe(0);
  });

  it('ignores a close for something that was never open', () => {
    const empty = {};
    expect(resolve(empty, one)).toBe(empty);
    const other = announce({}, { ...one, msgid: 'm2' });
    expect(resolve(other, one)).toBe(other);
  });
});

describe('a send of ours that fell after its 202', () => {
  it('explains the three reasons the wire has', () => {
    expect(dropReason('late')).toMatch(/scadenza/);
    expect(dropReason('send_failed')).toMatch(/socket/);
    expect(dropReason('session_ended')).toMatch(/sessione/);
  });

  it('prints a reason it does not know as the token itself', () => {
    // The reasons are a closed set; a new one is data, and «failed» alone would throw away
    // the only difference the server made.
    expect(dropReason('something_new')).toBe('something_new');
    expect(dropReason(undefined)).toBe('');
  });
});
