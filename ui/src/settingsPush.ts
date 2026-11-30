/**
 * The four user-topic pushes that carry a setting, and the one rule they share.
 *
 * `CLIENT_PROTOCOL.md` §4d/§4d-bis, and it says it in capitals: **the key is
 * ALWAYS PRESENT and `null` is a MEANING, not an absence.** `null` is how «I
 * cleared it» travels — for `quit_part_reason` QUIT falls back to its own
 * `"user-disconnect"` and PART goes bare, for `auto_away_reason` the bouncer keeps
 * its built-in text, for `away_nick_suffix` the rename is off. So a client that
 * read a missing key as the same thing as a `null` one, or that coalesced `null`
 * into its last known value, would show a setting the server will never use.
 *
 * Hence the shape here: a push is recognised only when its key is **present**, and
 * its value is carried as `null` when it is null. An absent key is not a push this
 * client understands.
 */

/**
 * `auto_away_debounce_seconds` is three states in one scalar: `null` = no
 * preference (the server's own default decides), `0` = auto-away **off**, any
 * other integer = seconds of silence. The wire builder sends `0` for the stored
 * `:disabled` (`user_settings/wire.ex::auto_away_debounce_changed/1`).
 */
export type SettingsPush =
  | { kind: 'auto_away_debounce'; seconds: number | null }
  | { kind: 'auto_away_reason'; reason: string | null }
  | { kind: 'quit_part_reason'; reason: string | null }
  | { kind: 'away_nick_suffix'; suffix: string | null };

function holds(payload: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(payload, key);
}

/** `number`, `null`, or a refusal — a string where a number belongs is not one. */
function secondsOf(value: unknown): number | null | undefined {
  if (value === null) return null;
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return value;
  return undefined;
}

function textOf(value: unknown): string | null | undefined {
  if (value === null) return null;
  if (typeof value === 'string') return value;
  return undefined;
}

/**
 * The push a frame is, or null when it is not one of the four.
 *
 * `payload` is the whole frame payload (it carries `kind` and `network` beside the
 * field), which is why the field is looked up by name rather than by shape.
 */
export function pushOf(
  kind: string,
  payload: Record<string, unknown>,
): SettingsPush | null {
  switch (kind) {
    case 'auto_away_debounce_changed': {
      if (!holds(payload, 'auto_away_debounce_seconds')) return null;
      const seconds = secondsOf(payload.auto_away_debounce_seconds);
      return seconds === undefined ? null : { kind: 'auto_away_debounce', seconds };
    }
    case 'auto_away_reason_changed': {
      if (!holds(payload, 'auto_away_reason')) return null;
      const reason = textOf(payload.auto_away_reason);
      return reason === undefined ? null : { kind: 'auto_away_reason', reason };
    }
    case 'quit_part_reason_changed': {
      if (!holds(payload, 'quit_part_reason')) return null;
      const reason = textOf(payload.quit_part_reason);
      return reason === undefined ? null : { kind: 'quit_part_reason', reason };
    }
    case 'away_nick_suffix_changed': {
      if (!holds(payload, 'away_nick_suffix')) return null;
      const suffix = textOf(payload.away_nick_suffix);
      return suffix === undefined ? null : { kind: 'away_nick_suffix', suffix };
    }
    default:
      return null;
  }
}
