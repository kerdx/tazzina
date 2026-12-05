---
name: tazzina
description: The desktop client for grappa — a bouncer's windows drawn as conversations.
colors:
  harbour-navy: "#17212b"
  harbour-deep: "#0e1621"
  harbour-raised: "#1c2733"
  bubble-in: "#182533"
  bubble-out: "#2b5278"
  ink-primary: "#f2f6fa"
  ink-secondary: "#8fa2b5"
  ink-tertiary: "#8899ab"
  port-accent: "#5288c1"
  port-accent-ink: "#6ba0d8"
  port-accent-fill: "#4877ad"
  warning: "#e5a24c"
  danger-ink: "#f08a92"
  focus-ring: "#7ab0ea"
typography:
  display:
    fontFamily: "Inter Variable, Inter, ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, sans-serif"
    fontSize: "calc(40px * var(--type-scale))"
    fontWeight: 700
    lineHeight: 1.28
    letterSpacing: "-0.02em"
  title:
    fontFamily: "Inter Variable, Inter, ui-sans-serif, system-ui, sans-serif"
    fontSize: "calc(20px * var(--type-scale))"
    fontWeight: 650
    lineHeight: 1.28
  body:
    fontFamily: "Inter Variable, Inter, ui-sans-serif, system-ui, sans-serif"
    fontSize: "calc(14px * var(--type-scale))"
    fontWeight: 400
    lineHeight: 1.45
  label:
    fontFamily: "Inter Variable, Inter, ui-sans-serif, system-ui, sans-serif"
    fontSize: "calc(11px * var(--type-scale))"
    fontWeight: 600
    lineHeight: 1.28
    letterSpacing: "0.08em"
  log:
    fontFamily: "ui-monospace, SF Mono, JetBrains Mono, Cascadia Code, monospace"
    fontSize: "calc(13px * var(--type-scale))"
    fontWeight: 400
    lineHeight: 1.45
rounded:
  xs: "6px"
  sm: "8px"
  md: "10px"
  lg: "12px"
  xl: "16px"
  pill: "999px"
  bubble-tail: "4px"
spacing:
  s1: "4px"
  s2: "8px"
  s3: "12px"
  s4: "16px"
  s5: "20px"
  s6: "24px"
  s7: "32px"
  s8: "40px"
components:
  button-primary:
    backgroundColor: "{colors.port-accent}"
    textColor: "{colors.ink-primary}"
    typography: "{typography.label}"
    rounded: "{rounded.md}"
    padding: "0 16px"
    height: "40px"
  button-quiet:
    backgroundColor: "{colors.harbour-raised}"
    textColor: "{colors.ink-primary}"
    typography: "{typography.label}"
    rounded: "{rounded.md}"
    padding: "0 16px"
    height: "34px"
  composer-field:
    backgroundColor: "{colors.harbour-navy}"
    textColor: "{colors.ink-primary}"
    typography: "{typography.body}"
    rounded: "{rounded.lg}"
    padding: "9px 4px"
  bubble-incoming:
    backgroundColor: "{colors.bubble-in}"
    textColor: "{colors.ink-primary}"
    typography: "{typography.body}"
    rounded: "{rounded.lg}"
    padding: "4px 10px"
  bubble-outgoing:
    backgroundColor: "{colors.bubble-out}"
    textColor: "{colors.ink-primary}"
    typography: "{typography.body}"
    rounded: "{rounded.lg}"
    padding: "4px 10px"
  rail-row:
    backgroundColor: "{colors.harbour-raised}"
    textColor: "{colors.ink-primary}"
    typography: "{typography.body}"
    rounded: "{rounded.md}"
    padding: "6px 8px 6px 10px"
  day-label:
    backgroundColor: "{colors.harbour-deep}"
    textColor: "{colors.ink-tertiary}"
    typography: "{typography.label}"
    rounded: "{rounded.xs}"
    padding: "3px 0"
---

# Design System: tazzina

## Overview

**Creative North Star: "Il bancone"** — the counter.

tazzina is not a log you read and not a dashboard you operate: it is the counter where people
stand and talk, and the client's job is to keep the surface quiet enough that the conversation is
the loudest thing in the room. The counter is a public place with a private corner (the whisper of
a DM), a long marble top (the thread), a row of bottles behind it (the window rail) and the news of
the house chalked on a board (the `$server` window, the day seam).

