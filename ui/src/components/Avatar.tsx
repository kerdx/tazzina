/**
 * The tile that stands for a window or a nick.
 *
 * One grammar for both: two characters on a flat ground taken from the tokens,
 * a squircle for a window and a circle for a person. Shape is the whole
 * difference — colour said nothing a name does not already say, and eight
 * gradients over twenty rows is a list that reads as a palette instead of as
 * text.
 *
 * The gradient pairs survive for the one place where a hue still identifies
 * somebody without a name next to it: `authorColor`, for a nick in the thread.
 */
import { themeNick } from '../serverTheme';

const PAIRS: [string, string][] = [
  ['#e17076', '#c14a5a'], // red
  ['#eda86c', '#cc7f43'], // orange
  ['#a695e7', '#7f68cf'], // violet
  ['#7bc862', '#4f9d3a'], // green
  ['#6ec9cb', '#3f9ea0'], // cyan
  ['#65aadd', '#3c7fb8'], // blue
  ['#ee7aae', '#c9548a'], // pink
  ['#8b9db5', '#63758c'], // slate
];

export function authorColor(seed: string): string {
  // A theme from the server carries sixteen nick inks and is the account saying
  // «these are the sixteen», so it wins while it is applied; a slot it does not
  // carry falls back to the local pair.
  return themeNick(seed) ?? pairFor(seed)[0];
}

function pairFor(seed: string): [string, string] {
  let hash = 0;
  for (const char of seed) hash = (hash * 33 + char.charCodeAt(0)) >>> 0;
  return PAIRS[hash % PAIRS.length];
}

export function initials(name: string): string {
  const clean = name.replace(/^[#&@+%~]/, '');
  // A window is a place, not a person: two letters of its own name read better
  // than initials of words ("#it-opers" → IT, not IO).
  if (/^[#&]/.test(name)) return clean.slice(0, 2).toUpperCase();
  const parts = clean.split(/[-_.\s]+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return clean.slice(0, 2).toUpperCase();
}

interface Props {
  name: string;
  size?: number;
  /** Draw the small presence dot Telegram puts under a person's avatar. */
  presence?: 'online' | 'offline' | null;
  className?: string;
  /**
   * A peer's real avatar, when the server has cached one (`§1`, `/peer_avatar`).
   *
   * A data URL, because the route wants a bearer and an `<img src>` cannot send
   * one. Absent — which is the common case, the cache is best-effort and filled
   * only when a peer answers a CTCP AVATAR — the monogram stands in, so the tile
   * never waits on the network to say who somebody is.
   */
  src?: string | null;
}

export function Avatar({ name, size = 54, presence = null, className = '', src = null }: Props) {
  const isWindow = /^[#&]/.test(name);
  return (
    <span
      className={`avatar ${isWindow ? 'avatar-window' : ''} ${src ? 'avatar-photo' : ''} ${className}`}
      style={{
        width: size,
        height: size,
        fontSize: Math.round(size * 0.34),
        borderRadius: isWindow ? '34%' : '50%',
      }}
      aria-hidden="true"
    >
      {src ? <img src={src} alt="" /> : initials(name)}
      {presence && <span className={`presence presence-${presence}`} />}
    </span>
  );
}
