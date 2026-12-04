import type { GrappaWindow } from './types';
import type { Key } from './i18n';

/**
 * How the conversation list is drawn.
 *
 * Four independent choices, because they answer different questions: *in what
 * order* (did somebody just say something here?), *how much of the account do I
 * want to see at once* (one flat list with per-network tabs, or one column with
 * a heading per network), *how much air* each row is given, and *how big* the
 * text is.
 */
export type Order = 'activity' | 'alpha';
export type Layout = 'tabs' | 'grouped';
export type Density = 'compact' | 'normal' | 'roomy';
export type TypeSize = 'normal' | 'large' | 'xlarge';
/** What a body's mIRC codes do: drawn, or stripped down to their words. */
export type Format = 'render' | 'strip';
/** Which saved server the door points at when the app opens. */
export type Startup = 'default' | 'last';

export interface Display {
  order: Order;
  layout: Layout;
  /**
   * The row's height. The numbers live in `tokens.css`, where the three steps
   * are written down and argued; this file only carries the choice.
   */
  density: Density;
  /**
   * A scale over the type tokens, upward only.
   *
   * Below 100% the 11px tertiary ink would fall under the contrast this project
   * measured and documented in `tokens.css`, so there is no smaller step to
   * offer: a setting that makes the app harder to read than the default is not a
   * preference, it is a bug with a switch.
   */
  type: TypeSize;
  /**
   * What the mIRC codes in a body do.
   *
   * `render` draws them (bold, colours, the lot) because that is what the sender
   * chose; `strip` removes the codes and keeps the words, for a reader who finds
   * other people's colours louder than their sentences.
   */
  format: Format;
  /**
   * Desktop notifications on a mention.
   *
   * On by default: the app already knows what a mention is, and a reader who
   * installs a client for their bouncer wants to hear about them. The switch is
   * here so the first time it is too much, it is one click away.
   */
  notify: boolean;
  /**
   * The server the door opens on: the one with the tick, or the one last used.
   *
   * «Connect by itself» is this and nothing more: no password is stored, so what
   * the app can promise is the address already in the field, checked.
   */
  startup: Startup;
}

/**
 * The defaults are the behaviour a reader already knows: newest activity first,
 * networks as tabs, the row height the list was drawn for, the type the palettes
 * were measured against. A settings screen that changes the app on first launch
 * is a settings screen nobody asked for.
 */
export const DEFAULT_DISPLAY: Display = {
  order: 'activity',
  layout: 'tabs',
  density: 'normal',
  type: 'normal',
  format: 'render',
  notify: true,
  startup: 'default',
};

export const DISPLAY_KEY = 'tazzina.display';

const ORDERS: Order[] = ['activity', 'alpha'];
const LAYOUTS: Layout[] = ['tabs', 'grouped'];
const DENSITIES: Density[] = ['compact', 'normal', 'roomy'];
const TYPE_SIZES: TypeSize[] = ['normal', 'large', 'xlarge'];
const STARTUPS: Startup[] = ['default', 'last'];
const FORMATS: Format[] = ['render', 'strip'];

/**
 * Read the stored choice, tolerating everything: a missing key, a hand-edited
 * value, a half-written object. An unknown order falls back on its own, so one
 * bad field does not throw away the other.
 */
export function readDisplay(stored: string | null): Display {
  if (!stored) return DEFAULT_DISPLAY;
  let parsed: unknown;
  try {
    parsed = JSON.parse(stored);
  } catch {
    return DEFAULT_DISPLAY;
  }
  if (typeof parsed !== 'object' || parsed === null) return DEFAULT_DISPLAY;
  const record = parsed as Partial<Record<keyof Display, unknown>>;
  return {
    order: ORDERS.includes(record.order as Order) ? (record.order as Order) : DEFAULT_DISPLAY.order,
    layout: LAYOUTS.includes(record.layout as Layout)
      ? (record.layout as Layout)
      : DEFAULT_DISPLAY.layout,
    density: DENSITIES.includes(record.density as Density)
      ? (record.density as Density)
      : DEFAULT_DISPLAY.density,
    format: FORMATS.includes(record.format as Format)
      ? (record.format as Format)
      : DEFAULT_DISPLAY.format,
    type: TYPE_SIZES.includes(record.type as TypeSize)
      ? (record.type as TypeSize)
      : DEFAULT_DISPLAY.type,
    notify: typeof record.notify === 'boolean' ? record.notify : DEFAULT_DISPLAY.notify,
    startup: STARTUPS.includes(record.startup as Startup)
      ? (record.startup as Startup)
      : DEFAULT_DISPLAY.startup,
  };
}

export function serialiseDisplay(display: Display): string {
  return JSON.stringify(display);
}

/**
 * What a human reads per choice, as catalog keys: the stored token stays
 * language-free, so a reader who switches language keeps their settings.
 */
export const ORDER_COPY: Record<Order, { label: Key; hint: Key }> = {
  activity: { label: 'shell.order.activity.label', hint: 'shell.order.activity.hint' },
  alpha: { label: 'shell.order.alpha.label', hint: 'shell.order.alpha.hint' },
};

export const STARTUP_COPY: Record<Startup, { label: Key; hint: Key }> = {
  default: { label: 'shell.startup.default.label', hint: 'shell.startup.default.hint' },
  last: { label: 'shell.startup.last.label', hint: 'shell.startup.last.hint' },
};

