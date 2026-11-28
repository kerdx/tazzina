# State and handover

> Read this before touching anything. It is the project's memory: what is true, how it was
> learned, what it cost, and what is left. Written 2026-11-28, at 8 commits and 57 tracked files.

## 1. Snapshot

| | |
|---|---|
| repo | `github.com/kerdx/tazzina` (public, MIT, default branch `main`) |
| local | `/home/kerd/Progetti/irc` |
| toolchain | rustc 1.99.1, node 24.19, npm 11.16, no bun |
| tests | **33 Rust** (`cargo test`), **24 UI** (`npm --prefix ui test`) |
| gh | logged in as `kerdx`, `repo` scope |
| missing here | `libwebkit2gtk-4.1-dev` and friends: `src-tauri` cannot be built on this box |

## 2. The local grappa, and how to get it back

`scripts/local-grappa.sh up` reproduces it exactly:

| | |
|---|---|
| grappa | container `tazzina-grappa`, `http://localhost:4000`, image `ghcr.io/vjt/grappa:latest` |
| upstream | container `tazzina-ircd` (Ergo), on the private network `tazzina-net`, port 6667 |
| data | volume `tazzina-grappa` → `/data` |
| account | `tazzina` / `una-password-di-prova` (throwaway, also in the script) |
| network | `azzurra` → `tazzina-ircd:6667`, nick `tazzina`, `--auth none --no-tls`, `#tazzina` autojoin |

A token, once minted, lands in `$XDG_CONFIG_HOME/tazzina/token` (0600). On this box:
`/tmp/tazzina-test/tazzina/token` — a scratch dir, not part of the repo.

**`PHX_HOST` wants a bare host.** A port makes the endpoint log
`url: [host: ...] configuration value "localhost:4000" ... is invalid`; the script sets
`PHX_HOST=localhost` for that reason. Always `--server http://localhost:4000` on the client side.

Stop with `scripts/local-grappa.sh down`, `purge` to drop the database too. The containers were
still running when this file was written: they are test infrastructure, not a service.

## 3. Wire facts, measured — not read

| fact | how it was learned | enforced in | test |
|---|---|---|---|
| `server_time` is **milliseconds** (`1795864159495`) | real `/boot` payload | `wire::Row` doc, `boot.ts::clockOf` (accepts both) | `boot.test.ts` |
| the WS bearer must be **base64, unpadded** in `Sec-WebSocket-Protocol` | server crash: `Base.decode64!` on a UUID's `-` | `ws::bearer_subprotocol` | `ws::tests` (alphabet, padding, round-trip) |
| messages arrive **only** on the channel topic | `tail` was silent until it joined `…/channel:#tazzina` | `crates/tazzina/src/main.rs` (joins from `/boot`) | — |
| the user-topic join reply carries `{"protocol_version":68}`; the channel-topic one carries `{"read_cursor":45,"window_counts":{…}}` | real joins | README table | — |
| `networks` may be an object **or** an array | generated type says `Network | VisitorNetwork[]` | `wire::one_or_many` | `wire::tests::a_bare_network_object_is_accepted` |
| an unknown `kind` must not lose the row | contract + observed kinds | `wire::MessageKind::Other`, `event::Event` | `wire::tests`, `event::tests` |
| sending is `POST /networks/:id/channels/:channel/messages` with `{"body": …}`, `#` → `%23` in the path | 201 + row back | not wired in the UI yet | — |

Event kinds seen on a live socket that the UI does *not* classify yet, in case they matter later:
`bundle_hash`, `server_settings_changed`, `query_windows_list`, `umode_changed`,
`supported_umodes_changed`, `isupport_changed`, `notify_list`, `members_seeded`, `read_cursor_set`,
`window_counts`, `joined`, `channel_modes_changed`, `message`.

## 4. Decisions, and the reasoning that survives

1. **`tazzina-core` knows nothing about a GUI.** The Tauri shell, the CLI and the dev shell all
   drive the same crate; protocol tests run without a window server.
2. **The network happens in Rust, never in the WebView.** grappa sends no CORS headers (verified:
   `GET /api/config` with `Origin: tauri://localhost` returns no `Access-Control-Allow-Origin`),
   and the token should not live in JavaScript.
3. **Tauri 2, not 3.** 3.0 is alpha; 2.12 is the stable line. The shell is written but **never
   compiled here** — treat it as unverified until `cargo tauri dev` runs once.
4. **React 19 with hand-written CSS and tokens.** No Tailwind: the design system is small enough
   to own, and the tokens are the contract between themes. If the UI grows past a few thousand
   lines, revisit.
5. **`tazzina-serve` exists only because of (2)** and because this box has no WebKit. When the
   Tauri app builds, the dev shell is still useful for looking at the UI without a GPU.
6. **Pure logic lives in testable modules**: `boot.ts` (`/boot` → conversations), `layout.ts`
   (column clamps), `members.ts` (rank order). No `sort` or clamp arithmetic inline in components.
7. **Nothing is invented.** No fake unread counters, no delivery ticks, no "typing…". IRC has none
   of that, and the two places where the UI could have lied (badges, receipts) say nothing instead.

## 5. Bugs already paid for — do not re-introduce them

1. **Smooth scroll plus a programmatic jump** lands mid-animation; and `justify-content: flex-end`
   in a scroll container makes the oldest rows unreachable. Fix: `margin-top: auto` on the thread,
   smooth only when a human asked for it (the "jump to latest" button).
