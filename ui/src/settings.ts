import type { GrappaWindow } from './types';
import type { Key } from './i18n';

/**
 * How the conversation list is drawn.
 *
 * Two independent choices, because they answer different questions: *in what
 * order* (did somebody just say something here?) and *how much of the account
 * do I want to see at once* (one flat list with per-network tabs, or one column
 * with a heading per network).
 */
export type Order = 'activity' | 'alpha';
export type Layout = 'tabs' | 'grouped';
/** Which saved server the door points at when the app opens. */
export type Startup = 'default' | 'last';

export interface Display {
  order: Order;
  layout: Layout;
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
 * networks as tabs. A settings screen that changes the app on first launch is a
 * settings screen nobody asked for.
 */
export const DEFAULT_DISPLAY: Display = {
  order: 'activity',
  layout: 'tabs',
  notify: true,
  startup: 'default',
};

export const DISPLAY_KEY = 'tazzina.display';

const ORDERS: Order[] = ['activity', 'alpha'];
const LAYOUTS: Layout[] = ['tabs', 'grouped'];
const STARTUPS: Startup[] = ['default', 'last'];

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