export const LAYOUT_COPY: Record<Layout, { label: Key; hint: Key }> = {
  tabs: { label: 'shell.layout.tabs.label', hint: 'shell.layout.tabs.hint' },
  grouped: { label: 'shell.layout.grouped.label', hint: 'shell.layout.grouped.hint' },
};

export const DENSITY_COPY: Record<Density, { label: Key; hint: Key }> = {
  compact: { label: 'shell.density.compact.label', hint: 'shell.density.compact.hint' },
  normal: { label: 'shell.density.normal.label', hint: 'shell.density.normal.hint' },
  roomy: { label: 'shell.density.roomy.label', hint: 'shell.density.roomy.hint' },
};

export const TYPE_COPY: Record<TypeSize, { label: Key; hint: Key }> = {
  normal: { label: 'shell.type.normal.label', hint: 'shell.type.normal.hint' },
  large: { label: 'shell.type.large.label', hint: 'shell.type.large.hint' },
  xlarge: { label: 'shell.type.xlarge.label', hint: 'shell.type.xlarge.hint' },
};

/**
 * The two readings of a body's mIRC codes.
 *
 * `render` is the default because it is what the sender chose; `strip` exists
 * because someone else's colours are not the reader's palette.
 */
export const FORMAT_COPY: Record<Format, { label: Key; hint: Key }> = {
  render: { label: 'shell.format.render.label', hint: 'shell.format.render.hint' },
  strip: { label: 'shell.format.strip.label', hint: 'shell.format.strip.hint' },
};

/** The two attributes the root carries. The numbers they select live in `tokens.css`. */
export interface ScaleAttributes {
  'data-density': Density;
  'data-type': TypeSize;
}

export function scaleAttributes(display: Display): ScaleAttributes {
  return { 'data-density': display.density, 'data-type': display.type };
}

/** The root of the document, or a stub of it: both are attributes and nothing more. */
export interface ScaleRoot {
  setAttribute(name: string, value: string): void;
}

export function applyScales(root: ScaleRoot, display: Display): void {
  const attributes = scaleAttributes(display);
  for (const name of Object.keys(attributes) as (keyof ScaleAttributes)[]) {
    root.setAttribute(name, attributes[name]);
  }
}

/**
 * Pinned windows first, then the chosen order — inside both halves.
 *
 * `activity` sorts by the row's own `server_time` (`lastAt`), not by the printed
 * clock: `09:05` sorts before `23:59` as text and after it as time, and a thread
 * last touched yesterday must not outrank one touched a minute ago.
 */
export function orderWindows(windows: GrappaWindow[], order: Order): GrappaWindow[] {
  const byName = (left: GrappaWindow, right: GrappaWindow) =>
    left.name.localeCompare(right.name, 'it', { sensitivity: 'base' });
  const byActivity = (left: GrappaWindow, right: GrappaWindow) => {
    const at = (right.lastAt ?? 0) - (left.lastAt ?? 0);
    return at !== 0 ? at : byName(left, right);
  };
  const compare = order === 'alpha' ? byName : byActivity;
  const pinned = windows.filter((window) => window.pinned).sort(compare);
  const rest = windows.filter((window) => !window.pinned).sort(compare);
  return [...pinned, ...rest];
}

export interface NetworkGroup {
  network: string;
  windows: GrappaWindow[];
  /** The sum the heading shows: a group you have not read is worth knowing about. */
  unread: number;
}

/**
 * One column, a heading per network.
 *
 * The groups are alphabetical — a name is the only stable thing about a network,
 * and a heading that moves while you scroll is worse than one out of date — while
 * the windows inside each group follow the chosen order.
 */
export function groupByNetwork(windows: GrappaWindow[], order: Order): NetworkGroup[] {
  const byNetwork = new Map<string, GrappaWindow[]>();
  for (const window of windows) {
    const list = byNetwork.get(window.network) ?? [];
    list.push(window);
    byNetwork.set(window.network, list);
  }
  return [...byNetwork.entries()]
    .sort(([left], [right]) => left.localeCompare(right, 'it', { sensitivity: 'base' }))
    .map(([network, list]) => ({
      network,
      windows: orderWindows(list, order),
      unread: list.reduce((total, window) => total + window.unread, 0),
    }));
}

/**
 * The rows in the order the sidebar draws them, for the layout in use.
 *
 * In the tab layout that is one flat list. In the grouped one it is the groups,
 * network by network — so «the row above this one» is a question the list has to
 * answer, and a flat `orderWindows` answered it across networks: a `/part` in the
 * second group landed on somebody else's channel, three headings away.
 */
export function drawnWindows(
  windows: GrappaWindow[],
  order: Order,
  layout: Layout,
): GrappaWindow[] {
  const listed = windows.filter((window) => window.kind !== 'server');
  return layout === 'grouped'
    ? groupByNetwork(listed, order).flatMap((group) => group.windows)
    : orderWindows(listed, order);
}

/**
 * The row a reader lands on when the window they were reading goes away.
 *
 * The one *above* it first, then the one below: a list is read downwards, so the
 * neighbour you were closest to is the one before, and the last row of a list
 * falls back downwards because there is nothing above it. Network windows are not
 * rows — `Sidebar` leaves them out — so they are not candidates, and a room with
 * nothing left answers `null` rather than an id that would focus nothing.
 */
export function neighbourOf(windows: GrappaWindow[], id: string): string | null {
  const rows = windows.filter((window) => window.kind !== 'server');
  const at = rows.findIndex((window) => window.id === id);
  if (at < 0) return rows[0]?.id ?? null;
  return rows[at - 1]?.id ?? rows[at + 1]?.id ?? null;
}
