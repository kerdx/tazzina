import type { Key } from './i18n';

/**
 * What a pass of the engine carries, as a screen reads it.
 *
 * The classification is `tazzina_doors::e2e_lines`, and the `e2e_engine` door hands its
 * answer through `with_e2e_pass`: what comes back has `lines` — each already placed in
 * the window it belongs to — and `notes`. Nothing here derives anything, because there
 * is nothing left to derive: an effect that is not a line is silent, a line with an
 * empty body is not a row, and the window is the id `/boot` already gave.
 *
 * Two rules the crate keeps so this file does not have to:
 *
 * - a line is **placed by the frame**: `channel` when the message was sent to a channel,
 *   the peer's nick when it is a direct message, and never the window it was read from —
 *   an encrypted line can arrive while the reader is looking at something else;
 * - `own` means one of this account's **other** devices sent it. It is drawn as sent,
 *   because it is; showing it as received would say somebody wrote to us.
 */

/** One decrypted line, ready to be drawn. */
export interface E2eLine {
  network: string;
  /** The nick the line is from — or, when `own`, the nick it was sent to. */
  peer: string;
  /** The channel it was sent to, or `null` for a direct message. */
  channel: string | null;
  body: string;
  own: boolean;
  msgid: string;
  /** `network/channel` or `network/peer`: the id `/boot` gives a window. */
  window: string;
}

/**
 * A sentence to draw where a line could not be, and the words to fill it.
 *
 * None of the four is an error of this client: an alarm is a peer whose master changed,
 * a refusal is a peer that could not read something we sent, an unreadable row is one
 * this build cannot open, and an unsupported one is an inner message it does not draw —
 * all four are news a reader can act on. The sentences are in `locales/`.
 */
export interface E2eNote {
  /** `live.e2eAlarm`, `live.e2eRefused`, `live.e2eUnreadable` or `live.e2eUnsupported`. */
  key: Key;
  params: Record<string, string>;
}

/** The two arrays `with_e2e_pass` adds to an `E2ePass`. */
export interface E2ePassRows {
  lines: E2eLine[];
  notes: E2eNote[];
}
