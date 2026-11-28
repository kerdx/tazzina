import { describe, expect, it } from 'vitest';
import { MIN_CHAT, RAIL, SIDEBAR, clampWidth, maxWidthFor, stepWidth } from './layout';

describe('clampWidth', () => {
  it('keeps a value inside its bounds', () => {
    expect(clampWidth(500, SIDEBAR)).toBe(SIDEBAR.max);
    expect(clampWidth(120, SIDEBAR)).toBe(SIDEBAR.min);
    expect(clampWidth(360, SIDEBAR)).toBe(360);
  });

  it('rounds pointers, which arrive fractional', () => {
    expect(clampWidth(360.7, SIDEBAR)).toBe(361);
  });

  it('falls back to the default when the stored value is nonsense', () => {
    expect(clampWidth(Number.NaN, SIDEBAR)).toBe(SIDEBAR.default);
  });
});

describe('maxWidthFor', () => {
  it('leaves the chat its minimum on a wide viewport', () => {
    // 1600 - 340 - 420 = 840, above the cap: the cap wins.
    expect(maxWidthFor(1600, RAIL.default, SIDEBAR)).toBe(SIDEBAR.max);
  });

  it('stops the pane before the chat is squeezed', () => {
    // 1000 - 340 - 420 = 240, under the cap.
    expect(maxWidthFor(1000, RAIL.default, SIDEBAR)).toBe(280);
    // The result is a usable pane, never a zero-width one.
    expect(maxWidthFor(1000, RAIL.default, SIDEBAR)).toBeGreaterThanOrEqual(
      SIDEBAR.min,
    );
  });

  it('applies to the rail with the sidebar on the other side', () => {
    expect(maxWidthFor(1440, SIDEBAR.default, RAIL)).toBe(RAIL.max);
    expect(maxWidthFor(1000, SIDEBAR.default, RAIL)).toBe(RAIL.min);
  });

  it('agrees with MIN_CHAT by construction', () => {
    const viewport = 1440;
    const sidebar = SIDEBAR.max;
    const rail = RAIL.max;
    expect(viewport - sidebar - rail).toBeGreaterThanOrEqual(MIN_CHAT);
  });
});

describe('stepWidth', () => {
  it('nudges fine, or coarse with Shift', () => {
    expect(stepWidth(false)).toBe(8);
    expect(stepWidth(true)).toBe(32);
  });
});
