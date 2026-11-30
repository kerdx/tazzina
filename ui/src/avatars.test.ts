import { describe, expect, it } from 'vitest';
import { avatarKey, dataUrlOf } from './avatars';

describe('dataUrlOf', () => {
  it('says the mime the server named, not one guessed from the bytes', () => {
    // The route answers `nosniff` and a `content-type`, so the header is the
    // truth; a client that sniffed could disagree with the file it stored.
    expect(dataUrlOf({ mime: 'image/webp', data_b64: 'AAAA' })).toBe(
      'data:image/webp;base64,AAAA',
    );
  });

  it('keeps an odd mime as it came', () => {
    expect(dataUrlOf({ mime: 'application/octet-stream', data_b64: '' })).toBe(
      'data:application/octet-stream;base64,',
    );
  });
});

describe('avatarKey', () => {
  it('is the route itself, because a nick collides across networks', () => {
    expect(avatarKey('/networks/3/peer_avatar/ab12')).toBe('/networks/3/peer_avatar/ab12');
  });

  it('has nothing to file when the wire sent no route', () => {
    // `avatar_url` is nullable in `whois_bundle`: «not cached yet» is a value.
    expect(avatarKey(null)).toBeNull();
    expect(avatarKey(undefined)).toBeNull();
    expect(avatarKey('')).toBeNull();
    expect(avatarKey('   ')).toBeNull();
  });
});
