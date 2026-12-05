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

<!-- impeccable:design-map -->
Name: tazzina
Colors: primary: bubble-out #2b5278; tertiary: warning #e5a24c; neutral: harbour-navy #17212b; primary: port-accent #5288c1; primary: port-accent-ink #6ba0d8; primary: port-accent-fill #4877ad (+8 more in the sidecar)
Fonts: Inter Variable (display, title, body, label); ui-monospace (log)
Spacing: s1 4px, s2 8px, s3 12px, s4 16px, s5 20px, s6 24px, s7 32px, s8 40px
Radius: xs 6px, sm 8px, md 10px, lg 12px, xl 16px, pill 999px, bubble-tail 4px
North Star: "Il bancone"** — the counter.
Rules:
- The Role Rule. A colour is a role, never a value.
- The Two-Measure Rule. Every ink that carries words is measured against every ground it can land
- The Axis Rule. A palette may not decide a grammar.
- The One Dial Rule. Every size is a base multiplied by `--type-scale`, and the row height is
- The Small Caps Are Seams Rule. Uppercase tracking exists for 11px seams only.
- The One Layer Higher Rule. A shadow may only be one level above the thing it sits on.
- The Bubble Is Not a Card Rule. A bubble carries `--bubble-shadow` and never a pane shadow.
- The Signature Edge Rule. A shape that means "somebody is speaking" gets the 4px tail; a shape
Elevation:
- `--shadow-1`: 0 1px 2px rgba(0, 0, 0, 0.28)
- `--shadow-2`: 0 14px 36px rgba(0, 0, 0, 0.42)
- `--shadow-3`: 0 26px 64px rgba(0, 0, 0, 0.5)
- `--bubble-shadow`: 0 1px 2px rgba(0, 0, 0, 0.3)
Don't:
- Don't build a web dashboard: no card-on-card stacking, no metric tiles, no shadow standing in
- Don't use the accent as body ink (`#5288c1` on a surface fails AA); use `--accent-ink` for
- Don't put uppercase tracking on a sentence — 11px seams only.
- Don't add a fourth shadow level, or use `--shadow-3` for something that does not cover the
- Don't in the macOS grammar reach for fake blur: vibrancy here is alpha over a real wallpaper
Do:
- Do read every colour, radius and size from `ui/src/tokens.css`; a component with a hex in it
- Do give the focus ring `outline: 2px solid var(--focus); outline-offset: 2px` — the same ring
- Do keep the 4px grid for layout, and treat the bubble's `4/10/4` as declared optical values.
- Do express a *seam* (a day, an unread count, a system line) with a hairline and tracked small
- (+1 more)
Map: src-tauri/tauri.conf.json
Map: ui/src/tokens.css
Full: .impeccable/design-full.md (read a section when you need its detail)
