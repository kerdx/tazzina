import type { GrappaWindow } from './types';
import { isStyle, type Style } from './theme';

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
   * The grammar a window is drawn in: bubbles, a terminal, or Apple's materials.
   *
   * It sits here, with the other look choices, and not beside the palette, because
   * the two axes are independent (`theme.ts`): a reader picks Nord *and* the terminal,
   * and neither choice may constrain the other. It is `display` and not a key of its
   * own so that one write persists the whole look.
   */
  style: Style;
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
  // The look the app was drawn for: a settings screen that changes the shell on
  // first launch is a settings screen nobody asked for.
  style: 'bubbles',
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
export function readDisplay(stored: string | null, fallbackStyle: Style = 'bubbles'): Display {
  if (!stored) return { ...DEFAULT_DISPLAY, style: fallbackStyle };
  let parsed: unknown;
  try {
    parsed = JSON.parse(stored);
  } catch {
    return { ...DEFAULT_DISPLAY, style: fallbackStyle };
  }
  if (typeof parsed !== 'object' || parsed === null) {
    return { ...DEFAULT_DISPLAY, style: fallbackStyle };
  }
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
    // A display stored before the two axes were split has no `style`, and its
    // palette is the only evidence of the look the reader had: `fallbackStyle` is
    // `styleOfTheme(theme)` at the call site, so nobody's screen changes under
    // them on the upgrade.
    style: isStyle(record.style) ? record.style : fallbackStyle,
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
 * What the reader has narrowed the list to: the search box and the network tab.
 *
 * Both are the sidebar's own state, and both decide which rows are on screen.
 * They travel as a value so «the rows the list draws» is one answer for the
 * sidebar, for the alt-arrow walk and for the `/part` landing — the three used
 * to disagree, and a row the reader could not see became the active window (and
 * was marked read on the way in).
 */
export interface DrawnView {
  /** The search box, as typed. Absent or empty is «no search». */
  query?: string;
  /** The network tab that is on; `'*'` is «tutte». The grouped layout ignores it. */
  network?: string;
}

/** The rows that are not a network's own window and that the search keeps. */
function matching(windows: GrappaWindow[], query: string | undefined): GrappaWindow[] {
  const needle = (query ?? '').trim().toLowerCase();
  return windows.filter(
    (window) =>
      window.kind !== 'server' && (needle === '' || window.name.toLowerCase().includes(needle)),
  );
}

/**
 * The headings the grouped layout stacks, after the search.
 *
 * The sidebar draws these, and `drawnWindows` flattens them: one function for
 * «what is on screen», so a heading and the rows under it cannot come from two
 * different filters.
 */
export function drawnGroups(
  windows: GrappaWindow[],
  order: Order,
  view: DrawnView = {},
): NetworkGroup[] {
  return groupByNetwork(matching(windows, view.query), order);
}

/**
 * The rows in the order the sidebar draws them: the search, the tab, the layout
 * and the chosen order, applied once.
 *
 * In the tab layout that is one flat list, filtered by the network tab that is
 * on (`'*'` and an absent tab mean every network). In the grouped one it is the
 * groups, network by network — so «the row above this one» is a question the
 * list has to answer, and a flat `orderWindows` answered it across networks: a
 * `/part` in the second group landed on somebody else's channel, three headings
 * away.
 */
export function drawnWindows(
  windows: GrappaWindow[],
  order: Order,
  layout: Layout,
  view: DrawnView = {},
): GrappaWindow[] {
  const rows = matching(windows, view.query);
  if (layout === 'grouped') return groupByNetwork(rows, order).flatMap((group) => group.windows);
  const tab = view.network ?? '*';
  return orderWindows(
    tab === '*' ? rows : rows.filter((window) => window.network === tab),
    order,
  );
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
