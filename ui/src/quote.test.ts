import { describe, expect, it } from 'vitest';
import {
  REPLY_QUOTE_BODY_LIMIT,
  REPLY_QUOTE_TAIL,
  appendQuote,
  quoteOf,
} from './quote';

const said = (body: string, author = 'pippo', kind = 'message', plain?: string) => ({
  author,
  body,
  kind,
  ...(plain === undefined ? {} : { plain }),
});

describe('quoteOf', () => {
  it('heads the quote with the nick and closes it with the tail', () => {
    
    // The tail carries its own spaces, so the answer is typed straight after the
    // caret without anyone adding one.
    expect(quoteOf(said('ciao'))?.endsWith(' << ')).toBe(true);
  });

  it('cuts the body at the limit in code points, past the head', () => {
    const long = 'a'.repeat(REPLY_QUOTE_BODY_LIMIT + 10);
    const quoted = quoteOf(said(long)) ?? '';
    // The nick is outside the count: head + capped body + ellipsis + tail.
    expect(quoted).toBe(`<pippo> ${'a'.repeat(REPLY_QUOTE_BODY_LIMIT)}...${REPLY_QUOTE_TAIL}`);
    // Exactly at the limit is not cut.
    const exact = 'b'.repeat(REPLY_QUOTE_BODY_LIMIT);
    expect(quoteOf(said(exact))).toBe(`<pippo> ${exact}${REPLY_QUOTE_TAIL}`);
  });

  it('counts characters, not UTF-16 units', () => {
    // A surrogate pair per character: a 16-bit slice would split one in half.
    const emoji = '😀'.repeat(REPLY_QUOTE_BODY_LIMIT + 1);
    const quoted = quoteOf(said(emoji)) ?? '';
    expect(quoted).toBe(`<pippo> ${'😀'.repeat(REPLY_QUOTE_BODY_LIMIT)}...${REPLY_QUOTE_TAIL}`);
    expect([...quoted].every((char) => char !== '\uFFFD')).toBe(true);
  });

  it('has nothing to quote on a system line or an empty body', () => {
    expect(quoteOf(said('è entrato', '', 'system'))).toBe(null);
    expect(quoteOf(said('   '))).toBe(null);
  });

  it('quotes the words, never the control bytes somebody sent', () => {
    // `\x02` bold and `\x034` red cannot travel into the reader's own line: the
    // fold resolves the body once (`mirc.rs`, nine tests) and the quote takes the
    // text that has no codes in it.
    expect(quoteOf(said('\x02forte\x02 e \x034rosso', 'pippo', 'message', 'forte e rosso'))).toBe(
      `<pippo> forte e rosso${REPLY_QUOTE_TAIL}`,
    );
  });

  it('quotes a row with no author without inventing a head', () => {
    expect(quoteOf(said('nota', ''))).toBe(`nota${REPLY_QUOTE_TAIL}`);
  });
});

describe('appendQuote', () => {
  const first = quoteOf(said('primo')) ?? '';
  const second = quoteOf(said('secondo', 'pluto')) ?? '';

  it('fills an empty draft with the quote alone', () => {
    expect(appendQuote('', first)).toBe(first);
    // Whitespace is an empty draft: nobody typed anything.
    expect(appendQuote('   ', first)).toBe(first);
  });

  it('appends to a drafted answer without touching it', () => {
    expect(appendQuote('risposta', first)).toBe(`risposta ${first}`);
  });

  it('sheds the previous marker so two replies do not repeat it', () => {
    expect(appendQuote(first, second)).toBe(`<pippo> primo ${second}`);
  });

  it('keeps the marker when the reader wrote something before the quote', () => {
    // The shedding rule is for a draft that is nothing but a quote chain: text a
    // human wrote in front of it makes the marker part of their sentence.
    expect(appendQuote(`guarda ${first}`, second)).toBe(`guarda ${first}${second}`);
  });

  it('keeps the marker once the reader has typed past it', () => {
    const typed = `${first}la mia risposta`;
    expect(appendQuote(typed, second)).toBe(`${typed} ${second}`);
  });

  it('does not mistake prose ending in the marker for a quote', () => {
    // `shift <<` ends with the marker but has no nick head: not ours to take back.
    expect(appendQuote('shift <<', second)).toBe(`shift << ${second}`);
  });
});
