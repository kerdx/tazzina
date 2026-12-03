import { describe, expect, it } from 'vitest';
import {
  DEFAULT_DISPLAY,
  applyScales,
  groupByNetwork,
  neighbourOf,
  orderWindows,
  readDisplay,
  serialiseDisplay,
} from './settings';
import type { GrappaWindow } from './types';

const window_ = (over: Partial<GrappaWindow> = {}): GrappaWindow => ({
  id: 'azzurra/#a',
  name: '#a',
  network: 'azzurra',
  kind: 'channel',
  unread: 0,
  mention: false,
  muted: false,
  e2e: false,
  lastActivity: '',
  members: [],
  ...over,
});

const names = (windows: GrappaWindow[]) => windows.map((window) => window.name);

describe('readDisplay', () => {
  it('starts from the behaviour a reader already knows', () => {
    expect(readDisplay(null)).toEqual(DEFAULT_DISPLAY);
  });

  it('keeps a good field when the other is junk', () => {
    expect(readDisplay('{"order":"alpha","layout":"boh"}')).toEqual({
      order: 'alpha',
      layout: 'tabs',
      density: 'normal',
      type: 'normal',
      format: 'render',
      notify: true,
      startup: 'default',
    });
  });

  it('keeps a turned-off switch off, and turns a junk value back on', () => {
    expect(readDisplay('{"notify":false}')).toEqual({
      order: 'activity',
      layout: 'tabs',
      density: 'normal',
      type: 'normal',
      format: 'render',
      notify: false,
      startup: 'default',
    });
    expect(readDisplay('{"notify":"no"}').notify).toBe(true);
  });

  it('survives a hand-edited store', () => {
    expect(readDisplay('non json')).toEqual(DEFAULT_DISPLAY);
    expect(readDisplay('null')).toEqual(DEFAULT_DISPLAY);
    expect(readDisplay('{"order":42}')).toEqual(DEFAULT_DISPLAY);
  });

  it('keeps the chosen opening server, and refuses one it does not know', () => {
    expect(readDisplay('{"startup":"last"}').startup).toBe('last');
    expect(readDisplay('{"startup":"primo"}').startup).toBe('default');
  });

  it('keeps the density and the text size, and refuses a step it does not offer', () => {
    expect(readDisplay('{"density":"roomy","type":"large"}')).toMatchObject({
      density: 'roomy',
      type: 'large',
    });
    // A smaller text than the palettes were measured for is not a step this
    // app has: a stored one falls back instead of being honoured.
    expect(readDisplay('{"density":"minuscola","type":"small"}')).toMatchObject({
      density: 'normal',
      type: 'normal',
    });
  });

  it('round-trips what it writes', () => {
    const chosen = {
      order: 'alpha',
      layout: 'grouped',
      density: 'compact',
      type: 'xlarge',
      format: 'strip',
      notify: false,
      startup: 'last',
    } as const;
    expect(readDisplay(serialiseDisplay(chosen))).toEqual(chosen);
  });
});

describe('applyScales', () => {
  const stubRoot = () => {
    const attributes: Record<string, string> = {};
    return {
      attributes,
      setAttribute(name: string, value: string) {
        attributes[name] = value;
      },
    };
  };

  it('carries the two choices as attributes on the root', () => {
    const root = stubRoot();
    applyScales(root, { ...DEFAULT_DISPLAY, density: 'compact', type: 'large' });
    expect(root.attributes).toEqual({ 'data-density': 'compact', 'data-type': 'large' });
  });

  it('sends the defaults when nothing was chosen', () => {
    const root = stubRoot();
    applyScales(root, DEFAULT_DISPLAY);
    expect(root.attributes).toEqual({ 'data-density': 'normal', 'data-type': 'normal' });
  });
});

