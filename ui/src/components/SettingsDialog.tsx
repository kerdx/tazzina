import { useEffect, useRef } from 'react';
import { LAYOUT_LABEL, ORDER_LABEL, type Display, type Layout, type Order } from '../settings';

interface Props {
  display: Display;
  onChange: (display: Display) => void;
  onClose: () => void;
}

const ORDERS: Order[] = ['activity', 'alpha'];
const LAYOUTS: Layout[] = ['tabs', 'grouped'];

/**
 * The settings a reader can reach today.
 *
 * Only display choices live here, and every one of them is applied the moment it
 * is picked: a settings screen with a "save" button asks a question the radio
 * group has already answered. Escape and a click on the backdrop close it, like
 * every other popover in the app.
 */
export function SettingsDialog({ display, onChange, onClose }: Props) {
  const panel = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    // The panel takes the focus, not the first radio: a focus ring painted on
    // load reads as "this one is chosen", and the chosen one is already dotted.
    panel.current?.focus();

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
      }
    };
    const onPointerDown = (event: PointerEvent) => {
      if (!panel.current?.contains(event.target as Node)) onClose();
    };
    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('pointerdown', onPointerDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('pointerdown', onPointerDown);
    };
  }, [onClose]);

  return (
    <div className="settings-backdrop">
      <div
        className="settings-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-title"
        tabIndex={-1}
        ref={panel}
      >
        <header className="settings-head">
          <h2 id="settings-title">Impostazioni</h2>
          <button type="button" className="settings-close" onClick={onClose} aria-label="Chiudi">
            Esc
          </button>
        </header>

        <section className="settings-block">
          <h3>Ordine delle conversazioni</h3>
          <p className="settings-note">
            Le fissate restano in cima in entrambi i casi.
          </p>
          {ORDERS.map((order) => (
            <label key={order} className="settings-choice">
              <input
                type="radio"
                name="order"
                checked={display.order === order}
                onChange={() => onChange({ ...display, order })}
              />
              <span>
                <strong>{ORDER_LABEL[order]}</strong>
                <em>
                  {order === 'activity'
                    ? 'Chi ha scritto per ultimo sta in alto, come adesso.'
                    : 'I canali in fila per nome, qualunque cosa sia successa.'}
                </em>
              </span>
            </label>
          ))}
        </section>

        <section className="settings-block">
          <h3>Disposizione</h3>
          <p className="settings-note">
            La stessa lista, guardata in due modi: una rete per volta, o tutte insieme.
          </p>
          {LAYOUTS.map((layout) => (
            <label key={layout} className="settings-choice">
              <input
                type="radio"
                name="layout"
                checked={display.layout === layout}
                onChange={() => onChange({ ...display, layout })}
              />
              <span>
                <strong>{LAYOUT_LABEL[layout]}</strong>
                <em>
                  {layout === 'tabs'
                    ? "Le reti come schede in alto, una lista sola sotto."
                    : 'Una colonna continua con un titolo per rete: si scorre su e giù.'}
                </em>
              </span>
            </label>
          ))}
        </section>

        <footer className="settings-foot">
          <span>Le scelte valgono solo sul tuo dispositivo.</span>
          <button type="button" className="btn-primary" onClick={onClose}>
            Fatto
          </button>
        </footer>
      </div>
    </div>
  );
}
