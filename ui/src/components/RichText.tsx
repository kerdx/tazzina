import { useMemo } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { splitChannels } from '../channels';
import { linkHref, linkLabel } from '../links';
import { mircPlainRuns, parseMirc } from '../mirc';
import type { MircRun } from '../mirc';
import { ExternalLink } from './ExternalLink';

/**
 * What a message body is made of, drawn.
 *
 * Two layers, and the order matters. The **inner** one is the small markup this
 * client has always understood: bold, italic, inline code, links, channel names.
 * The **outer** one is IRC's own: the mIRC control codes do arrive in bodies
 * (`\x02` bold, `\x03` colours), so they are parsed first and each stretch is
 * drawn with the attributes it was given — and the markup is applied to the text
 * that survives, which is exactly what a reader of any other client sees.
 */
const PATTERN = /(\*\*[^*\n]+\*\*|__[^_\n]+__|`[^`\n]+`|https?:\/\/[^\s<>"'`]+)/g;

function keyed(node: ReactNode, index: number) {
  return <span key={index}>{node}</span>;
}

interface Props {
  text: string;
  /** A channel name was right-clicked: the pane knows where to put the menu. */
  onChannel?: (name: string, at: { x: number; y: number }) => void;
  /** «Togli la formattazione»: the codes are still stripped, the styles are not. */
  strip?: boolean;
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

/** The inline markup, one piece at a time. */
function inline(piece: string, index: number, onChannel?: Props['onChannel']) {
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
    // Whatever `linkHref` trimmed was the sentence's punctuation, and it stays
    // where it was.
    return keyed(
      <>
        <ExternalLink href={href}>{linkLabel(href)}</ExternalLink>
        {piece.slice(href.length)}
      </>,
      index,
    );
  }
  return piece ? <span key={index}>{withChannels(piece, onChannel)}</span> : null;
}

/** The CSS a run asks for, with `\x16` swapping the two colours it was given. */
function styleOf(run: MircRun): CSSProperties | undefined {
  const fg = run.reverse ? run.bg : run.fg;
  const bg = run.reverse ? run.fg : run.bg;
  const style: CSSProperties = {};
  if (fg !== undefined) style.color = fg;
  if (bg !== undefined) style.backgroundColor = bg;
  if (run.bold) style.fontWeight = 600;
  if (run.italic) style.fontStyle = 'italic';
  const decoration = [run.underline ? 'underline' : '', run.strikethrough ? 'line-through' : '']
    .filter(Boolean)
    .join(' ');
  if (decoration !== '') style.textDecoration = decoration;
  if (run.monospace) style.fontFamily = 'var(--mono, ui-monospace, monospace)';
  if (run.reverse && fg === undefined) style.color = 'var(--bubble, inherit)';
  return Object.keys(style).length === 0 ? undefined : style;
}

export function RichText({ text, onChannel, strip = false }: Props) {
  // Parsed once per text: a thread that re-renders because a row arrived must not
  // re-walk the four hundred bodies above it.
  const runs = useMemo(
    () => (strip ? mircPlainRuns(text) : parseMirc(text)),
    [text, strip],
  );

  return (
    <>
      {runs.map((run, runIndex) => {
        const pieces = run.text.split(PATTERN);
        const style = styleOf(run);
        const body = pieces.map((piece, index) => inline(piece, index, onChannel));
        // A run with nothing to style is the common case: no wrapper, no span.
        return style === undefined ? (
          <span key={runIndex}>{body}</span>
        ) : (
          <span key={runIndex} style={style}>
            {body}
          </span>
        );
      })}
    </>
  );
}
