import { describe, expect, it } from 'vitest';
import { linkHref, linkLabel } from './links';

// The contract: only `http` and `https` reach the browser, and the sentence's
// punctuation is never part of the address.

describe('linkHref', () => {
  it('keeps http and https exactly as the sender wrote them', () => {
    expect(linkHref('https://x.test/a')).toBe('https://x.test/a');
    expect(linkHref('http://127.0.0.1:4000/uploads/a.png')).toBe(
      'http://127.0.0.1:4000/uploads/a.png',
    );
    // Uppercase is the same scheme, and normalising the case would edit the text.
    expect(linkHref('HTTPS://x.test/a')).toBe('HTTPS://x.test/a');
  });

  it('leaves the sentence’s punctuation out of the address', () => {
    expect(linkHref('https://x.test/a.')).toBe('https://x.test/a');
    expect(linkHref('https://x.test/a),')).toBe('https://x.test/a');
    expect(linkHref('https://x.test/a?b=1#c!')).toBe('https://x.test/a?b=1#c');
  });

  it('refuses the schemes that are not a place on the web', () => {
    for (const raw of [
      'javascript:alert(1)',
      'JavaScript:alert(1)',
      'data:text/html,<b>x</b>',
      'file:///etc/passwd',
      'ftp://x.test/a',
      'mailto:someone@x.test',
    ]) {
      expect(linkHref(raw), raw).toBeNull();
    }
  });

  it('refuses what only looks like an address', () => {
    expect(linkHref('http://')).toBeNull();
    expect(linkHref('https://')).toBeNull();
    expect(linkHref('/uploads/a.png')).toBeNull();
    expect(linkHref('x.test/a')).toBeNull();
    expect(linkHref('https://')).toBeNull();
    expect(linkHref('vedi #tazzina')).toBeNull();
  });
});

describe('linkLabel', () => {
  it('drops the scheme and nothing else', () => {
    expect(linkLabel('https://x.test/a')).toBe('x.test/a');
    expect(linkLabel('HTTP://x.test/a')).toBe('x.test/a');
    expect(linkLabel('https://x.test/a?b=1')).toBe('x.test/a?b=1');
  });
});
