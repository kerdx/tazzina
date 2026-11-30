import type { E2eDevice } from './api';

/**
 * The E2E identity, as a screen can honestly show it.
 *
 * A `did` is eleven characters derived from the device key, and it is the only name
 * a device has: grappa stores no label for one, and this client has no local
 * identity state to label it with. So the screen says the `did` and, beside it, the
 * two facts the server keeps about that device — when it was registered and when it
 * last read its own inbox — because «a device that stopped reading» is exactly what
 * a peer sees as «gone».
 */

/** The `did`, shortened only when it is absurd — eleven characters is already short. */
export function deviceLabel(device: E2eDevice): string {
  const did = (device.did ?? '').trim();
  if (did !== '') return did;
  // A device registered before `did` was in the read: derive a face for it from the
  // key, so a row is never nameless.
  const key = (device.ed25519 ?? '').trim();
  if (key !== '') return key.slice(0, 8);
  return '';
}

/**
 * When this device was last seen, in the reader's language for «never».
 *
 * `null` and absent are the same answer here — an older server omits the field and a
 * newer one sends `null` — and neither is «just now».
 */
export function lastSeen(device: E2eDevice): string | null {
  const at = (device.last_seen_at ?? '').trim();
  return at === '' ? null : at;
}

/**
 * The devices in the order the server sent them, which is **oldest first** and worth
 * keeping: the first row is the device that created the identity, and «which one do
 * I revoke» is a question about age as much as about names.
 */
export function devicesInOrder(devices: E2eDevice[] | undefined): E2eDevice[] {
  return [...(devices ?? [])];
}

/**
 * Which listed key belongs to which device, for a screen that has both answers.
 *
 * The list names keys, the devices route names `did`s: a reader who wants to revoke
 * one device needs the pair. A key in the list with no registered device is a state
 * the server refuses on PUT, so it is reported rather than hidden — a list that names
 * a key nobody holds is a list a peer will encrypt to and lose.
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
