/**
 * The highlight list, as the wire answers it.
 *
 * `watchlist` is the one push in this client that replies: `{action: "list"}`,
 * `add` and `del` all come back as `{:ok, %{patterns: [...]}}` — the whole list,
 * in the server's order — or `{:error, %{error: "not_found" | "save_failed" |
 * "unknown_event"}}`. There is no broadcast, so the reply is the only truth: the
 * screen shows what the last answer said, never what a click hoped.
 *
 * The reply frame does not say *which* push it answers — its `ref` does, and that
 * belongs to the caller, so this module decodes the payload and stops there.
 */
export type Answer = { kind: 'patterns'; patterns: string[] } | { kind: 'refused'; reason: string };

export function answerOf(payload: unknown): Answer | null {
  if (payload === null || typeof payload !== 'object') return null;
  const reply = payload as { status?: unknown; response?: unknown };
  const response = (reply.response ?? {}) as { patterns?: unknown; error?: unknown };
  if (reply.status === 'ok') {
    const patterns = Array.isArray(response.patterns)
      ? response.patterns.filter((pattern): pattern is string => typeof pattern === 'string')
      : [];
    return { kind: 'patterns', patterns };
  }
  if (reply.status === 'error') {
    const reason = typeof response.error === 'string' ? response.error : 'unknown_event';
    return { kind: 'refused', reason };
  }
  return null;
}
