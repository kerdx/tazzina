import type { E2eDevice } from './api';

/**
 * The two reads an E2E identity is looked at through, and the one question that needs
 * both of them.
 *
 * The per-device reading is in Rust: `tazzina_doors::e2e_lines::with_e2e_devices` dresses
 * the `e2e` door's `devices` answer, so every row arrives with `label` — the `did` grappa
 * derived, or the first eight characters of the key on a read old enough to have none —
 * and `lastSeen` (`null` for a device that never read its inbox). The order is the
 * server's, oldest first, and worth keeping: the first row is the device that created the
 * identity, and «which one do I revoke» is a question about age as much as about names.
 *
 * What cannot be dressed there is `listedButMissing`: it compares `GET …/e2e/list` with
 * `GET …/e2e/devices`, two separate answers, and no door returns them together — the pane
 * asks for both at once and hands them over here.
 */

/** A device as `with_e2e_devices` sends it: the row plus the two answers a screen needs. */
export type DressedDevice = E2eDevice & {
  label: string;
  lastSeen: string | null;
  /**
   * The `ed25519` identity in groups of four (`e2e_lines::device_fingerprint`).
   *
   * `label` is the `did`, a routing label the wire derives, and eleven characters of it
   * are all a server has ever had to say what a device is. This is the key itself: the
   * thing the other device shows and a verification compares, and the only answer a row
   * with no `did` has to «which one is that». `''` when the row carries no key.
   */
  fingerprint: string;
};

/**
 * What the signed-list read answered, in the four words a reader needs.
 *
 * Not an array and not `undefined`: `absent` is an account that never made a list (the
 * pane has a sentence for it), and `failed` is a **read that did not happen** — a 500, a
 * 403, a name that does not resolve — which must not be reported as «no list», because
 * that turns a transport failure into a statement about the account.
 */
export type SignedList =
  | { kind: 'reading' }
  | { kind: 'absent' }
  | { kind: 'keys'; keys: string[] }
  | { kind: 'failed'; problem: unknown };

/** The keys the signed list names, or `undefined` when the read did not say. */
export function listedKeys(list: SignedList): string[] | undefined {
  if (list.kind === 'keys') return list.keys;
  // A list that does not exist names nothing: no device is vouched for, which is a fact
  // about the account and not a gap in what we know.
  if (list.kind === 'absent') return [];
  return undefined;
}

/**
 * The devices a consent line may come from: the ones the signed list names.
 *
 * A consent line is a line **from a device**, and grappa refuses a `from` it does not
 * list (`422 unknown_device`). `GET …/e2e/devices` answers the registered devices,
 * listed or not, so the two answers have to be crossed before one is offered — the state
 * where they disagree is exactly the one the pane calls out beside them.
 *
 * `undefined` keys is a list we could not read: not evidence that a device is unlisted,
 * so nothing is filtered away on it.
 */
export function sendableDevices<T extends { ed25519?: string | null }>(
  devices: T[],
  keys: string[] | undefined,
): T[] {
  if (keys === undefined) return devices;
  const named = new Set(
    keys.map((key) => key.trim()).filter((key) => key !== ''),
  );
  return devices.filter((device) => named.has((device.ed25519 ?? '').trim()));
}

/**
 * Which listed key belongs to no registered device.
 *
 * The list names keys, the devices route names `did`s: a reader who wants to revoke one
 * device needs the pair. A key in the list with no registered device is a state the
 * server refuses on PUT, so it is reported rather than hidden — a list that names a key
 * nobody holds is a list a peer will encrypt to and lose.
 */
export function listedButMissing(
  list: string[] | undefined,
  devices: E2eDevice[] | undefined,
): string[] {
  const known = new Set(
    (devices ?? [])
      .map((device) => (device.ed25519 ?? '').trim())
      .filter((key) => key !== ''),
  );
  return (list ?? []).filter((key) => !known.has(key.trim()));
}

/**
 * Whether a failed device read is really «there is no identity here».
 *
 * A `404 not_found` from `GET …/e2e/devices` (or from the signed list beside it) is an
 * account that has not made an identity yet — a state, and the pane has a sentence for
 * it. Anything else is a refusal the reader has to see, and calling it «nessuna
 * identità» would tell them their identity is gone when the read was merely refused.
 */
export function identityMissing(problem: unknown): boolean {
  const raw = problem instanceof Error ? problem.message : String(problem);
  return /\b404\b|not_found/.test(raw);
}
