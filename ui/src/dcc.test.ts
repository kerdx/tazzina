import { describe, expect, it } from 'vitest';
import { NO_OFFERS, dccWindowOf, foldDcc, mergeOffers } from './dcc';

/**
 * `dcc_offer` / `dcc_offer_resolved`, read off `CLIENT_PROTOCOL.md` §4b:
 *
 * ```json
 * {"kind": "dcc_offer", "network": "azzurra", "channel": "$server",
 *  "offer_id": "n4xk…", "from": "alice", "filename": "holiday.jpg", "size": 12345}
 * {"kind": "dcc_offer_resolved", "network": "azzurra", "channel": "$server",
 *  "offer_id": "n4xk…", "resolution": "accepted"}
 * ```
 *
 * The three rules that cost a bug when guessed are pinned here: an offer is not
 * window state (it is filed under the window the payload names), a resolution is
 * the only signal on every device (so the removal does not care what this client
 * clicked), and a repeat of the same handle replaces rather than duplicates.
 */
const offer = (over: Record<string, unknown> = {}) => ({
  kind: 'dcc_offer',
  network: 'azzurra',
  channel: '$server',
  offer_id: 'n4xk',
  from: 'alice',
  filename: 'holiday.jpg',
  size: 12_345,
  ...over,
});

describe('dccWindowOf', () => {
  it('is the window the payload names, and never a new one', () => {
    expect(dccWindowOf(offer())).toBe('azzurra/$server');
    expect(dccWindowOf(offer({ channel: '#tazzina' }))).toBe('azzurra/#tazzina');
  });

  it('answers nothing when the frame does not say where to draw', () => {
    expect(dccWindowOf(offer({ channel: undefined }))).toBeNull();
    expect(dccWindowOf(offer({ network: '' }))).toBeNull();
  });
});

describe('foldDcc', () => {
  it('files an offer under its window', () => {
    const state = foldDcc(NO_OFFERS, offer());
    expect(state['azzurra/$server']).toHaveLength(1);
    expect(state['azzurra/$server'][0]).toMatchObject({ offer_id: 'n4xk', from: 'alice' });
  });

  it('replaces a repeated handle instead of drawing it twice', () => {
    // The after-join snapshot re-pushes every held offer as the SAME payload.
    const once = foldDcc(NO_OFFERS, offer());
    const twice = foldDcc(once, offer());
    expect(twice['azzurra/$server']).toHaveLength(1);
  });

  it('takes a resolved offer down, whatever the reason', () => {
    const withOne = foldDcc(NO_OFFERS, offer());
    for (const resolution of ['accepted', 'refused', 'expired']) {
      const after = foldDcc(withOne, {
        kind: 'dcc_offer_resolved',
        network: 'azzurra',
        channel: '$server',
        offer_id: 'n4xk',
        resolution,
      });
      expect(after['azzurra/$server']).toBeUndefined();
    }
  });

  it('leaves other windows alone when one resolves', () => {
    const both = foldDcc(foldDcc(NO_OFFERS, offer()), offer({ channel: '#tazzina', offer_id: 'b7' }));
    const after = foldDcc(both, {
      kind: 'dcc_offer_resolved',
      network: 'azzurra',
      channel: '#tazzina',
      offer_id: 'b7',
    });
    expect(after['azzurra/#tazzina']).toBeUndefined();
    expect(after['azzurra/$server']).toHaveLength(1);
  });

  it('drops an offer with no handle: a button that cannot answer is not a banner', () => {
    expect(foldDcc(NO_OFFERS, offer({ offer_id: undefined }))).toBe(NO_OFFERS);
    expect(foldDcc(NO_OFFERS, offer({ offer_id: '' }))).toBe(NO_OFFERS);
  });

  it('ignores a kind it was not asked about', () => {
    expect(foldDcc(NO_OFFERS, offer({ kind: 'dcc_offer_resolved' }))).toBe(NO_OFFERS);
  });
});

describe('mergeOffers', () => {
  it('keeps one banner per handle, with the live one winning', () => {
    const live = [{ offer_id: 'a', from: 'alice' }];
    const cold = [
      { offer_id: 'a', from: 'alice (vecchio)' },
      { offer_id: 'b', from: 'bob' },
    ];
    expect(mergeOffers(live, cold).map((row) => `${row.offer_id}:${row.from}`)).toEqual([
      'a:alice',
      'b:bob',
    ]);
  });

  it('is the cold list when nothing arrived live', () => {
    const cold = [{ offer_id: 'b' }];
    expect(mergeOffers([], cold)).toEqual(cold);
  });
});
