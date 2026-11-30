import { describe, expect, it } from 'vitest';
import { avatarFilename, fromDataUrl, IMAGE_MIMES, isImageMime } from './avatar';

const png = 'data:image/png;base64,iVBORw0KGgo=';

describe('isImageMime', () => {
  it('knows exactly the images the server accepts', () => {
    // `UploadsController.mime_categories/0`'s image slice: anything else is a 415.
    for (const mime of IMAGE_MIMES) expect(isImageMime(mime)).toBe(true);
    expect(isImageMime('image/svg+xml')).toBe(false);
    expect(isImageMime('video/mp4')).toBe(false);
    expect(isImageMime('application/octet-stream')).toBe(false);
  });

  it('ignores case and padding around the type', () => {
    expect(isImageMime('  IMAGE/PNG ')).toBe(true);
  });
});

describe('fromDataUrl', () => {
  it('splits a picked file into the MIME and the untouched base64', () => {
    expect(fromDataUrl(png, 'faccia.png')).toEqual({
      mime: 'image/png',
      data: 'iVBORw0KGgo=',
      filename: 'faccia.png',
    });
  });

  it('keeps the base64 as it came: a second encode would upload other bytes', () => {
    expect(fromDataUrl(png)?.data).toBe(png.slice(png.indexOf(',') + 1));
  });

  it('refuses a type the server would refuse, before sending it', () => {
    expect(fromDataUrl('data:image/svg+xml;base64,PHN2Zz4=')).toBeNull();
    expect(fromDataUrl('data:text/plain;base64,aGk=')).toBeNull();
  });

  it('refuses anything that is not a base64 data URL with bytes in it', () => {
    expect(fromDataUrl('')).toBeNull();
    expect(fromDataUrl('http://example.org/a.png')).toBeNull();
    expect(fromDataUrl('data:image/png,notbase64')).toBeNull();
    expect(fromDataUrl('data:image/png;base64,')).toBeNull();
  });

  it('defaults the filename rather than sending an empty one', () => {
    expect(fromDataUrl(png)?.filename).toBe('avatar');
    expect(avatarFilename('  ')).toBe('avatar');
    expect(avatarFilename(' ok.png ')).toBe('ok.png');
  });
});
