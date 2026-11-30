import { useMemo } from 'react';
import type { ReactNode } from 'react';
import { splitChannels } from '../channels';
import { linkHref, linkLabel } from '../links';
import { ExternalLink } from './ExternalLink';

/**
 * The small subset of message formatting a chat actually shows: bold, italic,
 * inline code and links. IRC control codes are the server's business — by the
 * time a row reaches a client it is text.
 */
const PATTERN = /(\*\*[^*\n]+\*\*|__[^_\n]+__|`[^`\n]+`|https?:\/\/[^\s<>"'`]+)/g;

function keyed(node: ReactNode, index: number) {
  return <span key={index}>{node}</span>;
}

interface Props {
  text: string;
  /** A channel name was right-clicked: the pane knows where to put the menu. */
  onChannel?: (name: string, at: { x: number; y: number }) => void;
}

/**
 * A plain piece, with its channel names made reachable.
 *
 * The names are spans, not links: clicking one should offer to join it, and a
 * right-click is where that offer lives in every IRC client. The menu itself is
 * the pane's business; this only says which name and where the pointer was.
 */
function withChannels(text: string, onChannel?: Props['onChannel']) {
  if (!onChannel) return text;
  return splitChannels(text).map((piece, index) =>
    piece.kind === 'channel' ? (
      <span
        key={index}
        className="chan"
        role="button"
        tabIndex={0}
        title={piece.value}
        onContextMenu={(event) => {
          event.preventDefault();
          onChannel(piece.value, { x: event.clientX, y: event.clientY });
        }}
        onKeyDown={(event) => {
          if (event.key !== 'Enter') return;
          const rect = event.currentTarget.getBoundingClientRect();
          onChannel(piece.value, { x: rect.left, y: rect.bottom });
        }}
      >
        {piece.value}
      </span>
    ) : (
      <span key={index}>{piece.value}</span>
    ),
  );
}

export function RichText({ text, onChannel }: Props) {
  // Split once per text: a thread that re-renders because a row arrived must not
  // re-tokenize the 400 rows above it.
  const pieces = useMemo(() => text.split(PATTERN), [text]);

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
        const href = linkHref(piece);
        if (href !== null) {
          // Whatever `linkHref` trimmed was the sentence's punctuation, and it
          // stays where it was.
          return keyed(
            <>
              <ExternalLink href={href}>{linkLabel(href)}</ExternalLink>
              {piece.slice(href.length)}
            </>,
            index,
          );
        }
        return piece ? <span key={index}>{withChannels(piece, onChannel)}</span> : null;
      })}
    </>
  );
}