describe('orderWindows', () => {
  it('puts the window somebody just wrote in on top', () => {
    const windows = [
      window_({ name: '#vecchio', lastAt: 1795000000000 }),
      window_({ name: '#nuovo', lastAt: 1795000600000 }),
      window_({ name: '#mai', lastActivity: '' }),
    ];
    expect(names(orderWindows(windows, 'activity'))).toEqual(['#nuovo', '#vecchio', '#mai']);
  });

  it('sorts by the stamp, not by the printed clock', () => {
    // 23:59 yesterday reads "later" than 00:05 today as text; as time it does not.
    const windows = [
      window_({ name: '#ieri', lastAt: Date.parse('2026-11-27T23:59:00Z'), lastActivity: '23:59' }),
      window_({ name: '#oggi', lastAt: Date.parse('2026-11-28T00:05:00Z'), lastActivity: '00:05' }),
    ];
    expect(names(orderWindows(windows, 'activity'))).toEqual(['#oggi', '#ieri']);
  });

  it('sorts alphabetically when that is what was chosen, case-insensitively', () => {
    const windows = [
      window_({ name: '#zeta', lastAt: 9 }),
      window_({ name: '#Alfa', lastAt: 1 }),
      window_({ name: '#beta', lastAt: 5 }),
    ];
    expect(names(orderWindows(windows, 'alpha'))).toEqual(['#Alfa', '#beta', '#zeta']);
  });

  it('keeps the pinned windows on top in both orders', () => {
    const windows = [
      window_({ name: '#zeta', lastAt: 9 }),
      window_({ name: '#pinned', lastAt: 1, pinned: true }),
      window_({ name: '#alfa', lastAt: 5 }),
    ];
    expect(names(orderWindows(windows, 'activity'))[0]).toBe('#pinned');
    expect(names(orderWindows(windows, 'alpha'))[0]).toBe('#pinned');
    expect(names(orderWindows(windows, 'alpha'))).toEqual(['#pinned', '#alfa', '#zeta']);
  });
});

describe('groupByNetwork', () => {
  it('one heading per network, alphabetical, each group in the chosen order', () => {
    const windows = [
      window_({ id: 'libera/#x', name: '#x', network: 'libera', lastAt: 2 }),
      window_({ id: 'azzurra/#b', name: '#b', network: 'azzurra', lastAt: 1 }),
      window_({ id: 'azzurra/#a', name: '#a', network: 'azzurra', lastAt: 7 }),
    ];
    const groups = groupByNetwork(windows, 'activity');
    expect(groups.map((group) => group.network)).toEqual(['azzurra', 'libera']);
    expect(names(groups[0].windows)).toEqual(['#a', '#b']);
    expect(groups[0].unread).toBe(0);
  });

  it('counts the unread of a group so a heading can carry it', () => {
    const windows = [
      window_({ id: 'azzurra/#a', name: '#a', network: 'azzurra', unread: 3 }),
      window_({ id: 'azzurra/#b', name: '#b', network: 'azzurra', unread: 2 }),
    ];
    expect(groupByNetwork(windows, 'alpha')[0].unread).toBe(5);
  });
});

describe('neighbourOf', () => {
  const rows = [
    window_({ id: 'a', name: '#a' }),
    window_({ id: 'b', name: '#b' }),
    window_({ id: 'c', name: '#c' }),
  ];

  it('lands on the row above the one that went away', () => {
    expect(neighbourOf(rows, 'c')).toBe('b');
    expect(neighbourOf(rows, 'b')).toBe('a');
  });

  it('falls downwards at the top of the list, where there is nothing above', () => {
    expect(neighbourOf(rows, 'a')).toBe('b');
  });

  it('never lands on a network window: it is not a row in the list', () => {
    const room = [window_({ id: 'srv', name: '$server', kind: 'server' }), ...rows];
    expect(neighbourOf(room, 'a')).toBe('b');
    // …and with nothing left of the list at all, nothing is focused.
    expect(neighbourOf([room[0]], 'srv')).toBeNull();
  });

  it('reads the list the reader sees, not the order the windows were made in', () => {
    // The room's array is insertion order and a live row never moves a window, while
    // the list is drawn in the order the reader chose: with `activity`, `#c` is at the
    // top, so the row above `#c` on screen is `#a` — not `#b`, which is only the
    // neighbour of the array.
    const room = [
      window_({ id: 'a', name: '#a', lastAt: 2 }),
      window_({ id: 'b', name: '#b', lastAt: 1 }),
      window_({ id: 'c', name: '#c', lastAt: 3 }),
    ];
    const drawn = orderWindows(room, 'activity');
    expect(drawn.map((w) => w.id)).toEqual(['c', 'a', 'b']);
    expect(neighbourOf(drawn, 'c')).toBe('a');
    // …and the array, which is what a caller that forgot to sort would hand in.
    expect(neighbourOf(room, 'c')).toBe('b');
  });
});
