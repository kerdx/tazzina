/**
 * The token inside a share link.
 *
 * grappa puts it in the **fragment** (`https://<host>/share#<token>`) and says
 * why in `share_token_controller.ex`: a share link *is* a credential, and the
 * fragment is the one part of a URL the browser keeps to itself — not sent with
 * the request, not carried in `Referer`. A client that strips the `#` and keeps
 * the rest has thrown the credential away; one that sends the whole URL to a
 * server has leaked it into an access log.
 *
 * So this reads the fragment, and nothing else looks like a token. A bare token
 * is accepted too, for a reader who copied it instead of the link, and a
 * `?token=` query as a courtesy to a hand-built link — with the fragment winning
 * when both are there, because that is the shape the server mints.
 */

/** Does this look like a URL rather than a token? A token has no scheme. */
function isLink(text: string): boolean {
  return text.includes('://') || text.startsWith('/') || text.includes('?');
}

export function tokenOfLink(input: string): string {
  const text = input.trim();
  if (text === '') return '';
  if (!isLink(text)) return text;

  // A fragment is everything after the FIRST `#`: the token is opaque, so
  // splitting on the last one would cut it.
  const hash = text.indexOf('#');
  if (hash >= 0) {
    const fromFragment = text.slice(hash + 1).trim();
    if (fromFragment !== '') return fromFragment;
  }

  const query = text.indexOf('?');
  if (query >= 0) {
    for (const pair of text.slice(query + 1).split('&')) {
      const [name, value] = pair.split('=');
      if (name === 'token' && value !== undefined && value !== '') {
        try {
          return decodeURIComponent(value);
        } catch {
          return value;
        }
      }
    }
  }

  // A URL with no fragment and no `token=`: it names a page, not a session.
  return '';
}
