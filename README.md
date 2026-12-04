# tazzina

The desktop client for [grappa](https://grappa.chat) — IRC, always connected.

| | |
|---|---|
| ![the door](docs/screenshots/door.png) | ![the door, macOS light](docs/screenshots/door-macos-light.png) |
| ![the chat, dark](docs/screenshots/chat-dark.png) | ![the chat, light](docs/screenshots/chat-light.png) |
| ![the chat, irssi dark](docs/screenshots/chat-irssi-dark.png) | ![the chat, irssi light](docs/screenshots/chat-irssi-light.png) |
| ![the chat, macOS dark](docs/screenshots/chat-macos-dark.png) | ![the chat, macOS light](docs/screenshots/chat-macos-light.png) |

`grappa` is the distillate (the bouncer), `cicchetto` the glass at the counter (the PWA),
`shottino` the shot at the terminal, `bicchierino` the IRC facade, `Resentin` the Android client.
**`tazzina` is the cup you keep on the table**: a desktop
client that shows a bouncer's windows as conversations.

## Status

| piece | state |
|---|---|
| `crates/tazzina-core` | Phoenix Channels v2 codec, permissive event decoding, REST client, WebSocket upgrade, typed wire models — **verified end-to-end against a local grappa** |
| `crates/tazzina` | the inspection binary — the wire on the wire: `config`, `login`, `me`, `boot`, `tail`, `history`, `count`, `send`, and every IRC verb the channel accepts. The verbs are the `Command` enum in `crates/tazzina-core/src/command.rs`, each variant carrying the server clause it was read from, so the count cannot go stale here |
| `crates/tazzina-serve` | development shell: serves the built UI and is the browser's network stack (grappa sends no CORS headers) — one `/dev/*` door per UI call, the list being the router in `crates/tazzina-serve/src/main.rs` rather than a copy here, among them `/dev/socket`, a relay that joins the user topic and every window the session draws, and takes an `open` control line for a window it did not know at connect time |
| `ui/` | React 19 + Vite, its own design system — **six themes** (three skins, each in light and dark) plus a **theme editor** whose palettes, fonts and backgrounds grappa keeps for the account, **two languages** (Italian and English, every string in `ui/src/locales/`), no CSS framework, one reducer fed by one socket for both transports, paging back through the scrollback. The feature list is not kept here: [`docs/PARITY.md`](docs/PARITY.md) §1 is the matrix, row by row against grappa |
| `src-tauri/` | Tauri 2 shell, **built and driven daily** (on Linux it turns off WebKit's DMABUF renderer, which paints a black window on several drivers — see `docs/STATE.md` §5.24): a Rust command per UI call, the list being `invoke_handler` in `src-tauri/src/lib.rs` where it cannot drift, and a socket task that streams frames into a `tauri::ipc::Channel` — one crossing per wakeup, frames already sitting in the socket's buffer travelling as one array |

## Where the wire shapes come from

Not from guessing. grappa generates `cicchetto/src/lib/wireTypes.ts` from its own Elixir wire
modules, and `crates/tazzina-core/src/wire.rs` takes its field names and enums from that file:
`Boot`, `Network`, `Channel`, `Row`, `MessageKind`, `MessageEvent`, `ReadCursorSet`, `Subject`.

Three consequences are baked into the decoder, each with a test:

- `networks` is declared `Network | VisitorNetwork[]`, so **both shapes** are accepted;
- an unknown message `kind` becomes `MessageKind::Other` instead of failing the row;
- `meta` is passed through untouched; `body` and `dm_with` are optional.

## Design

The visual grammar is Telegram Desktop's, declared as tokens instead of improvised per component.

- **Six palettes, two axes** — `data-scheme` decides light or dark, `data-skin` decides the
  grammar. *Notte* and *Giorno* are the flat pair: Telegram Desktop's own surfaces (`#17212b`
  sidebar, `#0e1621` canvas, `#182533` incoming, `#2b5278` outgoing, `#5288c1` accent) and its
  light counterpart (white sidebar, `#eeffde` outgoing, `#3390ec` accent).
- **irssi scuro / irssi chiaro** are the log pair, and they are a different *shape*, not a different
  palette: no bubbles, no avatars, no shadows, no radii, monospace throughout. Each row is one line
  of log, `12:01 <Sonic> text`, because the author is in the DOM for every message and the clock is
  moved in front of it with `order: -1`; system lines come back as `-!-`, a day break as
  `--- OGGI ---`, an unread count as `(3)`, the composer as an input line with a `>` prompt. The
  nicks keep the identity colour inline, darkened by a filter on white so the same pastel is legible
  in both.
- **macOS scuro / macOS chiaro** are the vibrant pair: Apple's system colours (`#0a84ff`, `#30d158`,
  `#ff453a`), an accent-filled sidebar selection, pill bubbles and a translucent panel floating on a
  wallpaper — vibrancy as alpha, not as a blur nobody can see.
