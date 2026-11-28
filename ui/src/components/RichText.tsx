import type { ReactNode } from 'react';

/**
 * The small subset of message formatting a chat actually shows: bold, italic,
 * inline code and links. IRC control codes are the server's business — by the
 * time a row reaches a client it is text.
 */
const PATTERN = /(\*\*[^*\n]+\*\*|__[^_\n]+__|`[^`\n]+`|https?:\/\/[^\s<>"'`]+)/g;

function keyed(node: ReactNode, index: number) {
  return <span key={index}>{node}</span>;
}

export function RichText({ text }: { text: string }) {
  const pieces = text.split(PATTERN);

  return (
    <>
      {pieces.map((piece, index) => {
        if (piece.startsWith('**') && piece.endsWith('**') && piece.length > 4) {
          return <strong key={index}>{piece.slice(2, -2)}</strong>;
        }
        if (piece.startsWith('__') && piece.endsWith('__') && piece.length > 4) {
          return <em key={index}>{piece.slice(2, -2)}</em>;
        }
        if (piece.startsWith('`') && piece.endsWith('`') && piece.length > 2) {
          return (
            <code key={index} className="inline-code">
              {piece.slice(1, -1)}
            </code>
          );
        }
        if (/^https?:\/\//.test(piece)) {
          const [trailing] = piece.match(/[.,;:!?)]+$/) ?? [''];
          const href = trailing ? piece.slice(0, -trailing.length) : piece;
          return keyed(
            <>
              <a href={href} target="_blank" rel="noreferrer noopener">
                {href.replace(/^https?:\/\//, '')}
              </a>
              {trailing}
            </>,
            index,
          );
        }
        return piece ? <span key={index}>{piece}</span> : null;
      })}
    </>
  );
}
