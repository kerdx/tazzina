import { useEffect, useRef, useState } from 'react';
import { clampWidth, stepWidth } from '../layout';
import { useT } from '../i18n';
import type { Bounds } from '../layout';

interface Props {
  /** Which edge of the shell the pane occupies; the handle sits on its inner edge. */
  edge: 'left' | 'right';
  label: string;
  value: number;
  bounds: Bounds;
  /** The widest this pane may get on the current viewport. */
  max: number;
  onChange: (value: number) => void;
  onReset: () => void;
  style?: React.CSSProperties;
  className?: string;
}

/**
 * A column handle that behaves like one: drag it, double-click it to go back to
 * the default, or focus it and use the arrow keys (Shift for a coarse step).
 * `role="separator"` is the correct role for a resize handle, and the value
 * attributes let a screen reader announce the width it is changing.
 */
export function Resizer({
  edge,
  label,
  value,
  bounds,
  max,
  onChange,
  onReset,
  style,
  className,
}: Props) {
  const tr = useT();
  const start = useRef<{ x: number; width: number } | null>(null);
  const [active, setActive] = useState(false);

  useEffect(() => {
    if (!active) return;
    const previous = document.body.style.userSelect;
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'col-resize';
    return () => {
      document.body.style.userSelect = previous;
      document.body.style.cursor = '';
    };
  }, [active]);

  const bounds_ = { min: bounds.min, max, default: bounds.default };

  const apply = (next: number) => onChange(clampWidth(next, bounds_));

  return (
    <button
      type="button"
      className={`resizer ${active ? 'is-active' : ''} ${className ?? ''}`}
      style={style}
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuemin={bounds.min}
      aria-valuemax={max}
      aria-valuenow={value}
      title={tr('shell.resizerHint', { label })}
      tabIndex={0}
      onPointerDown={(event) => {
        event.currentTarget.setPointerCapture(event.pointerId);
        start.current = { x: event.clientX, width: value };
        setActive(true);
      }}
      onPointerMove={(event) => {
        const from = start.current;
        if (!from) return;
        const delta = event.clientX - from.x;
        apply(edge === 'right' ? from.width + delta : from.width - delta);
      }}
      onPointerUp={(event) => {
        start.current = null;
        setActive(false);
        event.currentTarget.releasePointerCapture(event.pointerId);
      }}
      onPointerCancel={() => {
        start.current = null;
        setActive(false);
      }}
      onDoubleClick={onReset}
      onKeyDown={(event) => {
        const step = stepWidth(event.shiftKey);
        const forward = edge === 'right' ? step : -step;
        if (event.key === 'ArrowRight') {
          event.preventDefault();
          apply(value + forward);
        } else if (event.key === 'ArrowLeft') {
          event.preventDefault();
          apply(value - forward);
        } else if (event.key === 'Home') {
          event.preventDefault();
          apply(bounds.default);
        }
      }}
    />
  );
}