- **The picker shows the truth** — its swatches carry the theme's own `data-theme`, `data-scheme`
  and `data-skin` on a 64×40 box, so every preview is painted by the palette it advertises and
  cannot drift from it. A theme is three attributes on `<html>` (`ui/src/theme.ts`).
- **Custom themes are a feature, not a fork** — the editor writes palettes, fonts and a
  background through grappa's own themes door, so a theme is data the account carries between
  clients rather than a CSS file on one machine (`ThemeEditor.tsx`).
- **Typography** — Inter Variable, self-hosted in the bundle (no runtime network), an
  11/12/13/14/15/20/24/28 scale plus one display step at 40, which only the door's tagline
  uses: a screen whose promise and whose label are the same size has no hierarchy.
- **Spacing** — a 4px grid (`--space-1…8`), the two columns as tokens (`--sidebar` 400,
  `--rail` 340), the thread row at three heights (`data-density`: 30, 34, 40) and the avatar
  at 42.
- **Icons** — one SVG set drawn on a 24px grid with a 1.6 stroke, `currentColor`. No emoji
  standing in for glyphs.
- **Avatars** — eight curated gradient pairs (not a hash into 360° of hue), squircle for windows,
  circle for people, presence dot.
- **Messages** — consecutive rows by the same author are grouped, names are coloured like their
  avatar, an unread divider marks «N unread», attachments run edge to edge with the time on the
  picture, actions appear on hover.
- **Members in rank order** — `~ & @ % +` then everybody else, under three headings with counts;
  an unknown prefix is neither hidden nor promoted, and your own row carries a `TU` chip. The rule
  lives in `ui/src/members.ts`, tested beside it.
- **A list that can be read two ways** — settings (⌘,) pick the order (*latest message first*, or
  *alphabetical*) and the shape (*per-network tabs*, or *one column with a heading per network*).
  Both live in `ui/src/settings.ts`; the stored choice is read before the first paint and written
  on every change.
- **Resizable columns** — handles on the seams: drag, double-click to reset, arrow keys (Shift for
  a coarse step) and `Home`. `role="separator"` with `aria-valuenow`, widths persisted, and a
  clamp in `ui/src/layout.ts` that never lets the conversation fall below 420px.
- **States, not decoration** — hover, `is-active`, `is-on`, `:focus-visible` rings on the accent,
  `aria-selected`/`aria-pressed`, `listbox`/`log`/`tab` roles, `prefers-reduced-motion`.

## Try it, without WebKit

```sh
npm --prefix ui install
npm --prefix ui test            # the suite: reducer, boot mapping, commands, components
npm --prefix ui run build
cargo run -p tazzina-serve      # http://127.0.0.1:4173
```

- `http://127.0.0.1:4173/` — the door: type **your server's address** (a LAN
  `http://IP:PORT` is fine), check it, then log in with a per-client token or nick and password;
- `⌘,` (or the sliders button) — settings, seven sections deep: themes and language, the order
  and the shape of the list, notifications, the watch list, ignores, the server book, and the
  rows that hang off a connection;
- `http://127.0.0.1:4173/?theme=light` — pin a theme: `dark`, `light`, `irssi-dark`,
  `irssi-light`, `macos-dark`, `macos-light`.

The door listens on loopback and has no authentication of its own: it is for looking, not for
exposing.

## A grappa of your own

```sh
scripts/local-grappa.sh up      # grappa on http://localhost:4000, Ergo as upstream
scripts/local-grappa.sh down    # stop and remove (the data volume survives)
scripts/local-grappa.sh purge   # ...and drop the database too
```

It creates a private docker network with an ircd (Ergo) on the far side, an account `tazzina` /
`una-password-di-prova`, the network `azzurra` and `#tazzina` in autojoin. Nothing leaves the
machine and no third-party server is involved. Then:

