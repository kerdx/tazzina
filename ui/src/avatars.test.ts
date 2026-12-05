import { describe, expect, it } from 'vitest';
import { avatarKey, dataUrlOf, pruneAvatars } from './avatars';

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

describe('pruneAvatars', () => {
  const one = 'data:image/png;base64,AA';
  const two = 'data:image/png;base64,BB';

  it('lets go of a picture no row names any more', () => {
    const cache = { '/networks/1/peer_avatar/a': one, '/networks/1/peer_avatar/b': two };
    expect(pruneAvatars(cache, ['/networks/1/peer_avatar/a'])).toEqual({
      '/networks/1/peer_avatar/a': one,
    });
  });

  it('hands back the same record when every route is still wanted', () => {
    // The caller runs this on every commit: a new object would be a render loop.
    const cache = { '/networks/1/peer_avatar/a': one };
    expect(pruneAvatars(cache, ['/networks/1/peer_avatar/a'])).toBe(cache);
  });

  it('keeps an empty cache empty without churning it', () => {
    const cache = {};
    expect(pruneAvatars(cache, ['/networks/1/peer_avatar/a'])).toBe(cache);
  });

  it('reads the rows the way they spell a route, nulls and spaces included', () => {
    // `meta.avatar_url` is nullable in `whois_bundle`, and the thread hands the
    // value over as it came: a `null` is «no picture», not a route to keep.
    const cache = { '/networks/1/peer_avatar/a': one };
    expect(pruneAvatars(cache, [null, undefined, '', '  ', '/networks/1/peer_avatar/a'])).toBe(
      cache,
    );
  });
});
