/**
 * The key a `notification_prefs.muted_targets` entry is filed under.
 *
 * grappa prefixes the target with its network (`ChannelKey`, issue 1038: one
 * builder, one decoder, in `Grappa.IRC.Identifier`), and an entry's value is the
 * closed shape `{"until": unix_seconds | null}` — `null` is a permanent mute, an
 * integer a snooze the READER drops once it has elapsed.
 *
 * The separator is the part a client gets wrong: a key with none is the
 * pre-#1038 bare shape, and the server rewrites those at the write boundary
 * rather than accepting them. So the builder lives here, in one place, and the
 * pane never spells a key by hand.
 */
export function muteKey(network: string, target: string): string {
  return `${network}/${target}`;
}

/** `{until}` for a permanent mute, or the epoch-second instant it lapses. */
export function muteEntry(until: number | null): { until: number | null } {
  return { until };
}
