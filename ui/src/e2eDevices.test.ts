import { describe, expect, it } from 'vitest';
import { identityMissing, listedButMissing } from './e2eDevices';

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

/**
 * A refusal and a state look the same through `catch`: both are strings. Reading «404»
 * as anything but «no identity yet» tells a reader their identity is gone, and reading
 * anything else as «no identity yet» hides the refusal that would explain it.
 */
describe('identityMissing', () => {
  it('is the 404 the server answers for an account with no identity', () => {
    expect(identityMissing(new Error('404: not_found'))).toBe(true);
    expect(identityMissing('not_found')).toBe(true);
  });

  it('is not a refusal to read', () => {
    expect(identityMissing(new Error('403: client_token_scope'))).toBe(false);
    expect(identityMissing(new Error('error sending request for url (…)'))).toBe(false);
    expect(identityMissing(new Error('http 500'))).toBe(false);
  });
});
