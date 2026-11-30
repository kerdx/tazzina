/**
 * The three pushes a `/LIST` scan reports through, and the one line they draw.
 *
 * `CLIENT_PROTOCOL.md` §9 lists them on the **user** topic, all named by the
 * network's slug: `directory_progress {count}`, `directory_complete {total}` and
 * `directory_failed {reason}`. None of them carries a row — the snapshot itself
 * is `GET …/directory` — so they are the *state of a scan*, and the pane that
 * asked for one is the only place they mean anything.
 *
 * The words are the server's, and so is the vocabulary: `reason` is carried as
 * sent (`"timeout"` today) because a client that mapped it to a word of its own
 * would be inventing a diagnosis the server did not give.
 */

/** One scan, as far as this client can tell. */
export type Scan =
  | { status: 'idle' }
  | { status: 'running'; count: number }
  | { status: 'done'; total: number }
  | { status: 'failed'; reason: string };

/** A tally: a finite, non-negative number, or nothing at all. */
function tallyOf(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

/** The scan a frame payload says, or null when it is not one of the three. */
export function scanOf(payload: Record<string, unknown>): Scan | null {
  switch (payload.kind) {
    case 'directory_progress': {
      const count = tallyOf(payload.count);
      return count === null ? null : { status: 'running', count };
    }
    case 'directory_complete': {
      const total = tallyOf(payload.total);
      return total === null ? null : { status: 'done', total };
    }
    case 'directory_failed': {
      const reason = typeof payload.reason === 'string' ? payload.reason : '';
      return reason === '' ? null : { status: 'failed', reason };
    }
    default:
      return null;
  }
}

/**
 * Whether the pane may ask for another scan.
 *
 * Only a scan that is **over** leaves the door open: a second `POST …/refresh`
 * while one is streaming is a request the server answers `202` and ignores, so a
 * button that stayed live would promise a scan that will not happen.
 */
export function canRefresh(scan: Scan): boolean {
  return scan.status !== 'running';
}
