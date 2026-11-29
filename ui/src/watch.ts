/**
 * The watch list (grappa's `/networks/:slug/notify`) and the presence the
 * server tracks for it.
 *
 * The wire shapes, measured against grappa 1.7.0 and read off the reference
 * client's decoders: `notify_list` pushes `{networks: {"<network_id>":
 * [{network_id, nick, added_at}]}}` — the map is keyed by the network's
 * **numeric id as a string** — `presence_snapshot` is `{network_id, nicks:
 * {"<nick>": "online"|"offline"|"unknown"}}` and `presence_changed` is
 * `{network_id, nick, presence, initial, source}`. REST gives the same state
 * cold (`GET …/notify` → `{entries, presence}`) and answers writes.
 *
 * State here is keyed by network id as a string, because that is how the
 * events name a network; `/boot`'s id → slug pairs are what turn it into a
 * slug for the REST calls.
 */
export interface WatchState {
  /** network id (string) → watched nicks, the whole list per `notify_list`. */
  lists: Record<string, string[]>;
  /** network id (string) → nick → presence, from snapshot and changes. */
  presence: Record<string, Record<string, string>>;
}

export const emptyWatch: WatchState = { lists: {}, presence: {} };

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

/** Fold one user-topic event into the watch state. Pure; the caller commits. */
export function foldWatch(state: WatchState, payload: Record<string, unknown>): WatchState {
  const kind = asString(payload.kind);
  if (kind === 'notify_list') {
    // The whole list, not a delta: a nick removed on another client disappears
    // here only because the full map arrives again.
    const lists: Record<string, string[]> = {};
    for (const [id, entries] of Object.entries(asRecord(payload.networks))) {
      lists[id] = (Array.isArray(entries) ? entries : [])
        .map((entry) => asString(asRecord(entry).nick))
        .filter((nick): nick is string => nick !== null);
    }
    return { ...state, lists };
  }
  if (kind === 'presence_snapshot') {
    const id = asString(payload.network_id) ?? String(payload.network_id ?? '');
    const nicks: Record<string, string> = {};
    for (const [nick, presence] of Object.entries(asRecord(payload.nicks))) {
      const state2 = asString(presence);
      if (state2 !== null) nicks[nick] = state2;
    }
    return { ...state, presence: { ...state.presence, [id]: nicks } };
  }
  if (kind === 'presence_changed') {
    const id = asString(payload.network_id) ?? String(payload.network_id ?? '');
    const nick = asString(payload.nick);
    const presence = asString(payload.presence);
    if (nick === null || presence === null) return state;
    const forNetwork = { ...(state.presence[id] ?? {}), [nick]: presence };
    return { ...state, presence: { ...state.presence, [id]: forNetwork } };
  }
  return state;
}

/** Case-insensitive nick match, like IRC names. */
export function isWatched(state: WatchState, networkId: string | number | undefined, nick: string): boolean {
  if (networkId === undefined) return false;
  const list = state.lists[String(networkId)] ?? [];
  const lower = nick.toLowerCase();
  return list.some((watched) => watched.toLowerCase() === lower);
}

export function presenceOf(
  state: WatchState,
  networkId: string | number | undefined,
  nick: string,
): string | null {
  if (networkId === undefined) return null;
  const map = state.presence[String(networkId)] ?? {};
  const lower = nick.toLowerCase();
  for (const [watched, presence] of Object.entries(map)) {
    if (watched.toLowerCase() === lower) return presence;
  }
  return null;
}
