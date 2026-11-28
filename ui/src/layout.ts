/**
 * Pane widths.
 *
 * The rule is one sentence: a pane may be dragged until the conversation is
 * still readable. Everything else — bounds, defaults, keyboard steps — is here
 * so the drag handler in the component has no arithmetic of its own.
 */
export interface Bounds {
  min: number;
  max: number;
  default: number;
}

export const SIDEBAR: Bounds = { min: 280, max: 480, default: 400 };
export const RAIL: Bounds = { min: 280, max: 440, default: 340 };

/** The chat pane never goes below this, whatever the two side panes do. */
export const MIN_CHAT = 420;

export function clampWidth(value: number, bounds: Bounds): number {
  if (Number.isNaN(value)) return bounds.default;
  return Math.min(bounds.max, Math.max(bounds.min, Math.round(value)));
}

/**
 * How wide a side pane may get on this viewport, given the other pane. It can
 * never go under `min`: on a small window the chat gives way rather than the
 * control vanishing under the pointer.
 */
export function maxWidthFor(viewport: number, other: number, bounds: Bounds): number {
  const available = viewport - other - MIN_CHAT;
  return Math.max(bounds.min, Math.min(bounds.max, available));
}

/** Keyboard step: a coarse nudge with Shift, a fine one without. */
export function stepWidth(shift: boolean): number {
  return shift ? 32 : 8;
}
