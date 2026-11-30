/**
 * `resolve_userhost`: the server's own userhost cache, asked about one nick.
 *
 * The wire (grappa `grappa_channel.ex`, #386): the ask is `resolve_userhost`
 * with `{network_id, nick}`; the answer is a **reply to the caller**, not a row
 * on a topic, so it rides the `ref` this side chose — `{user, host}` from the
 * cache, or `{:error, %{error: "not_cached"}}`.
 *
 * A miss is the point of the door: the cache holds what the session has seen in a
 * JOIN prefix, a 311 or a 352, so an unfamiliar nick has no host until something
 * asks the ircd. A client that filled the hole with a wildcard would ban the
 * whole network while looking like it banned one person.
 */
export type Host = { user: string; host: string };

export type Answer = { kind: 'host'; user: string; host: string } | { kind: 'refused'; reason: string };

/** The control line that asks. `ref` is the caller's, and it is what ties the answer back. */
export function askLine(networkId: number, nick: string, reference: string): string {
  return JSON.stringify({ type: 'userhost', network_id: networkId, nick, ref: reference });
}

/**
 * The ban mask an answered host makes: `*!*@host`.
 *
 * The user part stays a wildcard on purpose — a host is what survives a nick
 * change, and pinning ident+host bans one session while reading as the machine.
 */
export function hostMask(host: string): string {
  return `*!*@${host}`;
}

/**
 * Decode a `phx_reply` payload to the ask.
 *
 * Half an answer is a refusal: `user` and `host` are the whole of it, and a mask
 * built from a missing host is `*!*@`, which bans everything. Everywhere else in
 * this client an unknown field is data; here the missing field *is* the answer.
 */
export function answerOf(payload: unknown): Answer | null {
  if (payload === null || typeof payload !== 'object') return null;
  const reply = payload as { status?: unknown; response?: unknown };
  const response = (reply.response ?? {}) as { user?: unknown; host?: unknown; error?: unknown };
  if (reply.status === 'ok') {
    if (typeof response.user === 'string' && typeof response.host === 'string') {
      return { kind: 'host', user: response.user, host: response.host };
    }
    return { kind: 'refused', reason: 'invalid_payload' };
  }
  if (reply.status === 'error') {
    // No token is a miss rather than an unknown verb: the two tokens this door
    // answers (`not_cached`, `invalid_nick`) both mean «no host from me».
    return { kind: 'refused', reason: typeof response.error === 'string' ? response.error : 'not_cached' };
  }
  return null;
}
