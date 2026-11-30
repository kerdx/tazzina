/**
 * An avatar picked from the disk, as the wire wants it.
 *
 * The two shells share one shape — base64 plus a MIME — so the browser (which
 * reads a `File` it was handed) and the desktop (which reads the file the OS
 * dialog returned) build the same request. The MIME is not decoration: grappa
 * refuses anything outside the `:image` slice of its closed allowlist with a
 * `415 unsupported_media_type`, so the allowlist below is the server's
 * (`UploadsController.mime_categories/0`, image entries only), not a guess.
 */
export const IMAGE_MIMES = [
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/apng',
] as const;

export function isImageMime(mime: string): boolean {
  return (IMAGE_MIMES as readonly string[]).includes(mime.trim().toLowerCase());
}

export interface AvatarUpload {
  mime: string;
  /** The bytes, base64 (no data-URL prefix): the shape both shells take. */
  data: string;
  filename: string;
}

/**
 * A `data:` URL split into what the door needs, or `null` when it is not one.
 *
 * `FileReader.readAsDataURL` is how a browser hands over a picked file, and its
 * output is exactly the two fields minus the filename: splitting here keeps the
 * component free of string surgery and keeps the base64 untouched — a second
 * encode would upload bytes nobody chose.
 */
export function fromDataUrl(dataUrl: string, filename = 'avatar'): AvatarUpload | null {
  const comma = dataUrl.indexOf(',');
  if (comma < 0 || !dataUrl.startsWith('data:')) return null;
  const header = dataUrl.slice('data:'.length, comma);
  const data = dataUrl.slice(comma + 1);
  if (data === '') return null;
  // `data:<mime>;base64` — anything else (a non-base64 data URL) is not what an
  // upload expects, and sending its raw text would be bytes the server refuses.
  const [mime, ...rest] = header.split(';');
  if (!rest.some((flag) => flag.trim().toLowerCase() === 'base64')) return null;
  if (!isImageMime(mime)) return null;
  return { mime: mime.trim().toLowerCase(), data, filename };
}

/** The name to send when the file has none worth keeping. */
export function avatarFilename(name: string): string {
  const trimmed = name.trim();
  return trimmed === '' ? 'avatar' : trimmed;
}
