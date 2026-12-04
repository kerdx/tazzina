/**
 * What a network says it can do, as `isupport_changed` reports it.
 *
 * Grappa parses the 005 RPL_ISUPPORT tokens server-side and pushes the *typed*
 * facts (`Wire.isupport_changed_payload/0`), never the raw token bag: which mode
 * letters exist, which of them are membership modes and with which sigil, which
 * take a parameter, which lists can be queried. That is why this module holds a
 * table and not a parser — the parsing happened upstream.
 *
 * It matters because everything the client used to hard-code is a property of
 * the ircd, not of IRC: the rank order (`~ & @ % +` on a PREFIX-rich network,
 * `@ % +` on a plain one), whether `+t` is a flag or needs a value, and whether a
 * ban list can be asked for at all.
 */

/**
 * The widest rank order tazzina knows, senior first.
 *
 * The fallback, not the truth: a network that advertises `PREFIX` narrows and
 * orders this by itself (the fold's `ranks_on_the_window`), and this list is what a
 * window ranks with
 * before the 005 arrives — wide enough to place a founder on a network that has
 * one, so a `~` never reads as a plain member in the meantime.
 */
export const DEFAULT_RANKS = ['~', '&', '@', '%', '+'] as const;

/** `PREFIX=(qaohv)~&@%+` as the wire sends it: a letter→sigil map and the order. */
/**
 * A name folded the way the network folds it (`casemapping`, RFC 1459 §2.2).
 *
 * `rfc1459` — what the ircds this client has met advertise — folds `[]\~` to `{}|^` on top
 * of the ASCII case fold, so `anna[` and `anna{` are one person. Without a table the fold is
 * ASCII, which is what the wire itself does (`event::fold`).
 *
 * The case fold is **ASCII only**, like the Rust twin (`isupport::fold_by`, which calls
 * `to_ascii_lowercase`): a name travels as bytes and the network's `CASEMAPPING` is `ascii`,
 * so `É` is not `é` here and must not become one. JavaScript's `toLowerCase()` folds the
 * Unicode way — and on a decomposed or dotted capital it does not even keep the length — so
 * the two sides of one fact disagreed: `/msg #café` was one window on the server and two
 * here.
 */
export function foldBy(name: string, casemapping: string | undefined): string {
  // The value a 005 publishes is `strict-rfc1459`; the reversed spelling is accepted
  // because this file wrote it that way for a while. Its Rust twin is
  // `isupport::fold_by`, and the two must agree about which letters fold.
  const rfc =
    casemapping === 'rfc1459' ||
    casemapping === 'strict-rfc1459' ||
    casemapping === 'rfc1459-strict';
  const tilde = casemapping === 'rfc1459';
  let out = '';
  // `for … of` walks code points, as Rust's `chars()` does: an accented letter or an
  // emoji is one character on both sides and is copied through untouched.
  for (const character of name) {
    const lower = character >= 'A' && character <= 'Z' ? character.toLowerCase() : character;
    out +=
      rfc && lower === '['
        ? '{'
        : rfc && lower === ']'
          ? '}'
          : rfc && lower === '\\'
            ? '|'
            : tilde && lower === '~'
              ? '^'
              : lower;
  }
  return out;
}

/**
 * The markers a channel name can start with when the network has not said.
 *
 * RFC 2812 §2.3.1's wide set: `#` and `&` are the two every network has, `+` and `!`
 * the two a network that publishes a wider `CHANTYPES` adds.
 */
export const WIDE_CHANTYPES = ['#', '&', '+', '!'];

/**
 * Whether a name is a channel on this network.
 *
 * The network's own `CHANTYPES` answers when it has published one; a guess at `#&` is
 * what turned a `+canale` into a conversation. The Rust twin is
 * `tazzina_doors::slash::is_channel`.
 */
export function isChannelName(name: string, chantypes: string[] | undefined): boolean {
  const first = name.charAt(0);
  if (first === '') return false;
  const markers = chantypes === undefined || chantypes.length === 0 ? WIDE_CHANTYPES : chantypes;
  return markers.some((marker) => marker.startsWith(first));
}

/** Whether two names are one name on a network that folds with `casemapping`. */
export function sameName(left: string, right: string, casemapping: string | undefined): boolean {
  return foldBy(left, casemapping) === foldBy(right, casemapping);
}

export interface Isupport {
  chanmodes: {
    /** Type A: the list modes (`b`, `e`, `I`), always with a parameter. */
    a: string[];
    /** Type B: always with a parameter (`k`). */
    b: string[];
    /** Type C: a parameter only when being set (`l`). */
    c: string[];
    /** Type D: never a parameter (`i`, `m`, `n`, …). */
    d: string[];
  };
  /** Membership mode letter → the sigil that prefixes the nick. */
  prefix: Record<string, string>;
  /**
   * The same token's mode letters, **highest rank first**. The map above has no
   * order (JSON objects do not keep rank), so rank is a second projection and
   * not something a reader can recover from the table beside it.
   */
  prefixOrder: string[];
  /** The sigils that open a channel name on this network. */
  chantypes: string[];
  /** The type-A letters the server knows how to answer a list query for. */
  listModesQueryable: string[];
  maxlist: Record<string, number>;
  /** `null` means «not advertised», which every reader must read as «do not enforce». */
  nicklen: number | null;
  channellen: number | null;
  topiclen: number | null;
  casemapping: string;
  /**
   * The per-frame budget base, and `null` when the server predates the field —
   * an absent ceiling is not a ceiling of zero.
   */
  frameBudgetBase: number | null;
  /** The 005 `NETWORK=` token, when the network advertises one. */
  network: string | null;
}


/**
 * The membership sigils, highest rank first.
 *
 * An advertised network answers its own order; one that has not spoken yet
 * answers [`DEFAULT_RANKS`], so a window is never unranked.
 */
