import { describe, expect, it } from 'vitest';
import { muteEntry, muteKey } from './mute';

/**
 * `notification_prefs.muted_targets` (grappa #866).
 *
 * The map is `"<network>/<target>" → {"until": unix_seconds | null}`: one builder
 * and one decoder in grappa (`ChannelKey`), and a key with no separator is the
 * pre-#1038 bare shape the write boundary rewrites rather than accepts.
 */
describe('muteKey', () => {
  it('prefixes the target with its network, as grappa spells it', () => {
    expect(muteKey('azzurra', '#tazzina')).toBe('azzurra/#tazzina');
    // A DM is a target too, and a nick has no `#` to give it away.
    expect(muteKey('azzurra', 'vjt')).toBe('azzurra/vjt');
  });

  it('always carries the separator', () => {
    expect(muteKey('azzurra', '#tazzina')).toContain('/');
  });
});

describe('muteEntry', () => {
  it('says «for good» with a null, never with a zero', () => {
    // `null` is a permanent mute; `0` would be an instant in 1970, i.e. an entry
    // the reader drops as elapsed on the very next read.
    expect(muteEntry(null)).toEqual({ until: null });
    expect(muteEntry(1_700_000_000)).toEqual({ until: 1_700_000_000 });
  });
});
