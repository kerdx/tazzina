import { describe, expect, it } from 'vitest';
import {
  announce,
  arrivingCount,
  arrivingOf,
  arrivalKey,
  dropReason,
  droppedOf,
  lostOf,
  resolve,
} from './e2eTraffic';

describe('an announcement on the first line of a multi-line message', () => {
  it('carries the peer, the two devices and the msgid — and no text', () => {
    expect(
      arrivingOf({
        kind: 'e2e_incoming',
        network: 'azzurra',
        from: 'vjt-claude',
        from_did: 'AaZaARRDyBk',
        to: '*',
        msgid: 'q83vEjRWeJA',
      }),
    ).toEqual({
      network: 'azzurra',
      from: 'vjt-claude',
      fromDid: 'AaZaARRDyBk',
      to: '*',
      msgid: 'q83vEjRWeJA',
    });
  });

  it('refuses a frame without the three fields it cannot do without', () => {
    // No msgid means nothing to correlate the message with; no `from_did` means
    // nothing to pin. Both are holes a client would fill by guessing.
    expect(arrivingOf({ network: 'azzurra', from_did: 'x', msgid: '' })).toBeNull();
    expect(arrivingOf({ network: 'azzurra', msgid: 'm' })).toBeNull();
    expect(arrivingOf(null)).toBeNull();
  });

  it('is keyed by sender and msgid together, because a msgid is per sender', () => {
    expect(arrivalKey({ fromDid: 'aa', msgid: 'm1' })).toBe('aa/m1');
  });
});

describe('the announcement set', () => {
  const one = { network: 'azzurra', from: 'vjt', fromDid: 'aa', to: '*', msgid: 'm1' };

  it('holds one entry per announcement, and a repeat changes nothing', () => {
    const first = announce({}, one);
    expect(arrivingCount(first, 'azzurra')).toBe(1);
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
    const lost = lostOf({ network: 'azzurra', from_did: 'aa', to: '*', msgid: 'm1' });
    expect(lost).not.toBeNull();
    expect(arrivingCount(resolve(open, lost!), 'azzurra')).toBe(0);
  });

  it('ignores a close for something that was never open', () => {
    const empty = {};
    expect(resolve(empty, one)).toBe(empty);
    const other = announce({}, { ...one, msgid: 'm2' });
    expect(resolve(other, one)).toBe(other);
  });

  it('reads a loss without a nick, because the server no longer has one', () => {
    expect(lostOf({ kind: 'e2e_incoming_lost', network: 'azzurra', from_did: 'aa', to: '*', msgid: 'm1' })).toEqual({
      network: 'azzurra',
      fromDid: 'aa',
      to: '*',
      msgid: 'm1',
    });
  });
});

describe('a send of ours that fell after its 202', () => {
  it('names the peer, the msgid and why', () => {
    expect(
      droppedOf({
        kind: 'e2e_send_dropped',
        network: 'azzurra',
        target: 'vjt-claude',
        msgid: 'Zm9vYmFyMDE',
        reason: 'late',
      }),
    ).toEqual({
      network: 'azzurra',
      target: 'vjt-claude',
      msgid: 'Zm9vYmFyMDE',
      reason: 'troppo tardi per la sua scadenza',
    });
  });

  it('explains the three reasons the wire has', () => {
    expect(dropReason('send_failed')).toMatch(/socket/);
    expect(dropReason('session_ended')).toMatch(/sessione/);
  });

  it('prints a reason it does not know as the token itself', () => {
    // The reasons are a closed set; a new one is data, and «failed» alone would
    // throw away the only difference the server made.
    expect(dropReason('something_new')).toBe('something_new');
    expect(dropReason(undefined)).toBe('');
  });

  it('refuses a frame with no msgid, because there is nothing to correlate', () => {
    expect(droppedOf({ kind: 'e2e_send_dropped', network: 'azzurra', target: 'vjt' })).toBeNull();
  });
});