2. **A percentage width inside a shrink-to-fit bubble** resolves to nothing: the image preview
   collapsed to a square. Fix: a definite width for media.
3. **The raw token in the subprotocol** crashes Phoenix's upgrade with `ArgumentError` → HTTP 500,
   which looks like a server bug and is not. Fix: `ws::bearer_subprotocol`.
4. **Own-bubble ink needs its own tokens**: a `#cfe4ff` link on the light theme's green bubble is
   invisible. Fix: `--own-link`, `--own-meta`, `--own-quote-*` per theme.
5. **Patch scripts that print `ok` without asserting.** Two edits silently did not apply because
   `cargo fmt` had reformatted the anchor text. Every future patch script must verify the
   replacement and refuse to write otherwise.
6. **`#` in a channel path must be `%23`** when calling the REST send door from a shell.

## 6. What the tests protect

| file | protects |
|---|---|
| `phoenix.rs` | v2 array frames, v1 objects, the ignored sixth element, reply status/response |
| `event.rs` | unknown kinds are data, unknown fields tolerated, ASCII-only topic fold |
| `proto.rs` | `protocol_version >= N` comparison, `min_protocol_version` as the only refusal |
| `rest.rs` | documented error tokens (`invalid_credentials`, `client_token_scope`, 426, 429), URL joins |
| `ws.rs` | upgrade URL shape, `client_proto`, the base64 bearer, the refused-upgrade status |
| `wire.rs` | `/boot` decode, bare-network object, `MessageKind` round-trip, `Subject` |
| `boot.test.ts` | `/boot` → windows + threads, system lines, "don't invent counters", junk payloads |
| `layout.test.ts` | column clamps, "the chat never goes below 420px", keyboard steps |
| `members.test.ts` | rank order, unknown prefix, no mutation, grouping with counts |

## 7. Roadmap, with acceptance criteria

1. **Socket in the UI.** Relay the WebSocket (dev shell: an axum ws proxy; Tauri: a task emitting
   `tauri::ipc::Channel` events), map `message` frames onto windows, wire the composer to the send
   door. *Done when*: a message sent from the UI appears in another window's socket, and a real
   peer's message renders without a reload; reconnect has backoff and backfills from `?after=`.
2. **`/me`.** Badges, `unread_counts`, read cursors; advance the cursor on focus-leave.
   *Done when*: the badge equals `/me`'s `badge_count`, and a blur produces `read_cursor_set`.
3. **Media.** `POST /api/uploads`, `infer` on the bytes, thumbnails with `image`, `<media://>`
   cache with Range. *Done when*: pasting an image uploads it, posts the link, and the preview
   renders from local cache with no reload.
4. **Tauri shell for real.** Install the WebKit dev packages, `cargo tauri dev`, then window state,
   tray, close-to-tray, notifications with deep-link to the message. *Done when*: it runs on the
   three platforms or at least on this one, and the shell still never touches the network.
5. **End-to-end encryption.** vodozemac, pairing, SAS, and the JSON conformance corpus from
   `cicchetto/src/lib/e2e/vectors/`. *Done when*: the corpus is green and a DM with a second
   account decrypts.

## 8. Unknowns worth resolving first

- Does `/boot.heads` list every window, or only those with history? (Observed: only `#tazzina`,
  which was also the only channel.)
- What exactly do `window_counts.severity` values mean, and how do DMs count versus channels?
- Pagination: `?before=` / `?after=` shapes, and `/messages/count` thresholds — contract §5i/§5e.
- The upload door: multipart field names, retention settings, and whether `/uploads/:slug` can be
  rendered inline (it always answers `application/octet-stream` + `attachment`).
- Presence muting (`{"presence": false}` join param) needs `protocol_version >= 7`; not used yet.
- Whether a per-client token (`POST /me/client-tokens`) logs in through the same door as a password
  on a real deployment: on paper yes (the token goes in the `password` field).

## 9. Commands

```sh
cargo test                                   # 33 wire tests
cargo clippy --all-targets                   # no warnings, keep it that way
npm --prefix ui test                         # 24 UI tests
npm --prefix ui run build                    # tsc --noEmit + vite
cargo run -p tazzina-serve                   # http://127.0.0.1:4173
scripts/local-grappa.sh up | down | purge
cargo run -p tazzina -- --server http://localhost:4000 tail --user tazzina
```

Screenshots are rendered from the real build, never mocked:

```sh
~/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome --headless=new --no-sandbox \
  --hide-scrollbars --force-device-scale-factor=2 --window-size=1440,900 \
  --virtual-time-budget=4000 --screenshot=/tmp/chat.png \
  'http://127.0.0.1:4173/?sidebar=400&rail=340#demo'
```

The URL accepts `?sidebar=`, `?rail=` (pinned widths, used by the screenshots), `?theme=light` and
the `#demo` hash.

## 10. Conventions

- **Code and comments in English; commit messages in Italian** (imperative); **UI copy in Italian**.
- Wire identifiers keep the server's spelling forever (`server_time`, `dm_with`): a field is never
  repurposed and an unknown one is ignored.
- Never gate on the release `version` string: only `protocol_version >= N`.
- A cold boot is two requests. No fan-out per channel, ever.
- README-facing claims must be reproducible with a command in this file, or they are removed.
