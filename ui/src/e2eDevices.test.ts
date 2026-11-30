import { describe, expect, it } from 'vitest';
import { deviceLabel, devicesInOrder, lastSeen, listedButMissing } from './e2eDevices';

describe('deviceLabel', () => {
  it('uses the did the server derived', () => {
    expect(deviceLabel({ did: 'YcY6_-_L6m8', ed25519: 'abc' })).toBe('YcY6_-_L6m8');
  });

  it('falls back to the key when an older read has no did', () => {
    expect(deviceLabel({ ed25519: 'HSn3NEK6/JE+JxZe0ywk' })).toBe('HSn3NEK6');
  });

  it('answers empty for a row with neither, rather than inventing a name', () => {
    expect(deviceLabel({})).toBe('');
  });
});

describe('lastSeen', () => {
  it('treats null and absent the same, because they are the same answer', () => {
    expect(lastSeen({ last_seen_at: null })).toBeNull();
    expect(lastSeen({})).toBeNull();
  });

  it('keeps the instant when there is one', () => {
    expect(lastSeen({ last_seen_at: '2026-11-30T20:28:41Z' })).toBe('2026-11-30T20:28:41Z');
  });
});

describe('devicesInOrder', () => {
  it('keeps the server order, oldest first', () => {
    const devices = [{ did: 'first' }, { did: 'second' }];
    expect(devicesInOrder(devices).map((row) => row.did)).toEqual(['first', 'second']);
  });

  it('does not mutate, and answers empty for nothing', () => {
    const devices = [{ did: 'a' }];
    devicesInOrder(devices);
    expect(devices).toEqual([{ did: 'a' }]);
    expect(devicesInOrder(undefined)).toEqual([]);
  });
});

describe('listedButMissing', () => {
  it('names a list entry no registered device holds', () => {
    expect(listedButMissing(['k1', 'k2'], [{ ed25519: 'k1' }])).toEqual(['k2']);
  });

  it('says nothing when the two agree', () => {
    expect(listedButMissing(['k1'], [{ ed25519: 'k1' }])).toEqual([]);
    expect(listedButMissing(undefined, undefined)).toEqual([]);
  });
});
