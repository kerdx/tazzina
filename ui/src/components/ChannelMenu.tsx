import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useT } from '../i18n';
import { menuPosition } from '../menu';
import type { Placement } from '../menu';

interface Props {
  name: string;
  /** True when a window with that name is already drawn: then it is a jump. */
  known: boolean;
  at: { x: number; y: number };
  onPick: () => void;
  onClose: () => void;
}

/**
 * The menu on a channel name inside a message.
 *
 * One row, because there is one thing to do with a name you cannot see: ask for
 * it. Same shell as the other two menus — a portal, `menuPosition`, Escape or a
 * click elsewhere — so the pointer learns one behaviour, not three.
 */
export function ChannelMenu({ name, known, at, onPick, onClose }: Props) {
  const tr = useT();
  const wrap = useRef<HTMLDivElement | null>(null);
  const [placement, setPlacement] = useState<Placement | null>(null);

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

  return createPortal(
    <div
      className="member-menu"
      role="menu"
      aria-label={name}
      ref={wrap}
      style={{
        left: placement?.left ?? 0,
        top: placement?.top ?? 0,
        visibility: placement === null ? 'hidden' : 'visible',
      }}
    >
      <p className="member-menu-head">{name}</p>
      <button
        type="button"
        role="menuitem"
        className="member-menu-item"
        onClick={() => {
          onPick();
          onClose();
        }}
      >
        {known ? tr('list.chan.go') : tr('list.chan.join')}
      </button>
    </div>,
    document.body,
  );
}
