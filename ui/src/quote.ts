
/**
 * Quoting a row into the composer.
 *
 * Grappa's message POST has no reply field: a reply is **text the reader sends**,
 * and the shape is the reference client's — `<nick> what they said << `, spaces on
 * both sides of the tail so the answer is typed straight after the caret. The
 * server never parses it, so what matters is that the two clients agree on the
 * line a human reads.
 *
 * The rules are cicchetto's (`lib/replyQuote.ts` + `lib/quotableBody.ts`), taken
 * with their reasons:
 *
 * - the body is cut at {@link REPLY_QUOTE_BODY_LIMIT} **code points**, with the
 *   literal `...` added past them — replying to a long message must not bury the
 *   answer, and a UTF-16 slice can split a surrogate pair and put half a
 *   character on the wire;
 * - the attribution (`<nick ` head) is outside the count: the nick is not what
 *   overflows;
 * - a row with nothing to quote — a system line, an empty body — is `null`, so
 *   the menu entry can be offered only where it means something;
 * - a second reply **appends**: the tail marker does not repeat, and only when
 *   the draft still ends with it (a reader who has already typed an answer keeps
 *   their line exactly as written).
 */

/** The tail, verbatim: leading space so it never sits flush, trailing to type after. */
export const REPLY_QUOTE_TAIL = ' << ';

/** How much of the quoted body comes along, in code points. */
export const REPLY_QUOTE_BODY_LIMIT = 100;

/** The marker past the cut — the literal the request spells, not `…`. */
export const REPLY_QUOTE_ELLIPSIS = '...';

/** The marker with no trailing space: what a second reply takes back. */
const REPLY_QUOTE_MARKER = REPLY_QUOTE_TAIL.trimStart().trimEnd();

/** The nick a quote head starts with, mirroring grappa's `@nick_regex` (RFC 2812
 * §2.3.1: letter-or-special first, then digits and `-`, thirty characters).
 *
 * The head is wrapped in angle brackets — `<pippo> ciao << ` is the shape a
 * scrollback shows, and it is what keeps the shedding rule from eating prose:
 * `shift <<` ends with the marker too, and it has no `<nick> ` in front.
 */
const QUOTE_HEAD = /^<@?[A-Za-z[\]\\`_^{|}][\w[\]\\`_^{|}-]{0,29}> /;

interface Quotable {
  author: string;
  body: string;
  /** The body with the mIRC codes gone, as the fold resolved it. */
  plain?: string;
  kind?: string;
}

/** The body, cut to the limit in code points. */
function capQuotedBody(body: string): string {
  const chars = [...body];
  if (chars.length <= REPLY_QUOTE_BODY_LIMIT) return body;
  return chars.slice(0, REPLY_QUOTE_BODY_LIMIT).join('') + REPLY_QUOTE_ELLIPSIS;
}

/**
 * The quote for one row, or `null` when there is nothing to quote.
 *
 * A system line is the client's own sentence, not something somebody said; an
 * empty body is nothing at all.
 */
export function quoteOf(message: Quotable): string | null {
  if (message.kind === 'system') return null;
  // A quote is words: the control bytes somebody's client sent are not part of
  // what a human read, and they would land in the reader's own line.
  const body = (message.plain ?? message.body).trim();
  if (body === '') return null;
  const author = message.author.trim();
  // `<nick>`, as the scrollback spells a line: the same head the shedding rule
  // above reads back.
  const head = author === '' ? '' : `<${author}> `;
  return `${head}${capQuotedBody(body)}${REPLY_QUOTE_TAIL}`;
}

/**
 * A draft plus a new quote.
 *
 * Empty draft: the quote alone. A draft that already ends with the tail marker
 * sheds it first, so two replies in a row read `<a> primo <b> secondo << ` and
 * not two markers. Once the reader has typed after the marker it stays: cutting
 * there would rewrite a sentence somebody wrote.
 */
export function appendQuote(draft: string, quote: string): string {
  const current = draft.replace(/\s+$/, '');
  if (current === '') return quote;
  // A quote the reader has not answered yet: it ends with the marker AND starts
  // with a nick. Both halves matter — `shift <<` is not a quote to take back.
  const marker = current.endsWith(REPLY_QUOTE_MARKER) && QUOTE_HEAD.test(current);
  const shed = marker
    ? current.slice(0, current.length - REPLY_QUOTE_MARKER.length).replace(/\s+$/, '')
    : current;
  if (shed === '') return quote;
  return `${shed} ${quote}`;
}
