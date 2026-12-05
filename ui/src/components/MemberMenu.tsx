import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useT } from '../i18n';
import type { MemberAction } from '../members';
import { menuPosition } from '../menu';
import type { Placement } from '../menu';
import { useFocusReturn } from './dialogFocus';

interface Props {
  nick: string;
  actions: MemberAction[];
  /** Where the pointer was, in viewport coordinates. */
  at: { x: number; y: number };
  /** True when the keyboard asked for the menu: then the menu takes the focus. */
  autofocus?: boolean;
  onPick: (action: MemberAction) => void;
  onClose: () => void;
}

/**
 * The menu on a member: the actions `actionsFor` returned, greyed when your rank
 * does not reach them.
 *
 * Drawn on `document.body` in viewport coordinates, so the row it belongs to
 * cannot scroll it away or clip it, and placed by `menuPosition` once its own
 * size is known. Escape or a pointer elsewhere closes it — a popover that
 * survives a click somewhere else is a popover that swallows the next one.
 */
export function MemberMenu({ nick, actions, at, autofocus = false, onPick, onClose }: Props) {
  const tr = useT();
  const wrap = useRef<HTMLDivElement | null>(null);
  const first = useRef<HTMLButtonElement | null>(null);
  const [placement, setPlacement] = useState<Placement | null>(null);
  // The first row you can actually use takes the focus, so a keyboard reaches
  // the menu and stops on something it can do.
  const focusable = actions.findIndex((action) => action.enabled);
  // Closed by Escape, by a pick or by a click elsewhere, this menu goes away with
  // the focus on one of its own rows. The row it was opened from is where the
  // keyboard has to land: `<body>` is where the next Tab starts from the top of
  // the document.
  useFocusReturn();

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
    // A pointer opened this menu does not get to move the focus: a right-click
    // leaves the member list where the keyboard left it. Only the keyboard
    // door focuses the first row it can use.
    // Not before the placement lands: an element that is still `visibility:
    // hidden` cannot take the focus.
    if (autofocus && placement !== null) first.current?.focus();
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
  }, [autofocus, onClose, placement]);

  return createPortal(
    <div
      className="member-menu"
      role="menu"
      aria-label={tr('rail.menu.label', { nick })}
      ref={wrap}
      style={{
        left: placement?.left ?? 0,
        top: placement?.top ?? 0,
        // Unmeasured, the menu must not flash at the top-left corner.
        visibility: placement === null ? 'hidden' : 'visible',
      }}
    >
      <p className="member-menu-head">{nick}</p>
      {actions.map((action, index) => (
        <button
          key={action.event}
          ref={index === focusable ? first : undefined}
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
