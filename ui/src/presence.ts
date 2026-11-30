/**
 * The two lines a page sends about itself, and nothing else.
 *
 * Both are `grappa_channel.ex` clauses on the **user** topic and neither names a
 * network — they are about the socket's own tab, not about a connection, which is
 * why they are the only verbs this client can send before `/boot` has answered:
 *
 * - `visibility {visible: bool}` → `{:ok, %{}}`; a non-boolean is `invalid_payload`.
 *   The server keeps it per transport pid, gates push on it, and debounces
 *   auto-away from it (30 s), so a client that never says anything is a client the
 *   server believes is in the foreground for ever.
 * - `client_closing` (any payload) → `{:noreply, socket}`. It says «this tab is
 *   going away», so the server fires `:ws_all_hidden` now instead of after its
 *   debounce. Nothing comes back, and that is the answer.
 *
 * The builders are here rather than inline in `App.tsx` because they are the one
 * part of the live socket that can be read without one: a line, and the reason
 * its shape is what it is.
 */

/** `visibility`, as the socket takes it: no network, one boolean. */
export function visibilityLine(visible: boolean): string {
  return JSON.stringify({ type: 'verb', event: 'visibility', payload: { visible } });
}

/** `client_closing`. The payload is empty on purpose: the server reads nothing. */
export function closingLine(): string {
  return JSON.stringify({ type: 'verb', event: 'client_closing', payload: {} });
}
