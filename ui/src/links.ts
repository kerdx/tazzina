/**
 * A link in a message, and the only kind this client will open.
 *
 * A message body is somebody else's text, and an anchor is the place where that
 * text becomes an instruction: `javascript:` runs in the page, `data:` carries
 * its own payload, `file:` reads the disk. None of those is a link to a place on
 * the web, so none of them leaves the chat. The punctuation at the end of the
 * sentence belongs to the reader, not to the address.
 *
 * Pure, and tested: this is the function the click path trusts, and a regex in a
 * component was the thing that could not be checked.
 */

const SCHEME = /^https?:\/\//i;

/** Where an address stops when the sentence keeps going: «vedi https://x.test/a.» */
const TRAILING = /[.,;:!?)\]]+$/;

/** The address this piece of text is, or null when it is only text. */
export function linkHref(raw: string): string | null {
  const trimmed = raw.replace(TRAILING, '');
  if (!SCHEME.test(trimmed)) return null;
  // A second opinion on a string that already looks right: `new URL` refuses
  // `http://` with no host, and would refuse a scheme smuggled past the regex.
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (parsed.hostname === '') return null;
  } catch {
    return null;
  }
  // The string as the sender wrote it: normalising through `URL.href` would add
  // a trailing slash the message never had, and the thread would show something
  // other than what was said.
  return trimmed;
}

/** The address as the reader reads it: without the scheme. */
export function linkLabel(href: string): string {
  return href.replace(SCHEME, '');
}
