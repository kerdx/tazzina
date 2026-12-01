import type { Credential, NetworkRow } from './api';

/**
 * The network pane's arithmetic: which keys a save sends, and what a saved
 * credential turns the row into.
 *
 * Kept out of the component because both rules are the kind that break silently:
 * a change object that carries a field the reader never touched erases it (the
 * wire reads `""` as «clear»), and folding the answer back in wrong makes the
 * form disagree with the server until the next `/boot`.
 *
 * ## Why this one stays in the webview
 *
 * The other readers of a server answer moved to
 * `crates/tazzina-doors/src/numerics.rs`; this one cannot, and the reasons are
 * worth writing down before someone tries again.
 *
 * - `draftOf` and `knownState` project a row into **the form the reader is
 *   typing in**, and their failure mode is not a missing label. A version of them
 *   that read a decoration the seam had not written would open every box blank,
 *   and `identityChange(row, blankDraft)` then sends `""` for every field — the
 *   wire's «erase it». The seam's failure mode here is data loss, which no other
 *   reader in this crate has.
 * - `identityChange` and `profileChange` diff those boxes against the stored row.
 *   A diff needs a call per save, and a call needs a door: `api.ts` is not this
 *   lot's, and a new IPC verb per question is the duplication this crate exists
 *   to end.
 * - `mergeCredential` and `applyKeepNick` fold an answer onto **the rows the pane
 *   holds**. Rust never sees those rows — the same wall `roster.rs` hit with the
 *   viewer's own rank, answered there by letting the policy travel and the
 *   arithmetic stay where the data is.
 */
export type NetworkField =
  | 'nick'
  | 'ident'
  | 'realname'
  | 'age'
  | 'gender'
  | 'location'
  | 'languages'
  | 'custom';

export type NetworkDraft = Record<NetworkField, string>;

export const IDENTITY_FIELDS = ['nick', 'ident', 'realname'] as const;
export const PROFILE_FIELDS = ['age', 'gender', 'location', 'languages', 'custom'] as const;

export const BLANK_DRAFT: NetworkDraft = {
  nick: '',
  ident: '',
  realname: '',
  age: '',
  gender: '',
  location: '',
  languages: '',
  custom: '',
};

const text = (value: string | null | undefined) => value ?? '';

/** The row's stored values as the boxes hold them; `null` is the empty form. */
export function draftOf(row: NetworkRow | null): NetworkDraft {
  if (!row) return { ...BLANK_DRAFT };
  return {
    nick: text(row.nick),
    ident: text(row.ident),
    realname: text(row.realname),
    age: text(row.age),
    gender: text(row.gender),
    location: text(row.location),
    languages: text(row.languages),
    custom: text(row.custom),
  };
}

/**
 * The keys that actually changed, and only those.
 *
 * An emptied box is sent as `""` — the wire's «clear it» — so the difference
 * between «leave it» and «erase it» is the difference between a key that is
 * absent and one that is empty, and this function is the only place that decides.
 */
function changed<T extends NetworkField>(
  row: NetworkRow | null,
  draft: NetworkDraft,
  fields: readonly T[],
): Partial<Record<T, string>> {
  const change: Partial<Record<T, string>> = {};
  if (row === null) return change;
  for (const field of fields) {
    if (draft[field] !== text(row[field])) change[field] = draft[field];
  }
  return change;
}

export function identityChange(row: NetworkRow | null, draft: NetworkDraft) {
  return changed(row, draft, IDENTITY_FIELDS);
}

export function profileChange(row: NetworkRow | null, draft: NetworkDraft) {
  return changed(row, draft, PROFILE_FIELDS);
}

/**
 * The write's answer folded into the row the screen draws.
 *
 * `nick` is deliberately untouched: `credential_to_json/1` carries the *stored*
 * nick, while the list row carries the live one, and the two diverge whenever
 * NickServ forces a ghost recovery. Copying the stored value over would make the
 * header claim a nick the session is not using.
 */
export function mergeCredential(row: NetworkRow, credential: Credential): NetworkRow {
  return {
    ...row,
    ident: credential.ident,
    realname: credential.realname,
    connection_state: credential.connection_state,
    connection_state_reason: credential.connection_state_reason,
    connection_state_changed_at: credential.connection_state_changed_at,
    age: credential.age,
    gender: credential.gender,
    location: credential.location,
    languages: credential.languages,
    custom: credential.custom,
    keep_nick: credential.keep_nick,
    avatar_url: credential.avatar_url,
    updated_at: credential.updated_at,
  };
}

/**
 * A `keep_nick_changed` folded onto the rows the pane already read (#2656).
 *
 * The pane opens on `GET /networks`, so a switch moved on another device would
 * stay drawn as it was until the page was left and re-opened — and the write is
 * idempotent, which makes a stale box one click away from undoing a real change.
 * The payload names the network twice (`network_id` and `network_slug`); the
 * slug is the path these rows are keyed by, so that is what is matched.
 */
export function applyKeepNick(
  rows: NetworkRow[],
  changed: { slug: string; keepNick: boolean },
): NetworkRow[] {
  return rows.map((row) =>
    row.slug === changed.slug ? { ...row, keep_nick: changed.keepNick } : row,
  );
}

/** `connected` / `parked`, or `null` for the server-internal `failed` and blanks. */
export function knownState(row: NetworkRow | null): 'connected' | 'parked' | null {
  if (row?.connection_state === 'connected') return 'connected';
  if (row?.connection_state === 'parked') return 'parked';
  return null;
}