```sh
cargo run -p tazzina -- --server http://localhost:4000 config
cargo run -p tazzina -- --server http://localhost:4000 login tazzina --password 'una-password-di-prova'
cargo run -p tazzina -- --server http://localhost:4000 boot
cargo run -p tazzina -- --server http://localhost:4000 tail --user tazzina
```

## The Tauri shell

`src-tauri` is deliberately outside the main workspace: `tauri-build` wants the system WebView at
build time, and the wire crates must build without one. On Debian/Ubuntu:

```sh
sudo apt install libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev \
                 build-essential curl wget file libssl-dev
cargo install tauri-cli --version '^2'
cd src-tauri && cargo tauri dev
```

Inside the bundle the commands are in-process `#[tauri::command]`s: the UI never opens a socket and
grappa's lack of CORS headers never matters. The socket is a task in Rust that joins the user topic
and every channel topic — and leaves the topic of a window the reader leaves — and streams
frames to the webview through a `tauri::ipc::Channel` — one
crossing per wakeup, the frames already sitting in the socket's buffer travelling as one array, so
a replay wakes the webview once instead of once per row.

In development `tazzina-serve` exposes the same calls over HTTP and relays the socket over
`/dev/socket` with the same line shape — so `ui/src/api.ts` and `ui/src/socket.ts` choose
a transport and the reducer never learns which one it is.

The window icon is generated, not hand-drawn per size:

```sh
cargo tauri icon /tmp/icon-1024.png   # writes src-tauri/icons/ (desktop, Android, iOS)
```

`beforeDevCommand` and `beforeBuildCommand` run with the **repository root** as their working
directory, not `src-tauri/`: `npm --prefix ui run dev`, not `../ui`.

Every build without the `custom-protocol` feature — so every plain `cargo build`/`cargo run` in
`src-tauri`, release included — loads the webview from `devUrl`, and the assets embedded from
`ui/dist` are not served. A `cargo run` alone therefore opens a window that can only show WebKit's
*connection refused*; the binary says which process is missing (`docs/STATE.md` §5.78).

## The contract

The contract is grappa's `docs/CLIENT_PROTOCOL.md`. Three rules shape this code:

1. **two doors, one network, two keys** — every REST path carries the network **slug**, every
   socket verb carries its **integer id**, and `/boot` hands out both. A client that guesses here
   gets `network_not_found` on one door and silence on the other.
2. **the wire is additive-only** — an unknown `kind` or a new field is data, never an error;
3. **REST for resources, Channels for events**, and a cold boot is **two** requests (`GET /boot` +
   `GET /me`), flat in the size of the account. A boot that fans out per channel is how a client
   meets a reverse proxy's `503`.

The IRC verbs themselves — what a human types as `/op`, `/kick`, `/ban` — are **not** documented
in the protocol text: they are the `do_handle_in/3` clauses of grappa's
`lib/grappa_web/channels/grappa_channel.ex`, read off the source, where the count lives so it
cannot go stale here. Each is a push on the **user**
topic, answered with `{:reply, :ok}` or `{:reply, {:error, %{error: "<token>"}}}`, and the effect
arrives later as a row on the channel topic — a `:mode` row is a `message` event whose row says
`mode`, with `meta.modes` and the resulting `meta.member_modes`. Half-op has no verb upstream:
`Command::Halfop` builds `MODE +h`, which is the same request spelled with a verb that exists.

Details pinned by tests: v2 frames as arrays `[join_ref, ref, topic, event, payload]` (the decoder
also accepts the v1 objects), the bearer in `Sec-WebSocket-Protocol`, `client_proto` on the query
string, `X-Grappa-Client-Id` (UUID v4) on every REST call, user-rooted topics with an **ASCII-only**
fold, and window state on the **user** topic.

## What is verified

Against the live instance `irc.sindro.me`:

- `GET /api/config` answers what the server is — `1.7.0`, `protocol_version 68`, floor `1`;
- a WebSocket upgrade with no bearer → **403**; with a bad bearer → **403**, as documented.

Those three numbers are the server's, not this file's: they and the command that reads them live in
`docs/STATE.md` §3.

Against a local grappa (see above), the whole loop:

