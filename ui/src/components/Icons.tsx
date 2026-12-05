/**
 * One icon set, drawn on a 24px grid with a 1.6 stroke — no emoji standing in
 * for glyphs. Every icon inherits `currentColor`, so a theme switch needs no
 * icon work.
 */
import type { ReactNode } from 'react';

interface Props {
  size?: number;
  className?: string;
  /** `currentColor` fills the shape: one icon in the set is a solid mark. */
  fill?: string;
}

function Frame({ children, size = 20, className, fill = 'none' }: Props & { children: ReactNode }) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={fill}
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {children}
    </svg>
  );
}

export const SearchIcon = (p: Props) => (
  <Frame {...p}>
    <circle cx="11" cy="11" r="7" />
    <path d="m16.6 16.6 4.4 4.4" />
  </Frame>
);

export const SlidersIcon = (p: Props) => (
  <Frame {...p}>
    <path d="M4 7h9M17 7h3M4 17h3M11 17h9" />
    <circle cx="15" cy="7" r="2.2" />
    <circle cx="9" cy="17" r="2.2" />
  </Frame>
);

export const LogoutIcon = (p: Props) => (
  <Frame {...p}>
    <path d="M14 4h4a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-4" />
    <path d="M10 8l-4 4 4 4M6 12h9" />
  </Frame>
);

export const MenuIcon = (p: Props) => (
  <Frame {...p}>
    <path d="M4 7h16M4 12h16M4 17h16" />
  </Frame>
);

export const MoreIcon = (p: Props) => (
  <Frame {...p}>
    <circle cx="5.5" cy="12" r="1.5" fill="currentColor" stroke="none" />
    <circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none" />
    <circle cx="18.5" cy="12" r="1.5" fill="currentColor" stroke="none" />
  </Frame>
);

export const InfoIcon = (p: Props) => (
  <Frame {...p}>
    <circle cx="12" cy="12" r="8.5" />
    <path d="M12 11v5.5M12 8.2v.1" />
  </Frame>
);

export const UsersIcon = (p: Props) => (
  <Frame {...p}>
    <circle cx="9.5" cy="9" r="3.3" />
    <path d="M3.5 19c.5-3 3-4.6 6-4.6s5.5 1.6 6 4.6" />
    <path d="M16 6.4a3.2 3.2 0 0 1 0 6.2M17.5 14.9c2 .5 3.3 1.9 3.6 4.1" />
  </Frame>
);

export const PaperclipIcon = (p: Props) => (
  <Frame {...p}>
    <path d="M20 11.5 12.3 19a4.6 4.6 0 0 1-6.5-6.5l8-8a3 3 0 0 1 4.3 4.3l-7.8 7.8a1.5 1.5 0 0 1-2.1-2.1l7-7" />
  </Frame>
);

export const SmileIcon = (p: Props) => (
  <Frame {...p}>
    <circle cx="12" cy="12" r="8.5" />
    <path d="M8.8 14.2a4 4 0 0 0 6.4 0" />
    <path d="M9.3 9.6v.1M14.7 9.6v.1" />
  </Frame>
);

export const SendIcon = (p: Props) => (
  <Frame {...p}>
    <path d="M20.5 3.5 3.8 10.2l6.2 2.4 2.4 6.2 7.1-15.3Z" />
    <path d="M20.5 3.5 10 13.9" />
  </Frame>
);

/** A key: the account's own credentials, which is what a second factor is about. */
export const KeyIcon = (p: Props) => (
  <Frame {...p}>
    <circle cx="8.2" cy="15.8" r="3.6" />
    <path d="M10.9 13.1 19 5 M16.2 7.8l2.4 2.4 M13.7 10.3l2.4 2.4" />
  </Frame>
);

export const LockIcon = (p: Props) => (
  <Frame {...p}>
    <rect x="5.5" y="10.5" width="13" height="9.5" rx="2.4" />
    <path d="M8.7 10.5V8.2a3.3 3.3 0 0 1 6.6 0v2.3" />
  </Frame>
);

/** Open eye: the secret is on screen, so the button hides it again. */
export const EyeIcon = (p: Props) => (
  <Frame {...p}>
    <path d="M2.6 12S6.1 5.9 12 5.9 21.4 12 21.4 12 17.9 18.1 12 18.1 2.6 12 2.6 12Z" />
    <circle cx="12" cy="12" r="3.1" />
  </Frame>
);

