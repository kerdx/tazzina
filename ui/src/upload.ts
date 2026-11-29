import type { Attachment } from './types';

/**
 * Upload links. Grappa's `POST /api/uploads` answers
 * `{"url": "<public-origin>/uploads/<slug>.<ext>", "slug": …}` and the link
 * then travels as plain text in a message body — this build attaches no
 * `attachment` field to the row (measured: a body that is only the URL comes
 * back as a plain `privmsg`). So an upload is *recognised by its path*:
 * `/uploads/<slug>` with an optional extension, on any origin, because the
 * server's public origin is not necessarily the address the reader typed.
 */
const UPLOAD_PATH = /^\/uploads\/([A-Za-z0-9]+)(\.[A-Za-z0-9]{1,8})?$/;

const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'bmp', 'svg']);
const AUDIO_EXT = new Set(['mp3', 'ogg', 'oga', 'wav', 'flac', 'm4a', 'opus']);

export interface UploadLink {
  url: string;
  slug: string;
  name: string;
  ext: string;
}

/** Every upload URL in a body, in order of appearance. */
export function uploadLinksOf(body: string): UploadLink[] {
  const found: UploadLink[] = [];
  const seen = new Set<string>();
  for (const candidate of body.match(/https?:\/\/[^\s<>"']+/g) ?? []) {
    let url: URL;
    try {
      url = new URL(candidate);
    } catch {
      continue;
    }
    const match = UPLOAD_PATH.exec(url.pathname);
    if (!match || seen.has(candidate)) continue;
    seen.add(candidate);
    const ext = (match[2] ?? '').replace('.', '').toLowerCase();
    found.push({
      url: candidate,
      slug: match[1],
      name: url.pathname.split('/').pop() ?? match[1],
      ext,
    });
  }
  return found;
}

/** The attachment a row draws for its first upload link, if any. */
export function attachmentOf(body: string, link?: UploadLink): Attachment | undefined {
  const first = link ?? uploadLinksOf(body)[0];
  if (!first) return undefined;
  const kind = IMAGE_EXT.has(first.ext) ? 'image' : AUDIO_EXT.has(first.ext) ? 'audio' : 'file';
  return {
    kind,
    name: first.name,
    meta: first.ext === '' ? first.slug : first.ext.toUpperCase(),
  };
}

/** A `File` as base64, the one shape both shells' upload commands take. */
export async function fileToB64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}
