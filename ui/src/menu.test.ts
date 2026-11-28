import { describe, expect, it } from 'vitest';
import { menuPosition, placeAxis } from './menu';

/** A 200x300 menu on a 1024x768 screen, with the default 8px margin. */
const SIZE = { width: 200, height: 300 };
const BOUNDS = { width: 1024, height: 768 };
const placeAt = (x: number, y: number) =>
  menuPosition({ at: { x, y }, size: SIZE, bounds: BOUNDS });

describe('placeAxis', () => {
  it('keeps the pointer coordinate when the box fits', () => {
    expect(placeAxis(100, 200, 1024, 8)).toBe(100);
  });

  it('flips to before the pointer when it would overflow the far edge', () => {
    // 900 + 200 > 1016, so the menu opens leftwards and the pointer stays on
    // its right edge.
    expect(placeAxis(900, 200, 1024, 8)).toBe(700);
  });

  it('clamps to the far edge when the flip would fall off the near one', () => {
    // 900 - 1000 would start off-screen, so the menu slides to the last place
    // where it is whole, pointer no longer on its edge.
    expect(placeAxis(900, 1000, 1024, 8)).toBe(16);
  });

  it('pins a box bigger than its interval to the near edge', () => {
    // The stylesheet scrolls the overflow; the origin has to stay reachable.
    expect(placeAxis(400, 900, 768, 8)).toBe(8);
  });

  it('pulls a pointer that sits inside the margin back into the box', () => {
    expect(placeAxis(2, 200, 1024, 8)).toBe(8);
  });
});

describe('menuPosition', () => {
  it('opens down and to the right of a pointer in the middle', () => {
    expect(placeAt(300, 200)).toEqual({ left: 300, top: 200 });
  });

  it('places each axis on its own', () => {
    // Fits downwards, does not fit to the right.
    expect(placeAt(1000, 100)).toEqual({ left: 800, top: 100 });
    // Fits to the right, does not fit downwards.
    expect(placeAt(100, 700)).toEqual({ left: 100, top: 400 });
  });

  it('respects a custom margin', () => {
    const huge = menuPosition({
      at: { x: 500, y: 500 },
      size: { width: 950, height: 950 },
      bounds: BOUNDS,
      margin: 40,
    });
    expect(huge).toEqual({ left: 40, top: 40 });
  });
});
