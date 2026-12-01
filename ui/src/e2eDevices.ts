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
};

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
