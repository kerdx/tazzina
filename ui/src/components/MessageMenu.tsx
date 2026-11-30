import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useT } from '../i18n';
import { menuPosition } from '../menu';
import type { Placement } from '../menu';
import { rowText } from '../messageMenu';
import type { Message } from '../types';

interface Props {
  message: Message;
  at: { x: number; y: number };
  /** The row as it is drawn, for the selection action. */
  row: HTMLElement | null;
  onClose: () => void;
}

/**
 * The menu on a message row.
 *
 * Two rows, and they are the two things a reader wants from a line they did not
 * write: take the text, or select it. Same shell as the other menus — a portal,
 * `menuPosition`, Escape or a click elsewhere — because a menu that behaves
 * differently depending on what it is a menu *of* is a menu nobody can learn.
 *
 * Copy takes `rowText(message)`, i.e. the line as a human would paste it, not the
 * drawn row (which carries the clock and the avatar). Select asks the browser to
 * select the row's own contents, so the native menu's copy does the rest and a
 * reader who wants three words instead of the whole line is served too.
 */
export function MessageMenu({ message, at, row, onClose }: Props) {
  const tr = useT();
  const wrap = useRef<HTMLDivElement | null>(null);
  const [placement, setPlacement] = useState<Placement | null>(null);
  const [copied, setCopied] = useState(false);

  useLayoutEffect(() => {
    const box = wrap.current;
    if (box === null) return;
    const rect = box.getBoundingClientRect();
    const viewport = window.visualViewport;
    setPlacement(
      menuPosition({
        at,
        size: { width: rect.width, height: rect.height },
        bounds: {
          width: viewport?.width ?? window.innerWidth,
          height: viewport?.height ?? window.innerHeight,
        },
      }),
    );
  }, [at]);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (!wrap.current?.contains(event.target as Node)) onClose();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [onClose]);

  const copy = () => {
    const text = rowText(message);
    if (text === '') {
      onClose();
      return;
    }
    // A refused clipboard is not worth a dialog: the row stays, the reader can
    // select the text instead, and the menu closes either way.
    void navigator.clipboard?.writeText(text).then(
      () => {
        setCopied(true);
        onClose();
      },
      () => onClose(),
    );
  };

  const select = () => {
    const node = row;
    if (node !== null) {
      const range = document.createRange();
      range.selectNodeContents(node);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    }
    onClose();
  };

  return createPortal(
    <div
      className="member-menu"
      role="menu"
      aria-label={tr('list.rowMenu')}
      ref={wrap}
      style={{
        left: placement?.left ?? 0,
        top: placement?.top ?? 0,
        visibility: placement === null ? 'hidden' : 'visible',
      }}
    >
      <p className="member-menu-head">{copied ? tr('list.rowCopied') : tr('list.rowMenu')}</p>
      <button type="button" role="menuitem" className="member-menu-item" onClick={copy}>
        {tr('list.rowCopy')}
      </button>
      <button type="button" role="menuitem" className="member-menu-item" onClick={select}>
        {tr('list.rowSelect')}
      </button>
    </div>,
    document.body,
  );
}
