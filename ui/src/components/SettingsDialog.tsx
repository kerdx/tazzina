import { useEffect, useRef } from 'react';
import { LAYOUT_COPY, ORDER_COPY, type Display, type Layout, type Order } from '../settings';
import { LOCALES, useT } from '../i18n';
import type { Locale } from '../i18n';

interface Props {
  display: Display;
  onChange: (display: Display) => void;
  locale: Locale;
  onLocale: (locale: Locale) => void;
  onClose: () => void;
}

const ORDERS: Order[] = ['activity', 'alpha'];
const LAYOUTS: Layout[] = ['tabs', 'grouped'];

/**
 * The settings a reader can reach today.
 *
 * Display choices and the language, and every one of them is applied the moment
 * it is picked: a settings screen with a "save" button asks a question the radio
 * group has already answered. Escape and a click on the backdrop close it, like
 * every other popover in the app.
 */
export function SettingsDialog({ display, onChange, locale, onLocale, onClose }: Props) {
  const tr = useT();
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
          <h2 id="settings-title">{tr('shell.settings.title')}</h2>
          <button
            type="button"
            className="settings-close"
            onClick={onClose}
            aria-label={tr('common.close')}
          >
            Esc
          </button>
        </header>

        <section className="settings-block">
          <h3>{tr('shell.order.title')}</h3>
          <p className="settings-note">{tr('shell.order.note')}</p>
          {ORDERS.map((order) => (
            <label key={order} className="settings-choice">
              <input
                type="radio"
                name="order"
                checked={display.order === order}
                onChange={() => onChange({ ...display, order })}
              />
              <span>
                <strong>{tr(ORDER_COPY[order].label)}</strong>
                <em>{tr(ORDER_COPY[order].hint)}</em>
              </span>
            </label>
          ))}
        </section>

        <section className="settings-block">
          <h3>{tr('shell.layout.title')}</h3>
          <p className="settings-note">{tr('shell.layout.note')}</p>
          {LAYOUTS.map((layout) => (
            <label key={layout} className="settings-choice">
              <input
                type="radio"
                name="layout"
                checked={display.layout === layout}
                onChange={() => onChange({ ...display, layout })}
              />
              <span>
                <strong>{tr(LAYOUT_COPY[layout].label)}</strong>
                <em>{tr(LAYOUT_COPY[layout].hint)}</em>
              </span>
            </label>
          ))}
        </section>

        <section className="settings-block">
          <h3>{tr('shell.language.title')}</h3>
          <p className="settings-note">{tr('shell.language.note')}</p>
          {LOCALES.map((option) => (
            <label key={option.id} className="settings-choice">
              <input
                type="radio"
                name="locale"
                checked={locale === option.id}
                onChange={() => onLocale(option.id)}
              />
              <span>
                <strong>{option.label}</strong>
              </span>
            </label>
          ))}
        </section>

        <footer className="settings-foot">
          <span>{tr('shell.footer')}</span>
          <button type="button" className="btn-primary" onClick={onClose}>
            {tr('common.done')}
          </button>
        </footer>
      </div>
    </div>
  );
}
