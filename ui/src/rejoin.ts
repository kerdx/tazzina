/**
 * A rejoin is a PART and then a JOIN, in that order.
 *
 * Measured on the local grappa: `POST /networks/:slug/channels` for a channel
 * the session is *already* in is answered `202 {"ok":true}` and does nothing —
 * which is why the menu row used to look like a button that is not connected:
 * it sent `/join #chan` and the server had nothing to do. A PART is answered
 * `202` too, and the channel is already gone from `/boot` when that answer is
 * read; the JOIN asked after it is back within 200 ms.
 *
 * So the two requests are sequential, and the join is only asked once the part
 * has answered. Sent together they would race the ircd: a JOIN arriving while
 * the session still holds the channel is the no-op above, and the reader ends
 * up outside a channel they asked to stay in.
 */

/** The two doors a rejoin needs, in the shape `api.ts` already offers. */
export interface RejoinDoors {
  part(network: string, channel: string): Promise<unknown>;
  join(network: string, channel: string, key?: string): Promise<unknown>;
}

/**
 * What happened. `step` names the request that was refused, and `text` is the
 * server's own words: the caller prints them, it does not paraphrase.
 */
export type RejoinOutcome =
  | { ok: true }
  | { ok: false; step: 'part' | 'join'; text: string };

const words = (problem: unknown): string =>
  problem instanceof Error ? problem.message : String(problem);

/**
 * Leave `channel` and come straight back into it.
 *
 * `key` is passed to the join only: a PART takes the channel off the server's
 * autojoin list together with its key, so a `+k` channel comes back only if the
 * reader says the key again — `/rejoin la-chiave`.
 */
export async function rejoin(
  doors: RejoinDoors,
  network: string,
  channel: string,
  key?: string,
): Promise<RejoinOutcome> {
  try {
    await doors.part(network, channel);
  } catch (problem: unknown) {
    // Nothing was left, so nothing is asked back: one message, one request.
    return { ok: false, step: 'part', text: words(problem) };
  }
  try {
    await doors.join(network, channel, key);
  } catch (problem: unknown) {
    return { ok: false, step: 'join', text: words(problem) };
  }
  return { ok: true };
}
