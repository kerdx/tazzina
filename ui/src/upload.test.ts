import { describe, expect, it } from 'vitest';
import { attachmentOf, fileToB64, uploadLinksOf } from './upload';

describe('uploadLinksOf', () => {
  it('finds an upload link by its path, whatever the origin', () => {
    const links = uploadLinksOf('ecco: https://localhost/uploads/66o6o4ckoicsqqy2d7v25xtjlm.png grazie');
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({
      slug: '66o6o4ckoicsqqy2d7v25xtjlm',
      name: '66o6o4ckoicsqqy2d7v25xtjlm.png',
      ext: 'png',
    });
  });

  it('accepts the address the reader typed, not only the public origin', () => {
    const links = uploadLinksOf('http://127.0.0.1:4000/uploads/gwrnknpmoke7kyjhdxzebgvo4i.txt');
    expect(links[0]?.ext).toBe('txt');
  });

  it('ignores links that are not uploads, and duplicates', () => {
    const body = 'https://example.org/uploads/ nope — /x https://a.test/u/1 https://a.test/u/1 https://a.test/uploads/abc123';
    const links = uploadLinksOf(body);
    expect(links.map((l) => l.slug)).toEqual(['abc123']);
  });

  it('recognises a DCC arrival, which is a different prefix and the same card', () => {
    // `docs/CLIENT_PROTOCOL.md` §4b: the bytes live at `GET /dcc_files/:slug`,
    // top level, no auth — the same surface as `/uploads/:slug`. The row that
    // announces an arrival is an ordinary `privmsg` carrying this link.
    const links = uploadLinksOf(
      '📥 https://localhost/dcc_files/ab12cd34.jpg from alice',
    );
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({ slug: 'ab12cd34', ext: 'jpg' });
    expect(attachmentOf('https://localhost/dcc_files/ab12cd34.jpg')?.kind).toBe('image');
  });

  it('returns nothing for plain text', () => {
    expect(uploadLinksOf('ciao, keine anhänge')).toEqual([]);
  });
});

describe('attachmentOf', () => {
  it('kinds an image by its extension', () => {
    expect(attachmentOf('https://x.test/uploads/abc.PNG')?.kind).toBe('image');
  });

  it('kinds an audio file, then a plain file', () => {
    expect(attachmentOf('https://x.test/uploads/abc.mp3')?.kind).toBe('audio');
    expect(attachmentOf('https://x.test/uploads/abc.zip')?.kind).toBe('file');
    expect(attachmentOf('https://x.test/uploads/abc')?.meta).toBe('abc');
  });

  it('is undefined without an upload link', () => {
    expect(attachmentOf('https://x.test/other/path')).toBeUndefined();
  });
});

describe('fileToB64', () => {
  it('encodes bytes as standard base64', async () => {
    const file = new File([new Uint8Array([104, 105, 33])], 'a.txt', { type: 'text/plain' });
    expect(await fileToB64(file)).toBe('aGkh');
  });
});
