import { useEffect, useRef } from 'react';
import type { RefObject } from 'react';

/**
 * What the keyboard may reach inside a dialog: the controls the panel draws, and
 * nothing that is out of the reading order (`tabindex="-1"`).
 *
 * The panel itself carries `tabindex="-1"`, so it can take the focus without
 * joining the ring.
 */
const REACHABLE =
  'button:not([disabled]), input:not([disabled]), select, textarea, [href], [tabindex]:not([tabindex="-1"])';

/**
 * The keyboard of a modal dialog: the panel takes the focus, Tab and Shift+Tab
 * wrap on the dialog's own controls, and closing puts the focus back where it
 * was.
 *
 * Every dialog in this app says `aria-modal="true"` — `keys.ts::modalOpen` reads
 * that attribute to keep the global shortcuts out — so a panel that let the Tab
 * walk into the dimmed screen behind it said one thing and did another. Escape
 * is this hook's too, because it is the same key in every dialog and because the
 * focus has to go back on the way out.
 *
 * `close` is read through a ref: the sheets pass a fresh arrow on every parent
 * render (a row landing is enough), and an effect that depended on it re-ran the
 * whole capture — the old opener got the focus back and the panel took it again,
 * which lost the field the reader was typing in.
 */
export function useDialogFocus(panel: RefObject<HTMLElement | null>, close: () => void): void {
  const closer = useRef(close);
  closer.current = close;
  // The element that had the keyboard *before* this dialog mounted, captured on
  // the first render: by the time an effect runs, a dialog whose own field asked
  // for the focus (`autoFocus`, the names search) has already taken it, and the
  // reader would be handed back to a field that is on its way out.
  const opener = useRef<HTMLElement | null>(null);
  if (opener.current === null) opener.current = document.activeElement as HTMLElement | null;
  useEffect(() => {
    // A dialog whose own field asked for the focus keeps it: focusing the panel
    // here would undo the `autoFocus` the panel just honoured.
    if (!panel.current?.contains(document.activeElement)) panel.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        closer.current();
        return;
      }
      if (event.key !== 'Tab') return;
      // A dialog that says aria-modal has to keep the keyboard inside: Tab and
      // Shift+Tab wrap on the panel's own controls instead of walking into the
      // dimmed screen behind it.
      const reachable = panel.current?.querySelectorAll<HTMLElement>(REACHABLE);
      if (!reachable || reachable.length === 0) return;
      const first = reachable[0];
      const last = reachable[reachable.length - 1];
      if (!panel.current?.contains(document.activeElement)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
        return;
      }
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      // Closing returns the reader where they were: an Esc that drops the focus
      // on `<body>` loses the place for anybody on a keyboard.
      opener.current?.focus?.();
    };
  }, [panel]);
}

/**
 * Put the keyboard back where it was when this element goes away.
 *
 * A menu opened from the keyboard moves the focus into its own portal; when it
 * closes, the element that had it is gone and the browser leaves the focus on
 * `<body>`, where the next Tab starts again from the top of the document.
 */
export function useFocusReturn(): void {
  // Read on the first render, like `useDialogFocus` does: whatever the pointer is
  // about to focus, the element to hand the keyboard back to is the one that had
  // it when this menu did not exist yet.
  const opener = useRef<HTMLElement | null>(null);
  if (opener.current === null) opener.current = document.activeElement as HTMLElement | null;
  useEffect(
    () => () => {
      opener.current?.focus?.();
    },
    [],
  );
}
