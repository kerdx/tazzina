/**
 * Telegram's avatar grammar: a curated pair of gradient stops per identity
 * (not a hash into 360 hues, which produces muddy olive and neon pink), a
 * squircle for windows and a circle for people.
 */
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
  return pairFor(seed)[0];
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
}

export function Avatar({ name, size = 54, presence = null, className = '' }: Props) {
  const [from, to] = pairFor(name);
  const isWindow = /^[#&]/.test(name);
  return (
    <span
      className={`avatar ${isWindow ? 'avatar-window' : ''} ${className}`}
      style={{
        width: size,
        height: size,
        fontSize: Math.round(size * 0.34),
        borderRadius: isWindow ? '34%' : '50%',
        // A channel is a place, not an identity: a hue identifies nobody there,
        // and eight gradients over twenty channels is a rainbow fighting the
        // accent on the row that is open. The tile is flat and inked with tokens
        // (`.avatar-window`); a person keeps the gradient, because two people who
        // look alike are two people confused.
        backgroundImage: isWindow ? undefined : `linear-gradient(145deg, ${from}, ${to})`,
      }}
      aria-hidden="true"
    >
      {initials(name)}
      {presence && <span className={`presence presence-${presence}`} />}
    </span>
  );
}
