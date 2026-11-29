import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useT } from '../i18n';
import { menuPosition } from '../menu';
import type { Placement } from '../menu';
import type { WindowAction } from '../windowMenu';

interface Props {
  name: string;
  actions: WindowAction[];
  /** Where the pointer was, in viewport coordinates. */
  at: { x: number; y: number };
  onPick: (action: WindowAction) => void;
  onClose: () => void;
}

/**
 * The menu on a channel in the list: the way out, and the way back in.
 *
 * The same shell as the member menu — a portal on `document.body`, placed by
 * `menuPosition` once its size is known, closed by Escape or a click elsewhere —
 * because a menu that behaves differently depending on what it is a menu *of* is
 * a menu nobody can learn.
 */
export function WindowMenu({ name, actions, at, onPick, onClose }: Props) {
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
      aria-label={tr('list.menu.label', { name })}
      ref={wrap}
      style={{
        left: placement?.left ?? 0,
        top: placement?.top ?? 0,
        visibility: placement === null ? 'hidden' : 'visible',
      }}
    >
      <p className="member-menu-head">{name}</p>
      {actions.map((action) => (
        <button
          key={action.id}
          type="button"
          role="menuitem"
          disabled={!action.enabled}
          title={action.hint}
          className={`member-menu-item ${action.danger ? 'is-danger' : ''}`}
          onClick={() => {
            if (!action.enabled) return;
            onPick(action);
            onClose();
          }}
        >
          {action.label}
        </button>
      ))}
    </div>,
    document.body,
  );
}
