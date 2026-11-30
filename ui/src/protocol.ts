/**
 * What a server has to speak before this client can use a feature, and how to
 * ask whether it does.
 *
 * The floors are `crate::proto::FEATURES` spelled again on the other side of the
 * wire — the CLI prints the unmet ones, and the shell has to gate on the same
 * numbers or the two disagree about what an old server can do. They are the
 * **protocol** version, never the release `version` string: `1.7.0` says nothing
 * a client can compare, and gating on it is how a client ends up refusing a
 * newer server with an older number in its name.
 */
export const FLOORS = {
  /** `presence` as a channel-topic join param. Unused today. */
  presenceMuting: 7,
  /** Inbound `dcc_offer` prompts: without it the event never arrives. */
  dccOffers: 19,
  /** `dm_with` on scrollback rows: a query row names its peer. */
  dmWith: 36,
  /** End-to-end encrypted channel messages. */
  e2e: 63,
} as const;

export type FeatureName = keyof typeof FLOORS;

/**
 * Whether a server with this protocol speaks the feature.
 *
 * `null` — the probe has not answered, or the shell could not ask — means
 * **yes**: a client that hid every gated surface while the request was in
 * flight would flicker, and an unknown protocol is not evidence of an old
 * server. The features below are all «the server will say something», so being
 * wrong in this direction costs a banner that never arrives, not a lie.
 */
export function speaks(protocol: number | null, floor: number): boolean {
  if (protocol === null || !Number.isFinite(protocol)) return true;
  return protocol >= floor;
}

/** The floors a server at `protocol` does not meet, in declaration order. */
export function missingAt(protocol: number | null): FeatureName[] {
  return (Object.keys(FLOORS) as FeatureName[]).filter((name) => !speaks(protocol, FLOORS[name]));
}
