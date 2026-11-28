import { useEffect, useRef } from 'react';
import type { MemberAction } from '../members';

interface Props {
  nick: string;
  actions: MemberAction[];
  onPick: (action: MemberAction) => void;
  onClose: () => void;
}

/**
 * The menu on a member: the actions `actionsFor` allowed, and nothing else.
 *
 * Positioned by its row, so it never covers the nick it is about. Escape or a
 * click elsewhere closes it — a popover that survives a click somewhere else is
 * a popover that swallows the next one.
 */
export function MemberMenu({ nick, actions, onPick, onClose }: Props) {
  const wrap = useRef<HTMLDivElement | null>(null);
  const first = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    first.current?.focus();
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

  return (
    <div className="member-menu" role="menu" aria-label={`Azioni su ${nick}`} ref={wrap}>
      <p className="member-menu-head">{nick}</p>
      {actions.map((action, index) => (
        <button
          key={action.event}
          ref={index === 0 ? first : undefined}
          type="button"
          role="menuitem"
          className={`member-menu-item ${action.danger ? 'is-danger' : ''}`}
          onClick={() => {
            onPick(action);
            onClose();
          }}
        >
          {action.label}
        </button>
      ))}
    </div>
  );
}
