import { useEffect, useRef, useState } from 'react';
import { THEMES, THEME_COPY, themeAttributes, themeMeta } from '../theme';
import { useT } from '../i18n';
import type { Theme } from '../theme';
import { CheckIcon, PaletteIcon } from './Icons';

interface Props {
  theme: Theme;
  onTheme: (theme: Theme) => void;
}

/**
 * The theme menu. Four palettes do not fit in a toggle, so the trigger opens a
 * radio group: each row carries a live swatch, i.e. the theme's own attributes on
 * a 64×40 box, which means the preview is painted by the palette it advertises
 * and cannot drift from it.
 *
 * Keyboard: Tab reaches it, Enter opens, arrows move inside, Escape returns to
 * the trigger. Clicking anywhere else closes it.
 */
export function ThemePicker({ theme, onTheme }: Props) {
  const tr = useT();
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement | null>(null);
  const options = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => {
    if (!open) return;

    const onPointerDown = (event: PointerEvent) => {
      if (!wrap.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setOpen(false);
      wrap.current?.querySelector<HTMLButtonElement>('.theme-trigger')?.focus();
    };

    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);

    // Land on the current theme, so the arrows start from where the eye is.
    const current = THEMES.findIndex((option) => option.id === theme);
    options.current[current >= 0 ? current : 0]?.focus();

    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open, theme]);

  const onMenuKey = (event: React.KeyboardEvent) => {
    const { key } = event;
    if (key !== 'ArrowDown' && key !== 'ArrowUp' && key !== 'Home' && key !== 'End') return;
    event.preventDefault();
    if (key === 'Home') return options.current[0]?.focus();
    if (key === 'End') return options.current[THEMES.length - 1]?.focus();
    const here = options.current.findIndex((node) => node === document.activeElement);
    const step = key === 'ArrowDown' ? 1 : -1;
    options.current[(here + step + THEMES.length) % THEMES.length]?.focus();
  };

  const current = themeMeta(theme);
  const currentLabel = tr(THEME_COPY[current.id].label);

  return (
    <div className="theme-picker" ref={wrap}>
      <button
        type="button"
        className={`icon-button theme-trigger ${open ? 'is-on' : ''}`}
        onClick={() => setOpen((value) => !value)}
        aria-haspopup="true"
        aria-expanded={open}
        aria-label={tr('shell.theme.aria', { name: currentLabel })}
        title={tr('shell.theme.aria', { name: currentLabel })}
      >
        <PaletteIcon size={18} />
      </button>

      {open && (
        <div
          className="theme-menu"
          role="radiogroup"
          aria-label={tr('shell.theme.group')}
          onKeyDown={onMenuKey}
        >
          {THEMES.map((option, index) => (
            <button
              key={option.id}
              type="button"
              ref={(node) => {
                options.current[index] = node;
              }}
              role="radio"
              aria-checked={option.id === theme}
              className="theme-option"
              onClick={() => {
                onTheme(option.id);
                setOpen(false);
                wrap.current?.querySelector<HTMLButtonElement>('.theme-trigger')?.focus();
              }}
            >
              <span className="theme-swatch" aria-hidden="true" {...themeAttributes(option.id)}>
                <span className="sw-side">
                  <i />
                  <i />
                  <i />
                </span>
                <span className="sw-main">
                  <i className="in" />
                  <i className="out" />
                </span>
              </span>
              <span className="theme-text">
                <b>{tr(THEME_COPY[option.id].label)}</b>
                <small>{tr(THEME_COPY[option.id].hint)}</small>
              </span>
              <span className="theme-check">{option.id === theme && <CheckIcon size={15} />}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
