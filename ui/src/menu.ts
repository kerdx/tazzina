/**
 * Where a context menu lands when the pointer is at `x, y`.
 *
 * The menu prefers to open down and to the right of the pointer, like a native
 * one. Near the far edge it flips to the other side, keeping the pointer on the
 * menu's own edge; when the flip would push it off the near edge it clamps to
 * the last fully visible coordinate instead. A menu bigger than the space it
 * has is pinned to the near edge and left to the `max-height` plus
 * `overflow-y: auto` pair in the stylesheet, because that box grows from its
 * top-left corner and anywhere else would put its first row out of reach.
 *
 * Pure arithmetic on numbers the caller measured: a layout engine in a unit
 * test would be a stub of zeroes, so the numbers come in from outside.
 */

export interface Point {
  x: number;
  y: number;
}

export interface Size {
  width: number;
  height: number;
}

export interface Placement {
  left: number;
  top: number;
}

export interface MenuRequest {
  /** Where the pointer was. */
  at: Point;
  /** How big the menu turned out, measured after it rendered. */
  size: Size;
  /** The box the menu must stay inside: the visual viewport. */
  bounds: Size;
  /** Breathing room against the edges. */
  margin?: number;
}

/** One axis of `menuPosition`, on its own so X and Y cannot drift apart. */
export function placeAxis(point: number, size: number, end: number, margin: number): number {
  const start = margin;
  const limit = end - margin;
  if (size > limit - start) return start;
  if (point + size <= limit) return Math.max(point, start);
  const flipped = point - size;
  return flipped >= start ? flipped : limit - size;
}

export function menuPosition({ at, size, bounds, margin = 8 }: MenuRequest): Placement {
  return {
    left: placeAxis(at.x, size.width, bounds.width, margin),
    top: placeAxis(at.y, size.height, bounds.height, margin),
  };
}
