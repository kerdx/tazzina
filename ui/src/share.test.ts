import { describe, expect, it } from 'vitest';
import { tokenOfLink } from './share';

/**
 * Read off `share_token_controller.ex`: the token rides the URL **fragment**,
 * `https://<host>/share#<token>`, because a share link is a credential and the
 * fragment is the one part of a URL the browser never sends.
 *
 * These are the shapes a reader can actually paste, and each has one right
 * answer — including the ones that must give nothing back, because a client that
 * invents a token out of a page URL sends a request that cannot succeed and
 * blames the wrong thing for it.
 */
describe('tokenOfLink', () => {
  it('takes the fragment, which is where the server puts the credential', () => {
    expect(tokenOfLink('https://grappa.example/share#SFMyNTY.abc.def')).toBe('SFMyNTY.abc.def');
  });

  it('keeps a fragment whole when the token itself carries a `#`', () => {
    expect(tokenOfLink('https://grappa.example/share#aa#bb')).toBe('aa#bb');
  });

  it('accepts a bare token, for a reader who copied that instead of the link', () => {
    expect(tokenOfLink('  SFMyNTY.abc.def  ')).toBe('SFMyNTY.abc.def');
  });

  it('accepts a hand-built `?token=`, decoded', () => {
    expect(tokenOfLink('https://grappa.example/share?token=a%2Bb')).toBe('a+b');
  });

  it('prefers the fragment when a link carries both', () => {
    expect(tokenOfLink('https://grappa.example/share?token=stale#fresh')).toBe('fresh');
  });

  it('answers nothing for a page URL, an empty link and a blank', () => {
    expect(tokenOfLink('https://grappa.example/share')).toBe('');
    expect(tokenOfLink('https://grappa.example/share#')).toBe('');
    expect(tokenOfLink('')).toBe('');
    expect(tokenOfLink('   ')).toBe('');
  });
});