The visual character is **quiet and precise**. Every number in this system was measured: contrast
ratios are recorded next to the token they justify, the type scale is a product of a dial the
reader turns, spacing sits on a 4px grid with no exceptions. Nothing is decorative, and nothing is
improvised: a colour is a role, a radius is a decision, and a component that invents a hex is a
bug. The three grammars (bubbles, log, macOS) are three idioms of the same voice, not three
products.

The declared anti-reference is **a web dashboard**: cards on cards, drop shadows standing in for
hierarchy, metric tiles, a filled sidebar with badges shouting. tazzina's hierarchy is textual and
tonal — the row, the seam, the ink — and depth appears where a thing actually floats (an overlay, a
bubble), never as wallpaper.

**Key Characteristics:**

- Three palettes × three grammars on two independent axes, all from one token file.
- A dark harbour navy as the default ground, with a single port-blue accent.
- Inter for the interface; monospace only where the grammar is a log.
- A 4px grid, a 34px row that scales with the reader's type size.
- Depth from four shadow tokens, each tied to a role; flat never means unfinished.
- Labels in tracked small caps; no uppercase shouting beyond 11px seams.

## Colors

The palette is a harbour at night: deep navy grounds, one blue accent that behaves like lamplight,
and ink that steps back in three measured tones.

### Primary