| step | result |
|---|---|
| `POST /auth/login` | token, `subject` decoded into `Subject::User { name: "tazzina" }` |
| `GET /boot` | parsed by `wire.rs`: one network, `#tazzina` autojoin, a real `join` row |
| `GET /me` | `home_data`, `badge_count`, `unread_counts`, `read_cursors` |
| `POST …/channels/#tazzina/messages` | **201** with the `privmsg` row back, and the same row arrives on the channel topic as a `message` event |
| `op` / `halfop` / `voice` / `deop` / `devoice` / `dehalfop` | accepted, then `MODE +h tazzina → tazzina [%@]`, `MODE +v → [+%@]`, `MODE -h → [@]` — the row carries the resulting prefixes |
| `ban` / `unban` | `MODE +b *!*@evil.example` and `MODE -b` come back on the channel topic |
| `kick #tazzina tazzina "…"` | accepted; the row reads `[kick] prova di kick dal CLI`, and `raw "JOIN #tazzina"` gets the window back |
| `op #tazzina 'bad nick!'` | refused **before** the wire: `invalid_nick` |
| socket | user-topic join answers `{"protocol_version":68}`; the channel-topic join answers `{"read_cursor":45,"window_counts":{…}}` |
| events | `joined`, `channel_modes_changed`, `message`, `read_cursor_set`, `window_counts` classified; the rest forwarded as «new» |

Two things measured on the wire rather than deduced: **`server_time` is in milliseconds**, and
messages arrive **only** on their channel's topic — a client that joins just the user topic sees
window state and not one line of traffic.

## What is missing

The matrix of done and missing, feature by feature, is [`docs/PARITY.md`](docs/PARITY.md) — §1
the REST areas, §2 the socket, §3 the order the gaps are worth closing in. What follows are the
limits that are architecture rather than a missing row.

- **No `/me`.** grappa's `POST …/messages` takes a body and nothing else, so an action would be
  posted as the literal text `/me …`. The client says so instead of pretending. (An *incoming*
  `action` row is drawn as one — the limit is the door, not the display.)
- **No `/raw` from the composer.** A line this client does not model is not invented on the
  spot: the composer answers with the CLI invocation that would send it, which is also the
  honest answer for a verb this build has not learned yet.
- **An invite row is answered by typing** — `/join` to take it, `/decline` to refuse it
  server-side; the banner carries no button.
- **No keyring**: the bearer is a `0600` file next to the preferences (`~/.config/tazzina/token`),
  not an entry in the system keychain.
- **No local media cache**: uploads work — paperclip, paste, and the encrypted door — and the
  body's `/uploads/<slug>` link draws the card, but the card opens the file in a new tab:
  grappa strips metadata and serves the original, so there is no thumbnail to cache and no
  `media://` preview to write.
- **E2E is a thread waiting for a peer.** The identity, session, trust and framing layers are
  built and tested on `vodozemac` (`crates/tazzina-core/src/e2e.rs`, pinned); the socket path is
  in as well — `e2e_message` reaches `e2e_engine`, which verifies the certificate, opens the body
  and answers a line, acking what it read and nacking what it could not — and the shell lands
  that line in the thread and marks the window `e2e`. What is missing is the part that needs a
  second person: registering this device and publishing its keys, the consent requests, SAS and
  the ECIES pairing, and the `t:file`/`t:chal` inner types. PARITY §1's `e2e` row is the map.

## Repository layout

```
crates/tazzina-core/   the wire and what both shells share: codec (phoenix.rs, wire.rs), REST,
                       WebSocket, commands, the E2E engine (on vodozemac)
crates/tazzina/        the inspection binary
crates/tazzina-serve/  dev shell: static UI, the /dev/* doors and the ws relay, loopback only
ui/                    React app: tokens.css (the six palettes), styles.css, theme.css (three skins), theme.ts, components/
src-tauri/             Tauri 2 shell (own workspace): the commands, the socket task, icons/
docs/screenshots/      rendered from the real build, not mockups (scripts/door-shot.py, --scale 2)
scripts/               local-grappa.sh, door-shot.py
```

## Where to read more

- [`docs/PARITY.md`](docs/PARITY.md) — grappa, feature by feature, against this client: what is
  done, what is missing, and the order the gaps are worth closing in
- [`docs/STATE.md`](docs/STATE.md) — the project's memory: measured wire facts, decisions, bugs
  already paid for, roadmap with acceptance criteria, and the commands that reproduce every claim.
- grappa's `docs/CLIENT_PROTOCOL.md` — the contract (authoritative).
- grappa's `cicchetto/src/lib/wireTypes.ts` — generated from the server, the source of the row
  shapes used here.

## Licence

MIT — see [LICENSE](LICENSE).
