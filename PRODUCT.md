# Product

<!-- impeccable:product-schema 1 -->

## Platform

adaptive

Desktop, not mobile: a Tauri 2 shell with a webview on Linux, macOS and Windows, and a browser
shell (`tazzina-serve`) for development. *Adaptive* here is per **operating system**, and the
skill's iOS/Android references do not apply to this tree. How far the adaptation goes is recorded
as an open decision under *Capabilities and Constraints*; the three grammars that exist today
(Telegram bubbles, irssi log, macOS vibrance) are a reader's choice, not a system default.

## Users

Anyone who has a grappa account and wants IRC on a desktop while staying connected: the bouncer
keeps the sessions, tazzina is the cup on the table. Two kinds of reader arrive with habits the
product must meet — the one from irssi, who wants a log with `12:01 <nick> testo` and `-!-`, and
the one from a chat app, who wants bubbles and a rail. Two languages, Italian and English, and
every visible string lives in the catalogue so neither reader is a second-class one.

## Product Purpose

A bouncer's windows, drawn as conversations. Success is a reader who never feels they are reading
a log: a channel, a person, a network's own news are places with rows in them, and the rows say
who spoke, when, and what happened — while the archive behind them stays grappa's.

## Positioning

**The bouncer's window list as conversations, with a cold boot of two requests flat in the size of
the account.** One socket carries every window; the room — rows, ceiling, paging, the fold of every
frame — lives in Rust and only the pixels live in the webview. A neighbouring client can copy the
screenshot and not the arithmetic: the client that fans out a read per channel is the one that
meets a reverse proxy's `503` on a hundred-channel account, and the one that folds the wire in
JavaScript is the one that keeps two answers for the same row.

## Operating Context

- **grappa** is the server: Channels v2 for events, REST for resources, and its
  `docs/CLIENT_PROTOCOL.md` is the contract — it lives in grappa's repository, not in this tree.
- Four shells share one mind: `crates/tazzina-core` (codec, wire models, the fold, the room),
  `crates/tazzina` (the inspection CLI that prints the wire), `crates/tazzina-serve` (the browser
  shell, also the developer's way in), `src-tauri` (the shipped desktop app).
- `docs/STATE.md` and `docs/PARITY.md` are the project's memory: measured wire facts, decisions,
  bugs already paid for, and the parity matrix against grappa. A claim in either is reproducible
  with a command in `docs/STATE.md` §9.
- A local grappa (`scripts/local-grappa.sh up`) is the measurement instrument; the live tests are
  `#[ignore]`d and need it.

## Capabilities and Constraints

Confirmed, from the contract and the code:

- **Two doors, one network, two keys** — REST paths carry the network slug, socket verbs its
  integer id, and `/boot` hands out both.
- **The wire is additive-only** — an unknown `kind` or a new field is data, never an error.
- **REST for resources, Channels for events**, and a cold boot is two requests (`GET /boot`,
  `GET /me`). No fan-out per channel, ever.
- **E2E on `vodozemac`, pinned to one version** across clients; the identity, session and framing
  layers are built, the path that needs a second person (device registration, consent, SAS) is not.
- **Limits are named, not hidden**: no `/me` door upstream, no `/raw` from the composer, no
  keyring (the bearer is a `0600` file), no local media cache.
- **Design is tokens**: `ui/src/tokens.css` is the only place colours and type live, no CSS
  framework, no raw colour in a component. Eighteen palettes ship (`grep -c '^\[data-theme='
  ui/src/tokens.css`), each a grammar on the `data-skin` axis and a scheme on `data-scheme`; the
  account's own palettes, fonts and backgrounds are kept by grappa.
- **Every visible string is in the catalogue** (`ui/src/locales/`), Italian and English.

Open decisions, recorded rather than invented:

- **How far adaptivity goes.** Whether the OS should pick the default grammar (macOS opens in the
  macOS grammar, Linux in the bubbles one), or adapt native affordances and window chrome, or stay
  a reader's choice. Today it is a choice; nothing decides it per OS.
- **Public distribution.** This is a client for anyone with a grappa account, so installers, an
  update path and a migration story for local data (preferences, drafts, the token file) are in
  scope; no mechanism is chosen.

## Brand Commitments

- The name is **tazzina**, the cup you keep on the table, inside a family where grappa is the
  distillate, cicchetto the glass at the counter, shottino the shot at the terminal, bicchierino the
  IRC facade, Resentin the Android client. The family's naming is a commitment, not decoration.
- **The declared visual grammar is Telegram Desktop's**, written as tokens instead of improvised
  per component; irssi and macOS are the other two grammars, and the grammar is an axis of its own
  (`data-skin`), so a palette cannot quietly decide where a bubble ends.
- **The README's voice**: what is missing is listed next to what is built. A limit is a sentence,
  not a silence.

## Evidence on Hand

- `docs/PARITY.md` — the matrix, row by row: what grappa offers, what this client does today, the
  gap, the effort.
- `docs/STATE.md` — measured wire facts and the bugs already paid for, each with how it was learned.
- `docs/screenshots/` — six captures of the shipping grammars, taken through `scripts/door-shot.py`
  (WebKitGTK, the same engine the app ships).
- The test suites are the proof: `cargo test` in both workspaces, `npm --prefix ui test`, and the
  `#[ignore]`d live tests against a local grappa. Counts are a command's output, never prose here.
- Absent, and not to be fabricated: testimonials, users, benchmarks, or an uptime or sizing claim
  for grappa itself.

## Product Principles

1. **Conversations, not a log.** A window is a place with people in it and a row is a sentence. The
   day, the unread seam, the system line say what happened in the reader's words.
2. **Two requests, flat in the size of the account.** Any feature that fans out per channel is a
   different product wearing this one's name.
3. **The wire is grappa's, read off its own types.** Field names and enums come from what the
   server generates; an unknown kind is data to draw or to ignore, never an error to crash on.
4. **Say the limit out loud.** A verb this build cannot do answers with the reason and the command
   that would do it, instead of a button that fails.
5. **The look is the reader's; the decisions are the tokens'.** Grammars and palettes are choices,
   and every one of them is a block in `tokens.css`, not a colour typed into a component.
