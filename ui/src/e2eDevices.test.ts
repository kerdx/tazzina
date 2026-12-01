import { describe, expect, it } from 'vitest';
import { listedButMissing } from './e2eDevices';

/**
 * The one question about an identity that needs both reads at once: the signed list names
 * keys, the devices route names `did`s, and a key the list vouches for with no device
 * behind it is a peer encrypting to a key nobody will ever read.
 *
 * Everything a single device answers — its `label`, its `lastSeen`, and the order the
 * server sent them in — is dressed by `tazzina_doors::e2e_lines::with_e2e_devices`, and
 * the Rust tests pin the cases this file used to hold.
 */
describe('listedButMissing', () => {
  it('names a list entry no registered device holds', () => {
    expect(listedButMissing(['k1', 'k2'], [{ ed25519: 'k1' }])).toEqual(['k2']);
  });

  it('says nothing when the two agree', () => {
    expect(listedButMissing(['k1'], [{ ed25519: 'k1' }])).toEqual([]);
    expect(listedButMissing(undefined, undefined)).toEqual([]);
  });
});
