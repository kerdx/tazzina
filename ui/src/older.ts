/**
 * How much scrollback is left behind the oldest row on screen.
 *
 * Paging back used to guess: a page shorter than the limit meant the window had
 * run out. That is a rule about the *transport*, not about the server, and it is
 * wrong in the one case the reader notices — a channel whose history was pruned
 * to exactly a multiple of the page size offers a button that answers with
 * nothing.
 *
 * `GET …/messages/count?after=0` answers the total the paging reads: the same
 * filter (`own_nick`, the presence posture) the pages go through, so the number
 * counts exactly the rows the thread would draw. Subtract what the thread holds
 * and the remainder is what «Carica i precedenti» would still bring.
 *
 * The subtraction is sound because the thread is a contiguous suffix of the
 * window: it was built from the newest page and every later page was the one
 * immediately before it (`?before=<oldest id>`), never a jump.
 */
export function olderRemaining(total: number | undefined, held: number): number | null {
  if (total === undefined) return null;
  const rest = total - held;
  return rest > 0 ? rest : 0;
}