/** Struck-through eye: the secret is masked, so the button reveals it. */
export const EyeOffIcon = (p: Props) => (
  <Frame {...p}>
    <path d="M9.9 6.2A8.9 8.9 0 0 1 12 5.9c5.9 0 9.4 6.1 9.4 6.1a17 17 0 0 1-2.6 3.3" />
    <path d="M6.3 7.8A16.6 16.6 0 0 0 2.6 12S6.1 18.1 12 18.1c1.8 0 3.4-.6 4.7-1.5" />
    <path d="M4 4l16 16" />
  </Frame>
);

export const BellOffIcon = (p: Props) => (
  <Frame {...p}>
    <path d="M9.4 5.6A5.4 5.4 0 0 1 17.4 10v3.2l1.4 2.3H8" />
    <path d="M5.2 15.5 6.6 13V10a5.4 5.4 0 0 1 .7-2.6" />
    <path d="M10.2 19.4a1.9 1.9 0 0 0 3.6 0M4 4l16 16" />
  </Frame>
);

export const PinIcon = (p: Props) => (
  <Frame {...p}>
    <path d="M9 4h6l-1 5 3.2 3.2H6.8L10 9 9 4Z" />
    <path d="M12 12.2V20" />
  </Frame>
);

/** What the server recommends: a five-point star, closed so it fills at small sizes. */
export const StarIcon = (p: Props) => (
  <Frame {...p}>
    <path d="m12 3.6 2.55 5.17 5.7.83-4.13 4.03.98 5.68L12 16.63 6.9 19.31l.98-5.68L3.75 9.6l5.7-.83L12 3.6Z" />
  </Frame>
);

export const ReplyIcon = (p: Props) => (
  <Frame {...p}>
    <path d="M9.5 15.5 4 10l5.5-5.5" />
    <path d="M4 10h8.5a7 7 0 0 1 7 7v2" />
  </Frame>
);

export const CopyIcon = (p: Props) => (
  <Frame {...p}>
    <rect x="9" y="9" width="11" height="11" rx="2.2" />
    <path d="M15 6.2V5.4A1.4 1.4 0 0 0 13.6 4H5.4A1.4 1.4 0 0 0 4 5.4v8.2A1.4 1.4 0 0 0 5.4 15h.8" />
  </Frame>
);

export const ChevronDownIcon = (p: Props) => (
  <Frame {...p}>
    <path d="m6 9.5 6 6 6-6" />
  </Frame>
);

export const CheckIcon = (p: Props) => (
  <Frame {...p}>
    <path d="m5 12.5 4.5 4.5L19 7" />
  </Frame>
);

export const CloseIcon = (p: Props) => (
  <Frame {...p}>
    <path d="M6 6l12 12M18 6 6 18" />
  </Frame>
);

export const PlusIcon = (p: Props) => (
  <Frame {...p}>
    <path d="M12 5v14M5 12h14" />
  </Frame>
);

export const SunIcon = (p: Props) => (
  <Frame {...p}>
    <circle cx="12" cy="12" r="4.2" />
    <path d="M12 3v2.2M12 18.8V21M3 12h2.2M18.8 12H21M5.6 5.6l1.6 1.6M16.8 16.8l1.6 1.6M18.4 5.6l-1.6 1.6M7.2 16.8l-1.6 1.6" />
  </Frame>
);

export const MoonIcon = (p: Props) => (
  <Frame {...p}>
    <path d="M20 14.5A8.2 8.2 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5Z" />
  </Frame>
);

/** Four themes is a menu, not a toggle: the trigger is a palette, not a sun. */
export const PaletteIcon = (p: Props) => (
  <Frame {...p}>
    <path d="M12 3.2a8.8 8.8 0 1 0 0 17.6h1.4a1.9 1.9 0 0 0 .3-3.8 1.9 1.9 0 0 1 .3-3.7h3.1a4 4 0 0 0 4-4c0-3.4-4.1-6.1-9.1-6.1Z" />
    <circle cx="8.1" cy="9.2" r="1.05" fill="currentColor" stroke="none" />
    <circle cx="12" cy="7.4" r="1.05" fill="currentColor" stroke="none" />
    <circle cx="7.7" cy="13.2" r="1.05" fill="currentColor" stroke="none" />
  </Frame>
);

export const BackIcon = (p: Props) => (
  <Frame {...p}>
    <path d="M14.5 5 7.5 12l7 7" />
  </Frame>
);

export const ArrowDownIcon = (p: Props) => (
  <Frame {...p}>
    <path d="M12 5v14M6 13l6 6 6-6" />
  </Frame>
);

export const FileIcon = (p: Props) => (
  <Frame {...p}>
    <path d="M13.5 3.5H7a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V9l-5.5-5.5Z" />
    <path d="M13.5 3.5V9H19" />
  </Frame>
);

