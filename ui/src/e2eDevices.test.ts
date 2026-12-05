import { describe, expect, it } from 'vitest';
import { identityMissing, listedButMissing, listedKeys, sendableDevices } from './e2eDevices';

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

/**
 * The two answers a consent line needs crossed: the devices grappa registered, and the
 * keys the master's signed list vouches for. A `from` that is only registered is a `422`
 * the picker promised nobody would see.
 */
describe('sendableDevices', () => {
  it('offers only the devices the signed list names', () => {
    const devices = [{ ed25519: 'k1' }, { ed25519: 'k2' }];
    expect(sendableDevices(devices, ['k2'])).toEqual([{ ed25519: 'k2' }]);
  });

  it('filters nothing when the list could not be read', () => {
    const devices = [{ ed25519: 'k1' }];
    expect(sendableDevices(devices, undefined)).toEqual(devices);
  });

  it('offers nothing when there is no signed list at all', () => {
    expect(sendableDevices([{ ed25519: 'k1' }], [])).toEqual([]);
  });
});

describe('listedKeys', () => {
  it('is the keys of a list, nothing for a list that does not exist, and unknown for a read that failed', () => {
    expect(listedKeys({ kind: 'keys', keys: ['k1'] })).toEqual(['k1']);
    expect(listedKeys({ kind: 'absent' })).toEqual([]);
    expect(listedKeys({ kind: 'reading' })).toBeUndefined();
    expect(listedKeys({ kind: 'failed', problem: new Error('http 500') })).toBeUndefined();
  });
});
