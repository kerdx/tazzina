import type { E2eEffect } from './api';
import type { Key } from './i18n';

/**
 * What the engine's answer means to a screen.
 *
 * The engine is in Rust (`e2e_engine::Engine`), because the crypto is vodozemac and a
 * webview has no business holding a ratchet. What comes back is a list of effects, and
 * this module is the only place that decides what each one becomes: a line in a
 * thread, or a sentence in the window it belongs to.
 *
 * Two rules, both about not lying:
 *
 * - A line is **placed by the frame**, not by this client's hopes: `channel` when the
 *   message was sent to a channel, the peer's nick when it is a direct message, and
 *   never the window it was read from — an encrypted line can arrive while the reader
 *   is looking at something else.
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
}

export function linesOf(effects: E2eEffect[] | undefined): E2eLine[] {
  const lines: E2eLine[] = [];
  for (const effect of effects ?? []) {
    if (effect.effect !== 'line') continue;
    const body = effect.body ?? '';
    // An empty body is not a line: `t: text` with nothing in it is a message a person
    // did not write, and an empty row reads as a rendering bug.
    if (body === '') continue;
    lines.push({
      network: effect.network,
      peer: effect.peer,
      channel: effect.channel ?? null,
      body,
      own: effect.own === true,
      msgid: effect.msgid,
    });
  }
  return lines;
}

/**
 * The window a line belongs to: `network/channel` for a channel message,
 * `network/peer` for a direct one — the ids `/boot` gives a window, so a line lands in
 * a thread that already exists instead of one this module invented.
 */
export function windowIdOf(line: E2eLine): string {
  return `${line.network}/${line.channel ?? line.peer}`;
}

/** A sentence to draw where a line could not be, and the words to fill it. */
export interface E2eNote {
  key: Key;
  params: Record<string, string>;
}

/**
 * The effects that are not lines, as sentences.
 *
 * None of them is an error of this client: an alarm is a peer whose master changed, a
 * refusal is a peer that could not read something we sent, and an unreadable row is
 * one this build cannot open — all three are news, and news a reader can act on.
 */
export function notesOf(effects: E2eEffect[] | undefined): E2eNote[] {
  const notes: E2eNote[] = [];
  for (const effect of effects ?? []) {
    switch (effect.effect) {
      case 'alarm':
        notes.push({ key: 'live.e2eAlarm', params: { peer: effect.peer } });
        break;
      case 'refused':
        notes.push({ key: 'live.e2eRefused', params: { peer: effect.peer, msgid: effect.msgid } });
        break;
      case 'unreadable':
        notes.push({
          key: 'live.e2eUnreadable',
          params: { peer: effect.peer, why: effect.why },
        });
        break;
      case 'unsupported':
        notes.push({ key: 'live.e2eUnsupported', params: { kind: effect.kind } });
        break;
      default:
        // A `line` is drawn, not said; an `ack` was consumed by the shell.
        break;
    }
  }
  return notes;
}

/**
 * The profile an identity lives under: one E2E identity per (account, network), and the
 * server in the key so two instances never share a device.
 *
 * `account` is `null` before `/me` answers, and that is a real profile — a session that
 * has not said who it is yet still has to be able to open what arrives, and a suffix
 * that changes once the name lands would be a second device.
 */
export function profileOf(server: string, account: string | null, network: string): string {
  return `${server}|${account ?? ''}|${network}`;
}