export const BellIcon = (p: Props) => (
  <Frame {...p}>
    <path d="M9.4 5.6A5.4 5.4 0 0 1 17.4 10v3.2l1.4 2.3H5.2l1.4-2.3V10a5.4 5.4 0 0 1 2.8-4.4Z" />
    <path d="M10.2 19.4a1.9 1.9 0 0 0 3.6 0" />
  </Frame>
);

/** A language is a globe: names of languages in their own words are what it holds. */
export const GlobeIcon = (p: Props) => (
  <Frame {...p}>
    <circle cx="12" cy="12" r="8.4" />
    <path d="M3.8 12h16.4M12 3.6c2.2 2.4 3.3 5.3 3.3 8.4S14.2 18 12 20.4c-2.2-2.4-3.3-5.3-3.3-8.4S9.8 6 12 3.6Z" />
  </Frame>
);

/** Newest first or alphabetical: two lengths of line that say "sorted". */
export const SortIcon = (p: Props) => (
  <Frame {...p}>
    <path d="M4 6.5h11M4 12h8M4 17.5h5" />
    <path d="M17.5 8.5v10M14.8 15.8l2.7 2.7 2.7-2.7" />
  </Frame>
);

/** One column or tabs: a pane split in two, which is what the choice changes. */
/**
 * How a thread is drawn: a bubble, a line of log, a bubble with a tail.
 *
 * Three marks in a row, because the setting is three grammars of the same window —
 * a glyph that drew one of them would be picking a side.
 */
export const ThreadIcon = (p: Props) => (
  <Frame {...p}>
    <rect x="3.5" y="4.5" width="10" height="5" rx="2.5" />
    <path d="M16.5 12h4M3.5 12h10M3.5 19.5h13" />
  </Frame>
);

export const LayoutIcon = (p: Props) => (
  <Frame {...p}>
    <rect x="4" y="5" width="16" height="14" rx="2.2" />
    <path d="M4 9.4h16M10.2 9.4V19" />
  </Frame>
);

/** How far apart two rows stand: the same three lines, at two densities. */
export const DensityIcon = (p: Props) => (
  <Frame {...p}>
    <path d="M4 6h16M4 11h16M4 19h16" />
  </Frame>
);

/** A capital, with the arrow that says which way this setting goes. */
export const TextSizeIcon = (p: Props) => (
  <Frame {...p}>
    <path d="M3.5 19 9 5.5 14.5 19" />
    <path d="M5.8 14.2h6.4" />
    <path d="M19 18.5V7" />
    <path d="M16.6 9.4 19 7l2.4 2.4" />
  </Frame>
);

/** The conversation list itself, for the group that holds its two choices. */
export const ListIcon = (p: Props) => (
  <Frame {...p}>
    <path d="M9 6.5h11M9 12h11M9 17.5h11" />
    <circle cx="5" cy="6.5" r="1.05" fill="currentColor" stroke="none" />
    <circle cx="5" cy="12" r="1.05" fill="currentColor" stroke="none" />
    <circle cx="5" cy="17.5" r="1.05" fill="currentColor" stroke="none" />
  </Frame>
);

/** The saved servers: two units in a stack, the way an address book is drawn. */
export const ServerIcon = (p: Props) => (
  <Frame {...p}>
    <rect x="3.6" y="4.6" width="16.8" height="6.2" rx="1.7" />
    <rect x="3.6" y="13.2" width="16.8" height="6.2" rx="1.7" />
    <path d="M6.9 7.7h.01M6.9 16.3h.01" />
  </Frame>
);

/** A connection: the arcs of a signal, the dot where it lands. The rail's
 * «Connessione» (keep nick, perform, vhost, oper) used to fly the server's own
 * glyph, so two different destinations looked identical. */
export const SignalIcon = (p: Props) => (
  <Frame {...p}>
    <path d="M8.6 14.6a4.8 4.8 0 0 1 6.8 0" />
    <path d="M5.8 11.4a8.8 8.8 0 0 1 12.4 0" />
    <circle cx="12" cy="17.6" r="1.1" />
  </Frame>
);

/** The archive: a box you keep, closed, with the seam where the lid meets it. */
export const ArchiveIcon = (p: Props) => (
  <Frame {...p}>
    <rect x="4.2" y="3.6" width="15.6" height="4.6" rx="1.4" />
    <path d="M5.6 8.2v10.4a1.8 1.8 0 0 0 1.8 1.8h9.2a1.8 1.8 0 0 0 1.8-1.8V8.2" />
    <path d="M9.4 12.6h5.2" />
  </Frame>
);
