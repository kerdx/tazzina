import { useMemo } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { splitChannels } from '../channels';
import { linkHref, linkLabel } from '../links';
import type { Run } from '../types';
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
  /** The body as text, for the places with no runs (a local notice, an echo). */
  text: string;
  /**
   * The runs the fold already resolved, when the text came from the wire.
   *
   * Absent means "nothing to style": a locally composed row cannot carry the
   * sender's codes, because it is this client's own sentence.
   */
  runs?: Run[];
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

/**
 * The palette's own ink and ground, as the pair `\x16` inverts.
 *
 * A reverse run means «swap ink and ground», and the sender need not have given either:
 * `\x16` alone is a toggle of its own (`mirc.rs`, `state.reverse` is independent of the
 * colour codes). Whichever half a run leaves out is taken from the theme, so the inverse
 * is always the palette's own measured primary-on-surface pair, read backwards — no new
 * token, and no `!important` to fight (`styles.css` sets no ink on `.bubble-text`).
 */
const INK = 'var(--text-primary)';
const GROUND = 'var(--surface)';

/**
 * The CSS a run asks for, with `\x16` swapping ink and ground.
 *
 * Exported for its own test: this is the whole of the rendering decision, and it is the
 * half of `RichText` that can be checked without a DOM.
 */
export function styleOf(run: Run): CSSProperties | undefined {
  const ink = run.reverse ? (run.bg ?? GROUND) : run.fg;
  const ground = run.reverse ? (run.fg ?? INK) : run.bg;
  const style: CSSProperties = {};
  if (ink !== undefined) style.color = ink;
  if (ground !== undefined) style.backgroundColor = ground;
  if (run.bold) style.fontWeight = 600;
  if (run.italic) style.fontStyle = 'italic';
  const decoration = [run.underline ? 'underline' : '', run.strikethrough ? 'line-through' : '']
    .filter(Boolean)
    .join(' ');
  if (decoration !== '') style.textDecoration = decoration;
  if (run.monospace) style.fontFamily = 'var(--font-mono)';
  return Object.keys(style).length === 0 ? undefined : style;
}

const bare = (text: string): Run[] => [
  {
    text,
    bold: false,
    italic: false,
    underline: false,
    strikethrough: false,
    monospace: false,
    reverse: false,
  },
];

export function RichText({ text, runs: resolved, onChannel, strip = false }: Props) {
  // One list per text: a thread that re-renders because a row arrived must not
  // re-walk the four hundred bodies above it.
  const runs = useMemo(() => {
    if (resolved === undefined) return bare(text);
    // «Togli la formattazione»: the boundaries survive, the attributes do not.
    return strip ? bare(resolved.map((run) => run.text).join('')) : resolved;
  }, [text, resolved, strip]);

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