- **Port Accent** (#5288c1): the one accent — the primary button fill, the selected rail row, the
  composer's focus, the unread seam, links in incoming text. It is a fill, never body ink.
- **Port Accent Ink** (#6ba0d8): the accent when the accent is *a word*, not a ground. Measured to
  pass AA on the canvas it is printed on, which the fill itself does not.
- **Port Accent Fill** (#4877ad): the ground a white label sits on (4.65:1, where the accent is
  3.7:1). This is the difference between a button that passes and one that almost does.

### Neutral

- **Harbour Navy** (#17212b): the default surface — rail, header, panes, the composer's ground.
- **Harbour Deep** (#0e1621): the canvas behind the thread; the lowest ground in the room.
- **Harbour Raised** (#1c2733): the quiet button, the row that lifts on hover, a field at rest.
- **Bubble Incoming** (#182533): somebody else's sentence.
- **Bubble Outgoing** (#2b5278): the reader's own — the accent's hue, pushed dark so white ink
  still reads on it.
- **Ink Primary** (#f2f6fa), **Ink Secondary** (#8fa2b5), **Ink Tertiary** (#8899ab): three steps
  that are not a gradient but three jobs — sentences, metadata, and the 11px seams (timestamps,
  counts, day labels) that must still pass AA.
- **Focus Ring** (#7ab0ea): opaque, so it is a ring and not a tint; measured 6.65:1 at worst across
  the four grounds it lands on, against a 3:1 floor.

### Named Rules

**The Role Rule.** A colour is a role, never a value. A component reads `var(--text-secondary)`; it
never types a hex, and it never invents a fourth ink because the third looked weak.

**The Two-Measure Rule.** Every ink that carries words is measured against every ground it can land
on, and the measurement lives next to the token. The tertiary ink is at the floor of AA on purpose:
one step lighter and the timestamps stop being readable.

**The Axis Rule.** A palette may not decide a grammar. `data-scheme` says light or dark,
`data-skin` says bubbles, log or macOS, and any of the eighteen palettes can wear any of the three.

## Typography

**Display Font:** Inter Variable (with `ui-sans-serif`, `system-ui`, `-apple-system` fallbacks)
**Body Font:** Inter Variable, the same stack
**Label/Mono Font:** `ui-monospace` — `SF Mono`, `JetBrains Mono`, `Cascadia Code`

**Character:** one variable sans does the work of a family, at weights from 400 to 700, with
tracked small caps for the seams. The monospace never appears in the bubbles grammar: it is the
signature of the log grammar, where a row is a line of text and the clock is in front of it.

### Hierarchy

- **Display** (700, `40px × --type-scale`, 1.28): one surface, once — the door's tagline. The door
  is the only screen whose job is to persuade.
- **Title** (650, `20px × --type-scale`, 1.28): window names in the pane header, settings section
  heads.
- **Body** (400, `14px × --type-scale`, 1.45): every sentence in a bubble, every system line. The
  thread's measure is capped by the bubble, not by a `ch` value: `min(600px, 76%)`.
- **Label** (600, `11px × --type-scale`, `0.08em` tracking, uppercase): day seams, unread counts,
  group headings in the rail — small caps as a *seam*, never as a sentence.
- **Log** (400, `13px × --type-scale`, 1.45, monospace): the irssi grammar's rows, `12:01 <nick>`,
  with the clock moved in front by `order: -1`.

### Named Rules

**The One Dial Rule.** Every size is a base multiplied by `--type-scale`, and the row height is
`--row-base × --type-scale`. Bigger text never lands in a row measured for smaller text: the reader
turns one dial and the whole room follows.

**The Small Caps Are Seams Rule.** Uppercase tracking exists for 11px seams only. A sentence in
uppercase is a dashboard shouting; the counter does not shout.

## Layout

Three columns on a 4px grid: a **window rail** (`340px`), a **conversation sidebar** (`400px`), and
the thread with an optional right rail. A `56px` header spans each pane. The composer sits at the
bottom of the thread, `32px` controls inside it, and the window is not allowed below `900 × 560`
(`src-tauri/tauri.conf.json`): narrower than that and two of the three columns would be lies.

Density is a dial, not a constant: `--row-base` (34px) and `--type-scale` (1) are attributes on
`<html>`, both set by the reader, and the bubble's own three numbers (`--bubble-pad-y` 4px,
`--bubble-pad-x` 10px, `--bubble-gap` 4px) are declared *optical* and deliberately off the grid,
because on a rounded surface a gap reads smaller than the same number in a flat row.

Rhythm between blocks comes from the 4px scale (`--space-1` … `--space-8`), and the thread's
rhythm is its own: rows are separated by the bubble gap, a day seam gets `--space-3` above and
`--space-2` below, because a new day is a break and not another line.

## Elevation & Depth

The system is **lifted**: raised things cast, and the shadow says what kind of thing you are looking
at. Surfaces at rest carry the shallow one, a floating panel the middle one, a modal the deepest,
and a bubble carries 1px of shadow — just enough to sit on the canvas without becoming a card.

### Shadow Vocabulary

- **`--shadow-1`** (`0 1px 2px rgba(0, 0, 0, 0.28)`): controls and raised surfaces — the primary
  button, a field at rest, a rail row that lifts.
- **`--shadow-2`** (`0 14px 36px rgba(0, 0, 0, 0.42)`): floating panes and popovers — the composer
  area, a menu, a search field that detaches.
- **`--shadow-3`** (`0 26px 64px rgba(0, 0, 0, 0.5)`): modals and the top layer — the media viewer,
  the theme editor, a dialog.
- **`--bubble-shadow`** (`0 1px 2px rgba(0, 0, 0, 0.3)`): a bubble, and nothing else.

The light scheme re-measures the same three levels (`rgba(16, 24, 40, 0.08 / 0.14 / 0.18)`): a
shadow is a role with two values, not a value copied once.

### Named Rules

**The One Layer Higher Rule.** A shadow may only be one level above the thing it sits on. A popover
gets `--shadow-2` over a `--shadow-1` surface; two `--shadow-3` panels in the same view are a
stacking bug.

**The Bubble Is Not a Card Rule.** A bubble carries `--bubble-shadow` and never a pane shadow. If a
bubble needed `--shadow-2` to be seen, the ground is wrong, not the bubble.

## Shapes

Rounded, never pill-shaped except where the object is a token. The radius scale is
`6 / 8 / 10 / 12 / 16px` plus `999px`, and each step has a job: `--radius-md` (10px) for controls,
`--radius-lg` (12px) for bubbles and the composer, `--radius-xl` (16px) for panes that float,
`--radius-pill` only for the unread seam, the day pill's cousin and chips.

One corner is smaller than its three siblings: the bubble's tail is `4px`, on the side the speaker
is on (`--radius-lg --radius-lg --radius-lg 4px`). Avatars are the other geometry: a **squircle**
(`34%`) for a place — a channel, a network — and a **circle** (`50%`) for a person, with two
characters of the name when there is no photograph.

**The Signature Edge Rule.** A shape that means "somebody is speaking" gets the 4px tail; a shape
that means "something happened" is a seam (a hairline, a tracked label) and has no fill at all.

## Components

Restrained and discreet: controls are thin, hover is a whisper, and the focus ring is the one loud
thing on the page — because it is the only signal a keyboard reader gets.

### Buttons

- **Shape:** `40px` tall, `--radius-md` (10px), `0 16px` padding, 13px/600 label.
- **Primary:** `--accent` fill with `--text-on-accent`, `--shadow-1`. This is the only filled
  button; on the door it is the way in.
- **Quiet:** `--surface-raised` with `--divider` hairline and `--text-primary`, `34px` tall.
- **Hover / Focus:** hover moves one step (`--accent-hover`, or `--surface-hover`), never a
  transform; focus is `outline: 2px solid var(--focus); outline-offset: 2px`. Disabled is `0.5`
  opacity and a `not-allowed` cursor, never a grey repaint.

### Inputs / Fields

- **Style:** the composer is a `--radius-lg` box on `--surface` with a `--divider` hairline; the
  textarea inside has no border, no outline and no resize, and grows to `160px`.
- **Focus:** the border colour transitions to the accent in `--fast`; the ring appears only for
  `:focus-visible`.
- **Placeholder:** `--text-tertiary`; in the demo shell it is italic, which is the only italic in
  the interface.

### Cards / Containers

- **Corner Style:** `--radius-xl` (16px) for floating panes, `--radius-lg` for bubbles.
- **Background:** `--surface` for a pane, `--canvas` for the thread's ground, `--popover` for a menu.
- **Shadow Strategy:** see Elevation — one level above the parent, never two.
- **Border:** a 1px `--divider` hairline where two grounds of the same family meet.
- **Internal Padding:** `--space-2` … `--space-4`.

### Navigation

The window rail is a list of rows, `--row` tall (`34px × --type-scale`), each with an avatar, a
name in 14px, a last line in `--text-secondary`, and a clock in 11px tertiary. The selected row is
`--surface-active` with the accent as a 2px inset marker on the leading edge; hover is
`--surface-hover` in `--fast`. In the macOS grammar the selection is an accent fill instead, which
is the one place a grammar changes a component's *colour assignment* rather than its shape.

### Signature: the day seam

A new day is not a pill: it is a label at the left margin in 11px tracked small caps
(`--text-tertiary`) with a `1px --divider` hairline taking the rest of the width (`::after`,
flexed). It says «Oggi» and «Ieri» while those words are true and the reader's own `date_format`
after that. The macOS grammar removes the hairline and centres the caption; the log grammar draws
`--- OGGI ---`. The thread already has two pill-shaped things (a system line, the unread seam) and
the day deliberately is not a third.

### Signature: the row

One line of conversation is a `--row`-tall row: an avatar gutter of `34px`, then a bubble with the
4px tail, 4×10 padding, `--bubble-in` or `--bubble-out`, and a clock inside the bubble's bottom
edge in `--own-meta` or `--text-tertiary`. Consecutive rows by the same speaker group: the avatar
gutter empties and the gap drops to `1px`. In the log grammar the same data becomes
`12:01 <nick> text` on one line, with `-!-` for system lines and `(3)` for unread.

## Do's and Don'ts

### Do:

- **Do** read every colour, radius and size from `ui/src/tokens.css`; a component with a hex in it
  is a bug, not a shortcut.
- **Do** give the focus ring `outline: 2px solid var(--focus); outline-offset: 2px` — the same ring
  everywhere, opaque, never a tint.
- **Do** keep the 4px grid for layout, and treat the bubble's `4/10/4` as declared optical values.
- **Do** express a *seam* (a day, an unread count, a system line) with a hairline and tracked small
  caps, and a *bubble* with the 4px tail: the two grammars may never borrow each other's shape.
- **Do** let the lexicons diverge per grammar (`-!-`, `--- OGGI ---`, the `>` prompt) while the
  data stays identical: the grammars are idioms, not forks.

### Don't:

- **Don't** build a web dashboard: no card-on-card stacking, no metric tiles, no shadow standing in
  for hierarchy, no filled sidebar with shouting badges.
- **Don't** use the accent as body ink (`#5288c1` on a surface fails AA); use `--accent-ink` for
  words and `--accent-fill` under a white label.
- **Don't** put uppercase tracking on a sentence — 11px seams only.
- **Don't** add a fourth shadow level, or use `--shadow-3` for something that does not cover the
  room.
- **Don't** in the macOS grammar reach for fake blur: vibrancy here is alpha over a real wallpaper
  (`--desktop`), never a `backdrop-filter` pretending to blur what it cannot.
