 test " etc. # State and handover

> Read this before touching anything. It is the project's memory: what is true, how it was
> learned, what it cost, and what is left. Written 2026-11-28, at 12 commits and 66 tracked
> files; updated 2026-11-30, at `9b653b5` (97 commits, 206 tracked files).

## 1. Snapshot

| | |
|---|---|
| repo | `github.com/kerdx/tazzina` (public, MIT, default branch `main`) |
| local | `/home/kerd/Progetti/irc` |
| toolchain | rustc 1.99.1 (rustup, `~/.cargo/bin` on PATH), node 24.19, npm 11.16, no bun |
| tests | the counts are outputs, not prose: §9's two `git grep -c` lines and `cargo test` / `npm --prefix ui test` are where the numbers live, and a live file is run one at a time (§9) because the ones with `#[ignore]` need a grappa |
| gh | logged in as `kerdx`, `repo` scope |
| desktop | `src-tauri` **compiles and launches** (`cargo tauri dev`), WebKit 2.52, tauri-cli 2.12; the app has not been driven end-to-end yet |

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

**A public name that points at a LAN address trips the router.** `grappa.kerd.dedyn.io` is a public
deSEC record with `A 192.168.178.107`; at home it is answered by the Pi-hole as a local record
(`TTL 0`, `aa`), while the Fritz!Box (192.168.178.1) answers `NOERROR` with an empty answer section
— rebind protection, a public name resolving to a private IP. `systemd-resolved` prefers the
router's IPv6 resolver, so the name resolves for a while (from cache) and then stops with
`EAI_NODATA` («No address associated with hostname»), which is what the door used to read as «il DNS
non conosce quel nome». The server was never the problem: `curl --resolve
grappa.kerd.dedyn.io:443:192.168.178.107 https://grappa.kerd.dedyn.io/api/config` answers
`protocol_version: 68`. Fix applied on this box (Wi-Fi connection `A11`), so only the Pi-hole is
asked:

```sh
nmcli connection modify A11 ipv6.ignore-auto-dns yes && nmcli connection up A11
nmcli connection modify A11 ipv6.ignore-auto-dns no  && nmcli connection up A11   # undo
```

## 3. Wire facts, measured — not read

| fact | how it was learned | enforced in | test |
|---|---|---|---|
| `server_time` is **milliseconds** (`1795864159495`) | real `/boot` payload | `wire::Row` doc, `boot.ts::clockOf` (accepts both) | `boot.test.ts` |
| the WS bearer must be **base64, unpadded** in `Sec-WebSocket-Protocol` | server crash: `Base.decode64!` on a UUID's `-` | `ws::bearer_subprotocol` | `ws::tests` (alphabet, padding, round-trip) |
| messages arrive **only** on the channel topic | `tail` was silent until it joined `…/channel:#tazzina` | `crates/tazzina/src/main.rs` (joins from `/boot`) | — |
| the user-topic join reply carries `{"protocol_version":68}`; the channel-topic one carries `{"read_cursor":45,"window_counts":{…}}` | real joins | README table | — |
| `networks` may be an object **or** an array | generated type says `Network | VisitorNetwork[]` | `wire::one_or_many` | `wire::tests::a_bare_network_object_is_accepted` |
| an unknown `kind` must not lose the row | contract + observed kinds | `wire::MessageKind::Other`, `event::Event` | `wire::tests`, `event::tests` |
| sending is `POST /networks/:id/channels/:channel/messages` with `{"body": …}`, `#` → `%23` in the path | 201 + row back | `rest::send_message`, `tazzina send` | `rest::tests`, verified live (id 42) |
| the IRC verbs are **not** in `CLIENT_PROTOCOL.md`: they are the 33 `do_handle_in/3` clauses of grappa's `grappa_channel.ex`, pushed on the **user** topic | read from the source before writing a line | `command::Command` | `command::tests` |
| a verb's reply is `{:reply, :ok}` and the **effect** is a later row: a `:mode` row is a `message` event with `row.kind == "mode"`, `meta.modes`, `meta.args`, and `meta.member_modes` = the member's resulting prefixes (`["+","%"]` = voice + half-op) | `/halfop tazzina` on the local grappa | `summary()` in the CLI, next: the member list | `a_mode_row_says_what_changed…` |
| the **integer** `network_id` is what a WS verb carries; every REST path carries the **slug** | `/boot` has both, the verbs refused the slug | `pick_network` + `Boot` | `a_network_that_is_not_there_is_named_not_guessed` |
| `GET /me` **is** the subject: `{"kind":"user","id":…,"name":"tazzina",…}` — there is no `/subject/nick` | the CLI failed every verb with "cannot find the account nick" | `subject_nick` | `the_account_nick_is_the_subject_name…` |
| half-op has no verb upstream (`op`/`deop`/`voice`/`devoice` do); `+h`/`-h` go through `mode` | the verb list has 33 entries, none of them `halfop` | `Grant::Halfop → Command::Mode` | `halfop_is_a_mode_because…` |
| `whowas` is `{network_id, nick}` on the user topic; the answer is `whowas_bundle` = `{target, user?, host?, realname?, server?, logoff_time?, not_found}`, and a nick the server forgot comes back as `not_found: true` with **every other field `null`** | `wire.ex`'s bundle doc, then the local grappa: `tazzina` answered, `nessuno-cosi` did not | `command::Command::Whowas`, `live.ts::applyLive`, `systemLine.ts` | `command::tests`, `live.test.ts`, `systemLine.test.ts` |
| `POST /networks/:slug/channels` for a channel the session **already holds** is answered `202 {"ok":true}` and does nothing; `DELETE …/channels/:chan` is answered the same way for a channel it holds, for one it does not hold and for one it never heard of, and `/boot` has already dropped the row when the answer is read | the local grappa, with `/boot` read before and after every call; the JOIN asked right after a PART is back within 200 ms | `rejoin.ts` | `rejoin.test.ts` |
| a channel's topic subscription **ends with the PART**: the relay joined it at connect time, so after a part+join the window hears nothing until the topic is joined again — and what it then hears is what happens from that moment, not the pair that just went by | the browser: the rejoin went through on the server (the channel's own rows 330/331), the thread showed neither, and the next line posted to the channel arrived while the pair never did | `App.tsx` (`open` + newest page after a rejoin) | — |
| `query_windows_list` is `{windows: {"<network_id>": [{network_id, target_nick, opened_at}]}}` — the map is keyed by the network's **numeric id as a string**, and the nick is `target_nick`. Pushed at every user-topic join and after every open or close, so it is the whole list, not a delta | the local grappa, through a scratch socket: empty `{}` at join, then one entry per `open_query_window` | `live.ts::applyLive` | `live.test.ts` |
| `open_query_window` / `close_query_window` are `{network_id, target_nick}` on the **user** topic, answered `{:reply, :ok}` — so they are verbs a webview may send, whatever an earlier note here said | the same scratch socket: both answered `ok` and each broadcast a fresh `query_windows_list` | `command::Command::OpenQuery`, `App.tsx::onQuery` | `command::tests` |
| the watch list is per network: `GET /networks/:slug/notify` → `{"entries":[{network_id,nick,added_at}],"presence":{"ax":"offline"}}`, `POST …/notify {"nicks":[…]}` → 201 entries, `DELETE …/notify/:nick` and `DELETE …/notify` → `{"ok":true}`. On the user topic: `notify_list` `{networks:{"<id>":[…]}}` (full list, keyed by numeric id as a string), `presence_snapshot` `{network_id, nicks:{nick: online|offline|unknown}}`, `presence_changed` `{network_id, nick, presence, initial, source}` | the local grappa: REST shapes above; the events read off the reference client's decoders and seen live (adding «ax» pushed `notify_list`, ax joining the ircd pushed `presence_changed` online) | `rest::notify_*`, `live.ts` → `watch.ts` (`foldWatch`), settings ▸ Watchlist | `watch.test.ts` |
| `banlist` is `{network_id, channel, mode?}`; `mode` is a **type-A letter** and optional — absent means `b` — and the answer is `banlist_bundle` = `{channel, mode, entries:[{mask, setter?, set_ts?}]}`. A letter the network never published is refused with the token `unsupported_list_mode` | `wire.ex`/`router.ex` (`#376`/`#1251`), then the local grappa: `b` on `#prova` answered `mode: "b"` and no entries, `z` was refused | `command::Command::Banlist`, `command::ERROR_TOKENS`, `live.ts`, `App.tsx::answerRow` | `command::tests`, `live.test.ts`, `systemLine.test.ts` |
| the highlight list answers on the **user topic**: `watchlist` `{action: list\|add\|del, pattern}` → `{patterns}` (the whole list) on the caller's own `ref`; `add` prepends, `del` answers `not_found` for a word that is not there | `tests/live_watchlist.rs`, run against the local grappa | `watchlist.rs`, `highlights.ts` | `live_watchlist.rs` |
| `resolve_userhost` is `{network_id, nick}` on the **user topic** and it **answers the caller**: `{:reply, {:ok, %{user, host}}}` out of the session's `userhost_cache` (filled from JOIN prefixes and 311/352), or `{:error, %{error: "not_cached"}}` — `invalid_nick` for a nick the upstream would not take, `user_not_found` when the account itself is unknown. Read-only, so a visitor is entitled. A miss is a fact, not a failure: the cache only holds what the session has seen | `tests/live_userhost.rs` against the local grappa: the harness's own nick `tazzina` answered `user: "~u"`, `host: "cigzrrb9bt2wn.irc"` (warm from the JOIN prefix), and `nessunocosi` — a nick nobody holds — answered `not_cached`; the CLI prints both (`tazzina userhost <nick>`, which exits non-zero with the token on a miss) | `userhost.rs`, `App.tsx::askHost`/`settleHost`, `userhost.ts`, the CLI's `userhost`, both relays' `type: "userhost"` control line | `userhost.rs` tests, `userhost.test.ts`, `members.test.ts`, `live_userhost.rs` |
| `recover` is `{network_id}` and nothing else, on the **user topic**; it answers the caller (`{:ok, %{}}` starts the sequence, a token refuses it) and the sequence itself arrives as `recover_progress` `{network, step, status, reason｜null}` per step — identify, register, nick, recover, release × running, ok, failed — then one terminal `recover_result` `{network, outcome: succeeded｜failed, reason｜null}`. Both name the network by **slug**, and the reasons are a closed set: `wrong_password`, `nick_unavailable`, `services_declined`, `identify_unconfirmed` | `tests/live_recover.rs` against the local grappa: the ask was answered, and the harness account — which stores no Services password — was refused `forbidden`. The sequence needs a registered nick to walk, so its shapes are read off `session_wire.ex`'s types and the rows are covered by `recover.test.ts` | `command::Command::Recover`, `event::HANDLED`, `live.ts` → `recover.ts`, `/recover` in `slash.ts`, «Recupera l'identità» in `NetworkPane.tsx`, the CLI's `recover` | `command::tests`, `recover.test.ts`, `slash.test.ts`, `live_recover.rs` |
| `oper` is `{network_id, name, password}`, both halves a **single wire token** (`Identifier.safe_oper_token?/1`; a space is `invalid_line`) and it answers the caller `{:ok, %{}}` — the relay only forwards the line, so whether the O:line exists is the ircd's 381 or its 464/491, which lands in `$server` like any other numeric | `tests/live_oper.rs` against the local grappa: a `{network_id}` ask carrying a bogus name/password pair was accepted (`{}`), which is the ack and not an O:line; the CLI's `oper` printed the same `ok` | `command::Command::Oper` (+ `wire_token`), the CLI's `oper`, `NetworkPane.tsx`'s Operatore block, `/oper` as a notice in `slash.ts` (the composer history survives a reload, so a password there would outlive the session) | `command::tests`, `slash.test.ts`, `live_oper.rs` |
| the `:full_session` block is a wall in front of a **per-client token**, not in front of this client: with the bearer `POST /auth/login` answers, `GET /me/totp` → `200 {"enabled": false}`, `POST /me/client-tokens {label, password}` → `201` (the account password is the confirmation), `GET /e2e/pairings/offer` → `200 {"offer": null}` and `POST /e2e/pairings` → `201 {rendezvous: {id, role, expires_at}}`; the same calls with the minted per-client token answer `403 {"error": "client_token_scope"}` on `/me/totp`, `/me/client-tokens`, `/me/passkeys` and both pairing routes, while `/me` stays `200` | curl against the local grappa, both credentials in one session: the CLI's stored token (a login bearer) and a token minted with `POST /me/client-tokens {label, password}` — then revoked with `DELETE /me/client-tokens/:handle` (204, list back to `[]`) | this is what makes §1's credential surfaces and §2's pairing rows real work rather than perimeter; PARITY §0 carries the correction | — |
| an ignore entry is a **pair**: the same mask with two text patterns is two rules, the pattern rides the query on the `DELETE`, and removing nothing is a 200 `not_ignored` | `tests/live_ignores.rs` | `rest::ignore_*`, `IgnoreList.tsx` | `live_ignores.rs` |
| `umode` is a push on the user topic, `{network_id, modes}`; the server turns it into `MODE own_nick …` and the answer is `umode_changed {network_id, modes: [letters]}` — the event names the network by id, never by slug | `tests/live_umode.rs`: `+i` sets, `-i` clears, both confirmed by the push; and the supported letters arrive as `supported_umodes_changed` on the **user-topic subscribe**, without asking — `+BERTZios` on the local box, one letter per entry — so a window drawn after the socket opened still has its switches | `command.rs::Umode`, `live.ts` (the set lands as `umodes`, the letters as `supportedUmodes`), `umodes.ts` (the dialog's rows and the one-set line) | `live_umode.rs` |
| `who` is `{network_id, channel}` — the key stays `channel` even when the value is a nick/host mask, because that is the frame `pushWho` has always built (#221) — and the answer is `who_reply {network, target, users:[{nick, user, host, server, modes, hops, realname, channel}]}`, ephemeral on the user topic | `tests/live_who.rs`: a `/who` about the account's own nick answered one row with all eight fields | `command.rs::Who`, `live.ts` (fold), `systemLine.ts` (one row per member) | `live_who.rs`, `live.test.ts`, `systemLine.test.ts` |
| `names` is `{network_id, channel}` on the **user** topic — not a channel push: the modal it feeds is network-scoped — and the answer is one ephemeral `names_reply {network, channel, members:[member/1]}` whose rows are the same `{nick, modes, gender}` as `members_seeded`. `members` is the **whole** roster, so the client replaces what it had instead of merging; `modes` are the 353's **seals** (`@`, `+`, `%`), never MODE letters | `tests/live_names.rs`: `#tazzina` came back `{nick: "tazzina", modes: ["@"], gender: null}` — the account is op in its own channel, and `network` is the slug while the verb takes the id | `command.rs::Names`, `roster::with_roster` (the answer is ordered and runged like a window), `live.ts` (`names_reply` → `membersFrom`, the `roster` carried beside the rows), `App.tsx` (`/names`, which adopts it), `NamesDialog.tsx` («Chiedi al server») | `live_names.rs`, `live.test.ts` (a names frame keeps the order and the rungs the door wrote), `roster.rs`, `names.test.ts`, `command::tests` |
| `window_invite_declined` is `{network, channel}` and **nothing else**: no `state`, no `inviter`, and no per-channel twin. The absence is the contract (#976) — a declined invite lands in no window state, so the client removes the row rather than greying it, and a window that already joined is not an invite and stays. It is broadcast on the user topic like `window_invited`, because an `:invited` window is per-session and a refusal taken on one device has to reach the others | read from `lib/grappa/session/wire.ex` (`window_invite_declined_payload/0`, with the comment that spells out why `state` is absent) and from `protocol.md`; not measured on a socket — nothing on this box declines an invite from a second device | `event.rs` (`window_invite_declined` classified), `live.ts` (the `invited` window is removed) | `netState.test.ts`, `event.rs::tests` |
| a channel topic's **join reply** carries the window's counters: `{"response": {"read_cursor": 47, "window_counts": {"events": 0, "mentions": 0, "messages": 0, "severity": "none"}}, "status": "ok"}`, and the same `window_counts` is pushed as an event on that topic when a row lands (one flush per burst of a window). The read-cursor write is **monotonic**: a `POST …/read-cursor` with an older id answers 200 and leaves the stored marker alone (an older id is a stale POST, not a request to mark unread), and `POST …/messages` moves the reader's **own** cursor to the row it stored — an own message is never unread, so a test cannot make an unread row by talking to itself. `severity` is one of four words, `WindowCounts.severity/0`: `mention`, `message`, `event`, `none` | `tests/live_counts.rs` against the local grappa: the join reply answered `0/0/none` on `#tazzina`, a read to the newest row left `/me` at `0/0/none`, and a write with the oldest id left the marker at the newest — the clamp, measured. The drain-on-row half is read from `WindowCounts.Pusher` (it gates on `WSPresence` and coalesces a burst), not measured: nothing on this box speaks as a second user | `live.ts::foldCounts` (the same reader for the event and for the reply), `thread.ts::withUnread`, `Sidebar.tsx` (`@N`, `data-severity`) | `live_counts.rs`, `unread.test.ts` |
| the same join burst carries the **roster**: right after the reply came `channel_modes_changed`, `members_seeded {members: [{nick, modes: ["@"], gender: null}]}` and `joined`, in that order — so a client that subscribes to a channel topic is handed who is in it without asking, and the REST read answers the same rows (`{"members": [{"gender": null, "modes": ["@"], "nick": "tazzina"}]}`). Members ride the **join**, not only the 366: `members_seeded` is what a late subscriber gets, and it never repeats — a second `phx_join` on a topic the socket already holds is the one thing that re-sends it | measured 2026-12-02 on the local grappa 1.7.0 with a scratch probe (since deleted): log in as `tazzina`, `phx_join` `grappa:user:tazzina/network:azzurra/channel:#tazzina`, print every frame for 8 s; and `GET …/networks/azzurra/members/#tazzina` for the same channel | `live.rs::subscribe` (the relay joins `/boot`'s channels at connect), `state.rs` (`members_seeded` → `members_from`), `App.tsx::loadMembers` (the read that stands in when a window has no snapshot) | probe deleted; §5.45 |
| `POST /api/uploads/encrypted` is the plain door minus the MIME: multipart `file` (+ optional `expire`), answered **201** `{slug, url, expires_at}` where the `url` carries **no extension** and `GET /uploads/:slug` serves `content-type: application/octet-stream` with `content-disposition: attachment` — the stored type IS the marker (the plain allowlist refuses octet-stream), so no column keeps it in step. The per-file cap is the largest category cap **+16** (the AES-GCM tag), derived at request time. Measured quirk: on this box the answer's `url` reads `https://[localhost:4000]/uploads/<slug>` — the endpoint's `PHX_HOST`/port config (§2), so the client reads the **slug** and builds its own path | `tests/live_upload_encrypted.rs`: 201 with a slug, no dot in the URL's last segment, `application/octet-stream` + `attachment`, and 256 bytes of ciphertext back byte for byte | `rest.rs::upload_encrypted_b64`, `/dev/upload_encrypted`, the `upload_encrypted` Tauri command | `live_upload_encrypted.rs` |
| `lusers` is `{network_id}` plus the **optional** `mask` and `server` of `/LUSERS <mask> [<server>]` (a server with no mask is refused upstream, so it is never sent alone); the answer is `lusers_bundle` with twelve integer-or-nil fields, broadcast on the user topic and also emitted unsolicited at connect | `tests/live_lusers.rs`: `network` comes back as the **slug** while the verb takes the id, and the counts are numbers | `command.rs::Lusers`, `live.ts` (numeric-only fold), `systemLine.ts` (three rows) | `live_lusers.rs`, `live.test.ts`, `systemLine.test.ts` |
| `open_query_window` and `close_query_window` are both `{network_id, target_nick}` on the user topic, answered `{:reply, :ok}`, and **each is followed by a fresh `query_windows_list`** — the server's own list is what every client draws | `tests/live_query.rs`: after the open the list carries the nick, after the close it does not | `command.rs::OpenQuery`/`CloseQuery`, `slash.ts::/close`, `thread.ts::markClosed` | `live_query.rs`, `slash.test.ts`, `windowMenu.test.ts` |
| the perform list is `GET/PUT /networks/:slug/perform` with `{perform_list, oper_pass_set}` — the list is ONE newline-separated string of raw IRC lines run server-side at 001, the secret is write-only with leave-blank-to-keep (`""` clears, an absent key keeps), and nothing broadcasts a change | `tests/live_perform.rs`: the PUT is stored, a fresh GET says the same, and the test restores what it found | `rest::Perform`/`PerformChange`, `perform`/`perform_save` in both shells, `PerformList.tsx` | `live_perform.rs` |
| the four read-only server queries are `info` and `version` with `{network_id}` and nothing else, and `motd`/`admin` with the same plus an **optional** `{target}` server (a blank one is dropped here, not sent to earn a 402). Each answer is ONE ephemeral `server_reply` on the user topic — `{network, source, lines}` — where `source` is the verb that asked and `lines` are the server's own text in wire order, **blank lines included** (INFO art and MOTDs are made of them). This is the one event of the family that names the network by **slug**, and it fires only for an explicit query: the connect-time MOTD stays on `$server` | `tests/live_server_reply.rs`: `info` answered 50 lines of Ergo's banner (with the empty ones), `version` one line, each with `source` matching the verb | `command.rs::Info`/`Version`/`Motd`/`Admin`, `slash.ts` (`/info`, `/version`, `/motd [server]`, `/admin [server]`), `live.ts` (the burst becomes a block in `$server`) | `live_server_reply.rs`, `slash.test.ts`, `live.test.ts`, `command::tests` |
| `/boot` carries **no `$server` key**: `heads` lists the channels with history and nothing else. The network's own scrollback is behind `GET /networks/:slug/channels/%24server/messages`, and the connect-time MOTD is *stored there*, one row per line, as `kind: "server_event"`, `sender` = the server's host and **the line in `body`** — alongside bare `server_event` markers with no body. `rowToMessage` therefore reads a `server_event` with a body as the server's own text (a system line, no bubble) instead of composing a sentence from the sender, which put the host's name on screen once per MOTD line and threw the words away | `cargo run -p tazzina -- --server http://localhost:4000 history '$server' --limit 12` on the harness: 36 rows of Ergo's banner (`ergo.test`), then the markers; `/boot` on the same instance answers `heads: {azzurra: {"#tazzina": …}}` and no `$server` | `boot.ts::SERVER_WINDOW`/`readableRow`/`rowToMessage`, `thread.ts::threadPage`, `App.tsx` (the newest page is asked for when the window opens) | `boot.test.ts` (the MOTD's text is kept, the bare marker is dropped), `live.test.ts` |
| paging back is two questions with two different answers: `GET …/messages` takes **one** of six cursors — `before`/`after`/`around` are row **ids**, `before_time`/`after_time`/`around_time` are epoch **milliseconds** (decimal, non-negative, int64-bounded) — and any two together is a `400`, while `GET …/messages/count?after=<id>[&cap=<n>]` answers `{count, messages, events}` (no `cap`) or `{count}` alone (with one: absent keys, not zeros). Measured: `after=0` on `#tazzina` answered `22` exactly as the whole page did, `cap=1` answered `{count: 1}` with no split, `after=-1` was a `400`, and from a pivot row in the middle `before_time` took the 10 rows strictly older while `after_time` took the 11 strictly newer — the bound is **strict**, so the row the cursor names is never in its own page. The split is **not** the count: own-authored rows count for the threshold and not for the pills (#576/#532 A) — on a channel this account writes in, `count: 22` came back with a split of `0/0` | `tests/live_count.rs` against the local grappa (§2) | `rest::Cursor` (one variant per cursor, so two at once is unspellable), `rest::Page`, `rest::MessageCount`/`message_count`; both shells refuse a second cursor before the request leaves; the CLI reaches all six and a `count` verb; `older.ts::olderRemaining` turns the count into «quante righe mancano» for the «Carica i precedenti» label | `rest::tests` (the six query names, the capped shape), `older.test.ts`, `live_count.rs` |
| a DCC offer is answered on its own three routes, and only one of them is a 202: `GET /networks/:slug/dcc_offers` answers `{offers: [...]}` in the **same shape the live `dcc_offer` event carries** (`offer_id`, `from`, `filename`, `size`, `network`, `channel`) and is a `503 no_session` — not an empty list — when the network is down; `POST …/:offer_id/accept` is **202** with the admission already applied and the transfer detached; `DELETE …/:offer_id` is **200**, and nothing is sent to the peer even though IRC has `DCC REJECT`. `accepted` means *admitted*, never *arrived*: the bytes land later as an ordinary scrollback row (`CLIENT_PROTOCOL.md` §4b) | read from the protocol document and `dcc_offers_controller.ex`; not measured on a socket — no peer here to send one | `rest::DccOffers`/`DccOffer` with `dcc_offers`/`dcc_accept`/`dcc_refuse`, the `dcc` door in both shells, `api.ts::dccOffers`/`dccAccept`/`dccRefuse`; the banner (`DccBanner.tsx`) is drawn in the window the payload names and never in one of its own, and the cold read that recovers a held offer is made **once per network** and cached, because `503 no_session` means the network is down and asking again on every render would ask a dead socket | `upload.test.ts` (the arrival half), `upload.test.ts` (the fold, the window, the dedupe) |
| `GET`/`PUT /networks/:slug/dcc-auto-accept` is **one key**: `{"enabled": true|false}` in both directions, and the write answers the value it **stored**, not the value it was handed. A network that never set it reads `false`. `enabled: true` means *auto-accept from peers this network already has a conversation with* — the server owns the other half of the gate, so it is not «accept everything», and an auto-taken offer still arrives as `dcc_offer` then `dcc_offer_resolved` with `"accepted"`; there is no flag distinguishing a human's yes from the setting's. `protocol_version >= 22`: an older server 404s both routes | `tests/live_dcc.rs` against the local grappa: read `false`, `PUT {enabled: true}` answered `true`, the read agreed, `PUT {enabled: false}` took, and the test put the switch back | `rest::DccAutoAccept` with `dcc_auto_accept`/`dcc_auto_accept_set`, the `dcc_auto_accept` door (`status`/`apply`) in both shells, `api.ts::dccAutoAccept`/`dccAutoAcceptSet`, the `DccAutoAcceptPane.tsx` switch, `proto.rs::FEATURES` and `protocol.ts::FLOORS` at 22 | `live_dcc.rs` |
| the push surface a client token reaches is the **device roster**, not the delivery: `GET /push/vapid-public-key` answers `{"public_key": "BH…"}` (87 chars on the local box) with **no token at all** — it is published material, and the SPA subscribes before login; `GET /push/subscriptions` answers `{subscriptions: [{id, provider, user_agent, label, created_at, last_used_at}]}` and carries **no endpoint and no keys**, so a roster row cannot re-derive another device's credentials; `PATCH …/:id {"label": …}` renames (a `null` makes the row nameless) and `DELETE …/:id` forgets — both answer `404 {"error": "not_found"}` for a missing or someone-else's id, which is probe protection and not a `403`. Registering one is `POST /push/subscriptions {endpoint, keys: {p256dh, auth}, provider?, supersedes?}` → `201 {id, created_at}`, and only a browser's `PushManager.subscribe` can produce those values | `tests/live_push.rs` against the local grappa: the key read without a token, an empty roster (0 devices) and both per-device routes answering `404 not_found` on a ghost id; the request shape read off `push_subscription_controller.ex`, whose moduledoc states the delivery path never branches on `provider` | `rest::{VapidKey, PushDevice, PushDevices}` with `vapid_public_key`/`push_devices`/`push_device_rename`/`push_device_remove`, the `push` door (`vapid`/`list`/`rename`/`remove`) in both shells, `api.ts::vapidPublicKey`/`pushDevices`/`pushDeviceRename`/`pushDeviceForget`, `PushDevicesPane.tsx` and `pushDevices.ts` | `live_push.rs`, `pushDevices.test.ts` |
| registering a subscription is a **write**, and the server echoes only `{id, created_at}`: the body is `{endpoint, keys: {p256dh, auth}, provider?, supersedes?}` (the keys nested under `keys`, `provider` `webpush` by default), `endpoint` must be an `https` URL on a public host — a reserved `.invalid` name passes, an IP literal or plain `http` does not — `p256dh` caps at 256 B and `auth` at 64, the roster shows `user_agent` **captured from the request header** (our reqwest client sends `tazzina/0.1.0`, so a device registered by a shell is labelled by the shell and not by a browser), `PATCH …/:id {label}` answers the whole device summary, and replaying a **live** endpoint is a `422` carrying `field_errors.endpoint` while a forgotten one re-registers cleanly. The service worker is served from the origin root (`/sw.js`, 200 from the dev shell), which is the scope a push needs | `tests/live_push.rs`, both cases, against the local grappa; the length caps and the `https`-on-a-public-host rule read off `grappa/push/subscription.ex`, the body shape off `push_subscription_controller.ex` | `rest::PushCreated` with `push_subscription_add`, the `register` kind on the `push` door in both shells, `api.ts::pushRegister`, `pushSubscribe.ts` (permission → key → worker → subscribe → register, plus `vapidKeyBytes`/`base64urlOf`) and `ui/public/sw.js` | `live_push.rs`, `pushSubscribe.test.ts` |
| the E2E identity is **four signed strings and one derived label**, and the server verifies exactly one of them: `irc-e2e:v2:id:` + K + `:` + M (S1, by the device key), `irc-e2e:v1:otk:` + O (S2), `irc-e2e:v2:list:` + N + `:` + E1 `,` E2 … (by the master — `DeviceList.signed_string/2`, the one grappa checks on a PUT), and `irc-e2e:v2:dev:` + N + `:` + E (the certificate). The `did` is base64url (RFC 4648 §5), unpadded, of the first 8 bytes of SHA-256 over the **raw 32 key bytes**, eleven characters — a key spelled differently is a different `did`. `GET …/e2e/list` is `404 not_found` before one is put; `PUT …/e2e/list {master, ver, devices, sig}` answers the list it holds, and the **same version put again is accepted** while a lower one would be `409 stale_list`; a device the list **names** cannot be deleted on its own (`409 listed_device`), only with a list that leaves it out; `GET …/devices/:did/inbox` of a device nobody wrote to answers `{messages: []}`; and `DELETE …/e2e/keys` drops the identity and returns the account to `404` | `tests/live_e2e.rs` against the local grappa: the locally derived `did` matched the one grappa returned, and a list signed by a locally generated master was verified by the server and read back; the signed strings and the endpoint rules read off `docs/E2E_PROTOCOL.md` §1/§3 | `e2e::{did, id_sig_text, otk_sig_text, list_sig_text, cert_sig_text, id_block, sign_list, parse_list, valid_ver, encode_payload, frame_prefix}`, `rest::{E2eDevice, E2eDevices, E2eMessage, E2eInbox}` with the seven `e2e_*` calls, the `e2e` door in both shells, `api.ts::e2eDevices`/`e2eList`, `E2eDevicesPane.tsx`, `e2eDevices.ts` | `live_e2e.rs`, `e2e::tests` (fourteen cases), `e2eDevices.test.ts` |
| two devices of one account can hold a **real Olm session** through the relay alone: `POST …/devices/:did/claim {from_did}` answers `{keys: "<KEYS v2 text>"}` — the signed list, the sibling's id block and its oldest one-time key (or its fallback), the key consumed as on a `KEYREQ`; `POST …/devices/:did/copies {from_did, verb, payload}` queues the sibling's ciphertext in its inbox with `own: true` and answers `202 {id, msgid}`; the first body of a session is a **pre-key message** by construction, and `GET …/devices/:did/inbox` + `ack {ids}` drain it | `tests/live_e2e.rs` (`two_devices_seal_a_message_through_the_relay`): A claimed B's bundle, sealed an inner `copy`, the relay answered `{id: 1, msgid: …}`, B's inbox held it, B **decrypted it back to the text A wrote**, and the ack left 0 messages. The endpoint rules and the inner-message table read off `docs/E2E_PROTOCOL.md` §4/§5 | `e2e::{Verb, otk_entry, KeysBundle, parse_keys, Sealed, seal_new, seal_on, Opened, open_prekey, open_on, bodies, pkmsg, msg, nack, inner_text, inner_copy, sealable}`, `rest::{e2e_keys_upload, e2e_keys_read, e2e_claim, e2e_copies}` | `live_e2e.rs`, `e2e::tests` (twenty-two cases, including the two published `did` vectors) |
| the E2E **frame** is a contract with an example, and the example is exact: with a line budget of 384 bytes, an 11-byte msgid and a MSG from one `did` to another, the head is 50 bytes so a chunk is 334 up to `9/9`, 52 so 332 from `10/10`, 64 lines hold **21,248** bytes and one more is refused. `n/n` widens with the digits of `n`, never of `i`. A payload is at most 32 KiB and never holds a space; the closing `\x01` is optional on receipt; a v1 line (no addresses) is malformed | `e2e::tests::the_line_arithmetic_is_the_one_pinned_in_the_document`, which reproduces `lines_needed.json`'s numbers from §2 rather than from our own code | `e2e::{frame_head_len, lines_needed, fragment, Frame, parse_frame, Reassembly, MAX_FRAGMENTS, MAX_PAYLOAD_BYTES}` | `e2e::tests` (nine framing cases: cut and reassemble, out of order, a repeated chunk dropping the message, lines that are not ours) |
| a peer is its **master key**, never its nick: the first master seen for a folded nick is pinned unverified (unless that master was already verified under another nick, because verification belongs to the master), a different master for a pinned nick is the **key alarm** — the message is dropped and only the user re-pins, by hand, which does not verify. A device's standing is three facts: listed, revoked, and its certificate version against the stored list's | `E2E_PROTOCOL.md` §3/§7; the fold is ASCII `A`–`Z` only (`Identifier.canonical_target/1`), so `[` and `]` are themselves | `e2e::{fold_nick, Pin, PinCheck, Pins, Standing, standing}` | `e2e::tests` (three trust cases: first pin then alarm, verification crossing nicks, the standing matrix) |
| the three per-identity switches of `/me/settings/*` are one value each and all three answer the **stored** value, never an echo of the request: `upload-ttl-seconds` → `{upload_ttl_seconds}` where `null` is the sentinel «the host's default» (a value, not an absence) and a positive integer up to a year is the other legal answer; `show-peer-profiles` → `{show_peer_profiles}`, applied at the session's next respawn; `upload-confirm-enabled` → `{upload_confirm_enabled}`, read at upload time. A zero TTL is **not** «no limit»: it is a `422 validation_failed` whose body names `upload_ttl_seconds` | `tests/live_prefs.rs`: the three reads answered `null`/`false`/`false` on a fresh account, writing back what was read landed on the same values, and `PUT 0` was refused without changing the stored one | `rest::UploadTtl`/`ShowPeerProfiles`/`UploadConfirm` with their getters and setters, the `prefs` door in both shells, `api.ts::uploadTtl`/`peerProfiles`/`uploadConfirm`, `PrefsPane.tsx` (a ladder, not a number box) | `live_prefs.rs`, `prefs.test.ts` |
| `display_prefs` is one **map**, not one value, and its write is a full-map replace: `GET` answers `{display_prefs, persisted}` with all eight keys filled from the server's defaults (`hms`, `auto`, monochrome nicklist, empty presence filter, bottom bar shown, formatting rendered, event badge off, mentions bold) and `persisted: false` for a subject who never wrote them; `PUT` takes `{"display_prefs": {...}}` and answers the stored map with `persisted: true`. An unknown `time_format` is a `422 validation_failed` naming `display_prefs` — never a silent `hm` | `tests/live_prefs.rs`: on the local instance the read answered the defaults with `persisted: false`, a full-map PUT of exactly that map changed nothing and came back `persisted: true`, and `HM` was the 422 | `rest::DisplayPrefs`/`DisplayPrefsView` with `display_prefs`/`display_prefs_set`, the `prefs` door's `display_prefs` kind in both shells, `api.ts::displayPrefs`, `displayPrefs.ts` (the server's defaults and the two document attributes), `PrefsPane.tsx` ▸ «Aspetto», where the two closed sets are **selects** and four of the eight keys are honoured: `time_format` (`hms` → `HH:MM:SS`, `hm` → `HH:MM`) and `date_format` (`dmy`/`mdy`/`ymd`/`auto`, the last through the viewer's locale and never `en-US`) are applied per row through `displayPrefs.formatClock`/`renderDay` reading `Message.at` (the raw `server_time` × 1000); `show_event_badge` gates the lowest unread tier (a channel with only join/part churn draws no badge when off, which is the server's default); `strip_formatting` seeds the local `display.format` when the map is persisted and the pane writes both homes. `presence_filter` is filtered server-side and `show_bottom_bar` hides a bar this shell does not draw — both are carried, never invented | `live_prefs.rs`, `displayPrefs.test.ts` |
| the six per-key doors of `/me/settings/*` answer one key each, and the **path** and the **field** are spelled differently: `/me/settings/auto-away-debounce-seconds` answers `auto_away_debounce_seconds`, `away-nick-suffix` answers `away_nick_suffix`, and so on. The body is wrapped under the field (`{field: value}`), so a bare `null` is a `400 bad_request` and `{field: null}` is the way to clear — and at `auto-away-debounce-seconds` the one scalar carries three states: `null` (no preference), `0` (off) and 1…86 400 seconds. A value the changeset cannot read is a `4xx`, never a silent `200` | `tests/live_settings.rs`: all six doors answered their underscored field on the local instance, the ban mask round-tripped inside `nick`/`host`/`user_host`, `{"auto_away_debounce_seconds": null}` came back as `null`, and a wrong-typed value was refused | `rest::Setting` (path + field + name), `setting`/`setting_set`/`command_count`, the `prefs` door's `setting` and `command_count` kinds in both shells, `api.ts::setting`/`commandCount`, `ServerSettings.tsx` | `live_settings.rs`, `mute.test.ts` |
| a theme is a **closed token vocabulary**, not CSS: `payload.colors` holds exactly 27 bare hexes (11 roles — `bg`, `bg_alt`, `fg`, `accent`, `muted`, `border`, `mention`, `mode_op`, `mode_halfop`, `mode_voiced`, `mode_plain` — plus `nick_0`…`nick_15`), `payload.font_family` one of eight curated self-hosted faces, and `payload.background` at most one of `image_id` (an uploads slug) and `builtin`, with `size` (`cover`/`repeat`) and `opacity`. `GET /themes` answers `{themes: [slot]}`; `GET /me/theme` answers `{light, dark}` where a slot may be **null** (never chose); `PUT /me/theme` takes `{light, dark?}` and the SAME id in both slots **collapses** — `Themes.collapse_same/2` drops the redundant dark slot, so the answer is one choice, not two. An id that is not a theme is a refusal | `tests/live_themes.rs`: the local gallery answered 13 themes (first `catppuccin-mocha`, 27 colour keys, every one a bare hex), the pair read was `light: null, dark: null` on a fresh subject, `{light: 12, dark: 12}` came back `light: 12, dark: null`, `{light: 12, dark: 9}` kept both, and `9999999` was refused | `rest::{ThemeSlot, ThemesView, ActiveTheme, themes, me_theme, me_theme_set}`, the `theme` door (`list`/`active`/`apply`) in both shells, `api.ts::{themes, meTheme, meThemeSet}`, `ThemeGallery.tsx`, `serverTheme.ts` (the projection onto our tokens), `Avatar.tsx` (`themeNick`) | `live_themes.rs`, `serverTheme.test.ts` |
| the gallery has an **author's** half that needs no editor: `GET /me/themes` is the account's own library (published or not — a different list from `GET /themes`), `POST /themes/:id/copy` answers **201** with a new theme (`mine: true`, `built_in: false`, a fresh id — copying the box's `catppuccin-mocha`, id 12, produced id 53), `POST /themes/:id/publish` and `/unpublish` answer the **stored** row so `published` is read, never assumed, and `DELETE /themes/:id` is a 204. An unpublished theme somebody chose stays readable for them | `tests/live_themes.rs` (`a_theme_is_copied_published_and_deleted`): the copy, the account owning one more theme, both flips of `published`, and the delete returning the count to where it was | `rest::{my_themes, theme_copy, theme_publish, theme_unpublish, theme_delete}`, the `mine`/`copy`/`publish`/`unpublish`/`delete` kinds on the `theme` door in both shells, `api.ts::{myThemes, themeCopy, themePublish, themeUnpublish, themeDelete}`, `ThemeGallery.tsx` | `live_themes.rs` |
| `DELETE /auth/logout` ends the **web session**, not the IRC one: it answers **204 with no body** (so a client has nothing to decode — the absence of an error is the answer), the token is a `401 unauthorized` on `/me` from the next call, and a fresh login with the same password still works. The upstream connection stays up for a registered subject — the bouncer-style half of the contract — so «esci» and «quit» are two verbs, and the second one is the client's own composition (`PATCH /networks/:slug` to park, then this) | `tests/live_logout.rs` against the local grappa (§2): `/me` before, 204 on the delete, `401` on `/me` after, and a new token from a second login | `rest::logout`, the `logout` door in both shells, `api.ts::logout`, `App.tsx::leave` (TopBar «Esci» leaves whatever the call does) | `live_logout.rs` |
| `POST /session/networks` accretes an **additional** network onto the subject: body `{"network": "<slug>"}`, answer **204 with no body** (`session_controller.ex`, #481 — a user accretes exactly as a visitor does, because the gate is the network's). Measured refusals on the local instance: a network the subject already holds answers `403 network_not_visitor_enabled` (the operator's allowlist resolves *before* the duplicate check, so `409 already_attached` only appears for a self-serve network), and a slug the deployment does not carry answers `503 network_unconfigured` — not a 404, which would say «non è tua» about a network that does not exist here. The new network appears only at the next `/boot` | `tests/live_attach.rs` (the two refusals, measured; nothing is accreted on purpose) | `rest::session_attach`, the `session_attach` door in both shells, `api.ts::sessionAttach`, `NetworkPane.tsx` («Aggiungi una rete») with `onAttached` → `App.tsx::resync` | `live_attach.rs`, `attach.test.ts` |
| `own_nick_changed` is the push that confirms a rename — `{kind, network_id, nick}` on the user topic, the network by **id**. Folding it must not reopen the socket: the nick is what decides «is this row mine», so it lives in the app (`ownNick` state for the chip, a ref for the callbacks bound once per session), and the socket effect depends on the session's address/token/user rather than on the whole `stage` object — otherwise a rename would tear the connection down and resync everything | `tests/live_nick.rs` for the event, `ownNick.test.ts` for the fold and its three drop cases | `live.ts` (`Applied.ownNick`), `App.tsx` (`ownNick`/`ownNickRef`/`selfNick`) | `ownNick.test.ts`, `live_nick.rs` |
| `POST /networks/:slug/nick` takes `{"nick": "…"}` and answers `202 {"ok": true}` — a promise that the frame went out, **not** the rename: the ircd decides, and it confirms with `own_nick_changed {kind, network_id, nick}` on the user topic (by **id**, not by slug). The rename touches the session and not the credential, so the `nick` column of `GET /networks` — the live one while a session is up — follows the rename while the stored row does not; a session that has not registered answers `503 not_registered`, a `CR`/`LF`/`NUL` byte `400 invalid_line` | `tests/live_nick.rs`: `azzurra` answered the ack, the push named `tazzina_rn` with `network_id: 1`, the next `GET /networks` reported the new nick in use, and the rename back restored the starting one | `rest::nick_set`, the `nick` door in both shells, `api.ts::nickSet`, `NetworkPane.tsx` («Rinomina ora»), `network.test.ts` | `live_nick.rs`, `nick.test.ts` |
| a file that arrives over DCC lands as an ordinary `privmsg` carrying a `/dcc_files/<slug>` link, and those bytes sit at top level with **no auth** — the same surface as `/uploads/<slug>` (`CLIENT_PROTOCOL.md` §4b, protocol v21). The offer itself is a consent prompt on the user topic (`dcc_offer` with `offer_id`/`from`/`filename`/`size`, resolved by `dcc_offer_resolved` with one of three reasons), it expires on its own, and `accepted` means *admitted*, never *arrived* | not measured on a live socket: read from the protocol document, which is the only source for a surface that needs a peer willing to send | `upload.ts::uploadLinksOf` (both prefixes), `upload.test.ts`; `event.rs` classifies `dcc_offer` | `upload.test.ts` |
| `POST /auth/share/consume` is the **consume** half of session sharing, and it is unauthenticated on purpose (the link *is* the credential). Body `{token}`; the answer is the **login envelope** `{token, subject}` (`share_token_controller.ex`'s `mint_session/3` hands the verified payload to `AuthJSON.login/1`), with no second factor asked because the link was minted by a session that had already cleared one. The token rides the URL **fragment** (`https://<host>/share#<token>`) — the fragment is the one part a browser never sends, which is why it is not a query parameter. Refusals measured: a forged signature is `401 unauthorized`, a blank token `400 bad_request`; the door also answers `410 share_token_expired`/`share_token_consumed` and the per-address failure window `429 too_many_attempts` (ten in fifteen minutes). Minting (`POST /me/share-token`, 371) is `:full_session`, so no client of ours can mint one | `tests/live_share.rs` (the two refusals a client can reach) | `rest::share_consume`, the `share_consume` door in both shells, `api.ts::shareConsume`, `share.ts::tokenOfLink`, the door's folded «Ho un link di condivisione» | `live_share.rs`, `share.test.ts` |
| the two write-only secrets of a network are addressed differently and neither is ever read back. `PUT /networks/:slug/password` takes `{password}`, **required and non-empty** — a blank one is a 400, not «erase», so leave-blank-to-keep is the client's rule and not the server's — and answers the credential. `GET /networks/:slug/server_pass` answers `{server_pass_set}` alone, and `PUT …/server_pass` reads the **presence of the key** as the verb: absent reads, `""` clears, a value sets; a value that is not a single wire token (a space, CR, LF, NUL) is a 422 and stores nothing | `tests/live_password.rs`: the read said `false`, `""` answered `false` again (an innocuous clear), `"a b"` was refused 422 and the read after it was unchanged. `PUT …/password` is deliberately never called: it would change the account's own password and log every later live test out | `rest::ServerPass`/`password_set`/`server_pass`/`server_pass_set`, the `password` branch of the `network` door and the `server_pass` door in both shells, `NetworkPane.tsx`, `api.ts` (`networkPassword`, `serverPass`) | `live_password.rs`, `secrets.test.ts`, `rest::tests` |
| a network's settings are one family of REST writes: `GET /networks` answers rows carrying `kind`, `id`, `slug`, `services_flavor`, the **live** nick, the identity, `connection_state(_reason/_changed_at)`, the five un-prefixed CTCP USERINFO fields, `keep_nick` and `avatar_url` (the list row — not `credential_to_json/1`); `PATCH /networks/:slug` takes `{connection_state: "connected"|"parked", reason?}` (a park carries the QUIT reason upstream), `…/identity` `{nick?, ident?, realname?}`, `…/profile` `{age?, gender?, location?, languages?, custom?}`, `…/keep_nick` `{keep_nick: bool}` — **required**, because silence is not «off». Identity and profile are omit-versus-blank (`""` erases, an absent key leaves), a new nick **reconnects** the session while the profile rides the settings bridge without one, and every answer is `credential_to_json/1`: the stored row, so a client draws what it wrote and not its guess | `tests/live_network.rs`: the rows carry the state the pane edits, `PATCH` with the state the network is already in is an idempotent 200 answering the credential, and an empty identity patch leaves all three fields alone | `rest::NetworkRow`/`Credential`, `networks`, `network_state`/`network_identity`/`network_profile`/`network_keep_nick`, the `networks`/`network` doors in both shells, `NetworkPane.tsx`, `network.ts` | `live_network.rs`, `network.test.ts`, `rest::tests` |
| `PUT /networks/:slug/avatar` is multipart field `file` and takes only the `:image` slice of the closed MIME allowlist (png, jpeg, gif, webp, apng); `DELETE …/avatar` clears it and is a no-op **success** when there was none. Both answer the credential (`avatar_url` absolute, `null` after a delete) and neither bounces the session — an avatar is read when a peer asks. Measured the hard way: grappa wipes tags with `exiftool -all=` and copies back only `Orientation`/`ICC_Profile`, so an image with **neither** makes exiftool exit 1 and the request answer `422 metadata_strip_failed` — a metadata-free picture cannot be uploaded at all | `tests/live_avatar.rs`: a 1×1 PNG built byte by byte with a real `eXIf` Orientation (CRCs computed) was stored and answered an absolute URL, the DELETE answered `null`, a second DELETE was still a success | `rest::avatar_put`/`avatar_delete`, the `avatar` door in both shells, `avatar.ts` (data-URL split + the server’s image allowlist), settings ▸ Connessione ▸ Avatar | `live_avatar.rs`, `avatar.test.ts` |
| a **peer's** avatar is a different route with a different reach: `GET /networks/:id/peer_avatar/:slug` answers the **bytes** with the stored `content-type`, `x-content-type-options: nosniff` and `cache-control: private, max-age=3600`, and it is behind the account — unlike the public `/uploads/:slug` shape. The route is what `whois_bundle.avatar_url` carries (nullable: «not cached yet» is a value) and what `whois_avatar_ready` patches an open card with; both spell the network as an **id**, not a slug. Measured on the local instance: an uncached slug is `404 not_found`, and the same route with no bearer is `401 unauthorized` | `tests/live_avatar.rs` (the peer half), against the local grappa (§2) | `rest::peer_avatar` → `PeerAvatar {mime, data_b64}` (bytes as base64 so the two shells hand a webview one shape), the `peer_avatar` door in both shells, `api.ts::peerAvatar`, `avatars.ts::dataUrlOf`/`avatarKey`; `Avatar.tsx` draws the photo in place of the monogram, and a route is fetched once and forgotten on a miss so a later `whois_avatar_ready` can answer | `avatars.test.ts`, `live_avatar.rs` |
| five user-topic frames that describe a **link** rather than a window, each with the shape the wire module gives it: `connection_state_changed` = `{network_id, network_slug, from, to, reason, at, network: {slug, nick, connection_state, connection_state_reason, connection_state_changed_at, recoverable}}` — the state is `to`, and the nested row is the one `GET /networks` would answer with; `connection_progress` = `{network, state: "connecting" \| "connected"}` and carries **no** state (it is a badge); `network_attached` / `network_detached` = `{network_id, network_slug}` and explicitly no state, because a detach is not a transition; `channels_changed` = `{kind}` **alone**. The first two are folded, the last three make the client re-read `/boot` and `/me` | read from `lib/grappa/networks/wire.ex` (`connection_state_changed_event/5`, `network_attached_event/1`, `keep_nick_changed_event/1`) and from the protocol document, which says to re-read those two surfaces; not measured on a socket — nothing on this box parks or accretes a network while a tab is open | `live.ts` folds all five (`Applied.networkState` / `.progress` / `.networksChanged` / `.keepNick`), `App.tsx` turns the two state doors into the dot on the network tab (`Sidebar.tsx`) and calls `resync()` for the other three | `netState.test.ts` |
| `away` is `{action: "set"｜"unset", network: (slug), reason}` — alone among the verbs, the payload names the network the way a REST path does — and `set` needs a `reason` string while `unset` must not carry the key. The confirmation is `away_confirmed {network (slug), state: present｜away}`, an event and not a numeric reply, so a client that says «sei assente» is repeating the server. Errors: `not_explicit` when unsetting a session that is not away, and `network_not_found` for a slug the account does not hold | `tests/live_away.rs`: set with a reason answered `away`, unset answered `present`, both naming the slug | `command.rs::Away`, `slash.ts` (`/away motivo`, `/back`), `live.ts` (row in `$server`), the slug injected by the verb door (`App.tsx::onVerb`) | `live_away.rs`, `slash.test.ts`, `live.test.ts`, `command::tests` |
| `channel_modes_changed` rides the **channel** topic and names the network by **slug** — the two exceptions in one event — and carries `{network, channel, modes: {modes: [letters], params: {letter: value|null}}}`. The same shape is the `324` snapshot after a JOIN and every later change, so «what the channel is» and «what it became» are one event; an empty letter list is a real answer (a modeless channel) and `params` only holds the letters that carry a value | `tests/live_channel_modes.rs`: `#tazzina` replayed `[t, n, C]` with empty params on the channel-topic join; `tests/live_mode.rs`: `+m` came back as `[m, t, n, C]`, `-m` as `[t, n, C]` | `types.ts::GrappaWindow.channelModes`, `live.ts` (fold, by slug and case-folded name), `mode.ts` (rows + the delta line), `ModeDialog.tsx` | `live_channel_modes.rs`, `live_mode.rs`, `mode.test.ts`, `live.test.ts` |
| `links` is `{network_id}` plus an **optional** `{mask}` — the RFC spelling, and the mask names a SERVER, not a channel. The answer is ONE ephemeral `links_bundle` — `{network (slug), mask (null when none was asked), entries: [{server, linked_to, hopcount, description}]}` — emitted on `365`, with the entries in the ircd's own order (a topology is a set of nodes). `server` is the only non-nullable field; a null `linked_to`/`hopcount`/`description` is «the 365 row did not carry it», which the client draws as `—`, never as zero | `tests/live_links.rs` on the local Ergo: the verb was **accepted** (`phx_reply status: ok`) and no 364/365 followed, because Ergo answers `LINKS` to operators only — recorded instead of papered over, and the test validates the bundle whenever a deployment's ircd does answer | `command.rs::Links`, `slash.ts` (`/links [mask]`), `live.ts` (one row per node in `$server`) | `live_links.rs`, `slash.test.ts`, `live.test.ts`, `command::tests` |
| `isupport_changed` is the 005 table as **typed facts** on the user topic, not a bag of tokens: `chanmodes_a`/`_b`/`_c`/`_d` as letter lists (A always takes a parameter, B always, C when setting, D never), `prefix` as a letter→sigil map **plus** `prefix_order` with the same letters highest rank first (a JSON map has no order, so rank is a second projection and cannot be recovered from the table beside it), `chantypes`, `list_modes_queryable`, `maxlist`, `nicklen`/`channellen`/`topiclen` (`null` = not advertised, which every reader must read as «do not enforce»), `casemapping`, `network`, `frame_budget_base` | `tests/live_isupport.rs`: the local Ergo answered `prefix {q:~, a:&, o:@, h:%, v:+}` over `["q","a","o","h","v"]`, `list_modes_queryable ["I","b","e"]`, `frame_budget_base 393` — pushed on the **user**-topic join, once per network | `isupport.ts::foldIsupport`, `live.ts` (the table lands on every window of the network the frame names), `ranksOf` in `prefixOf`/`membersFrom`/`NamesDialog` | `live_isupport.rs`, `isupport.test.ts`, `live.test.ts` |
| the vhost view is `GET/PUT /me/settings/vhost` with `{available: [{address, in_pool, granted, name}], selection}` — **one view for the whole identity**, not per network — and the `PUT` body is `{selection: [address, …]}` whose order is the order the server tries; an address outside the allowed set is a `403 forbidden_vhost` | `tests/live_vhost.rs`: reads, writes a selection, reads it back and restores the original | `rest::VhostView`/`VhostOption`, `vhost`/`vhost_set` in both shells, `VhostList.tsx` | `live_vhost.rs` |
| the alias map is `GET/PUT /me/settings/aliases` with `{aliases: {name: expansion}}`, **one map for the whole identity**: the `PUT` replaces it (an empty map clears every alias, hence the `aliases` wrapper), and the server only normalises the shape (lower-cased name, trimmed expansion, a count cap). Expanding is the **client's** job, and tazzina does it in `alias.ts` with cicchetto's grammar: `$1`…`$9`, `$N-`, `$*`, the rest appended when there is no placeholder, depth cap 5, a cycle named in the error | `tests/live_aliases.rs`: an upper-case name and a padded expansion come back as `w` → `whois`, stored and not merely echoed | `rest::AliasMap`, `aliases`/`aliases_save` in both shells, `alias.ts`, `AliasList.tsx`, the expansion in `App.tsx::onSend` | `live_aliases.rs`, `alias.test.ts` |
| the composer's history is the client's alone (`drafts.ts`): fifty lines per window, no immediate duplicate, up and down walk it only from the edge of the draft, and stepping past the newest returns the unsent draft | `drafts.test.ts` — the walk, the cap, the duplicate rule and the empty history | `drafts.ts`, `ChatPane.tsx` | `drafts.test.ts` |
| a reply has **no field on the wire**: it is the text `<nick> what they said << ` followed by the answer, so the shape is the client's, taken from `replyQuote.ts`/`quotableBody.ts` — body cut at 100 **code points** with `...` added past them, the `<nick> ` head outside the count, `null` for a system row, and a second reply appending instead of repeating the marker | `quote.test.ts` — head, tail, the cap in code points (an emoji per character), the two refusals, append and shed | `quote.ts`, the reply action in `ChatPane.tsx` | `quote.test.ts` |
| a row's menu is the client's alone (`messageMenu.ts` + `MessageMenu.tsx`): right-click opens «Copia la riga» / «Seleziona il testo», and what is copied is `nick: body` (the attachment's name when there are no words, the sentence alone for a system row), never the drawn row | `messageMenu.test.ts` — the three row shapes and the block join | `messageMenu.ts`, `MessageMenu.tsx`, the `onContextMenu` on a row in `MessageList.tsx` | `messageMenu.test.ts` |
| the mIRC codes **do** arrive in bodies, and the parser is `mirc.ts`: `\x02`/`\x1d`/`\x1f`/`\x1e`/`\x11`/`\x16` toggle, `\x0f` resets, `\x03[fg[,bg]]` reads the 99-colour palette (`99` = default, no digits = both back), `\x04[rrggbb[,rrggbb]]` reads hex and refuses a partial one, `\x01` stays text. Colours resolve to `#rrggbb` here, so `RichText.tsx` never learns the palette; `mircPlainText` feeds the clipboard and the quote | `mirc.test.ts` — the toggles, the independent attributes, reset, palette and `99`, background after the comma, hex and its refusal, CTCP left alone, no empty run; the palette is 99 resolved colours | `mirc.ts`, `RichText.tsx`, `Display.format` in `settings.ts`, the preference in `preferences.ts` | `mirc.test.ts`, `quote.test.ts`, `messageMenu.test.ts`, `settings.test.ts` |
| the roster needs no request: grappa keeps it live (`members_seeded` on 366, then one event per join/part/quit/mode), so the NAMES dialog is a **view** of `window.members` — grouped by prefix in `RANKS` order, alphabetical and case-insensitive inside a group, with a search whose leading `@`/`%`/`+`/`&`/`~` means the rank | `names.test.ts` — the rank order, the case-insensitive sort, the dropped duplicate and empty nick, the rank-aware search | `names.ts`, `NamesDialog.tsx`, the head menu's «Chi c'è» | `names.test.ts` |
| a TOTP login is **two requests**: `POST /auth/login` answers **202** `{"two_factor_required": true, "challenge_token": "…"}` — no `error` field — and `POST /auth/totp/verify {"challenge_token": …, "code": …}` answers 200 `{token, subject}`. A wrong code is 401 `invalid_two_factor` **and burns the challenge** (a retry needs a fresh login), and the challenge is bound to the `x-grappa-client-id` of the login that asked: a verify under a different id answers 401 even with the right code | the local grappa with TOTP enrolled on the harness account (`POST /me/totp/enrollment` + `…/enrollment/confirm`, removed again with `DELETE /me/totp` so plain logins keep working); a relay that minted a fresh client id per request could never verify its own challenge | `rest::login_step` / `rest::totp_verify`, `rest::installation_id` (one id per shell process), the door's code step (`Onboarding.tsx`) | `rest::tests::a_202_two_factor_body_is_a_challenge_not_a_refusal`, `doorError.test.ts` |
| the passkey login half is **reachable**, and its refusals are indistinguishable: `POST /auth/passkeys/options` answers `401 invalid_credentials` for a nick that exists with a password *and* for one that does not exist (the same atom `begin_passwordless/2` folds every `with` failure into), so the door is not an oracle for who has a passkey; `POST /auth/passkeys/recover` with a wrong code is `401 invalid_two_factor`. The ceremony shapes are grappa's own snake_case, not W3C camelCase: options `{challenge_id, public_key: {challenge, rp_id, timeout, user_verification, allow_credentials?}}`, assertion `{challenge_id, raw_id, authenticator_data, client_data_json, signature, user_handle}`, base64url throughout (`lib/grappa/accounts/webauthn.ex`, `authenticate/3` + `verify_assertion/3`) | the local grappa, three calls against the `/auth` scope (`router.ex` 280–283); the shapes read off `webauthn.ex` before writing a line, then confirmed by the door answering them | `rest::passkey_options`/`passkey_verify`/`passkey_second_factor`/`passkey_recover`, `ui/src/passkeys.ts` | `tests/live_passkey.rs` (3), `rest::tests::a_202_two_factor_body_is_a_challenge_not_a_refusal`, `passkeys.test.ts` (18) |
| a passkey assertion missing **`challenge_id`** is a `500`, not a refusal: body `{"errors":{"detail":"Internal Server Error"}}`, no `error` field. `WebAuthnChallengeStore.take/2` is guarded `when is_binary(id)`, so `nil` has no clause and the raise escapes to the fallback; the *same* call with an unissued but string `challenge_id` is a clean `401 invalid_two_factor` | the local grappa: one call with a string id nobody issued, one with the field removed — same endpoint, one digit of difference | `passkeys.ts` always carries the id it was minted with; `api.ts::passkeyVerify`'s doc; the door's copy never blames the reader's device alone | `tests/live_passkey.rs::a_verify_with_no_ceremony_behind_it_is_refused_not_a_crash` |
| a theme is written **whole or not at all**: `POST /themes` / `PATCH /themes/:id` take `{name, payload}` and the payload is `Grappa.Themes.TokenModel.sanitize/1`'s canonical model — `colors` with **every one of the 27 keys** (`bg`, `bg_alt`, `fg`, `accent`, `muted`, `border`, `mention`, `mode_op`, `mode_halfop`, `mode_voiced`, `mode_plain`, `nick_0…15`), `font_family` from the eight-family allowlist, `background` with an always-required `opacity` and at most **one** of `image_id`/`builtin` plus `size`. A missing key is a **`422 validation_failed`** that does not name the field, a hex is normalised on the way in (`#ABC` → `#aabbcc`), an absent `size` defaults to `cover`, and `PATCH` is not partial: it resends all of it. `POST /themes/background` answers `{image_id}` from either a `file` or a `url` the **server** fetches | the local grappa: a whole payload created (`201`, id 54), a rename plus one colour patched, the row deleted; then one colour removed, and separately a family outside the allowlist, each refused with the same `422 validation_failed` | `rest::theme_create`/`theme_update`/`theme_background_url`/`theme_background_b64`/`theme_backgrounds`, `tazzina-doors::theme_model` (the 27 keys, the hex check, `sanitize`), the `theme` door's `create`/`update`/`background*` kinds | `tests/live_theme_editor.rs` (2), `themeDraft.test.ts` (17) |
| the consent table of an encrypted chat (`CLIENT_PROTOCOL.md` §4i) is five rows deep and one of them is a fiction: `incoming`, `outgoing`, `accepted`, `refused` and `expired`, where **`expired` is derived, never stored** — no timer fires, an `incoming` past its deadline is not listed at all, and grappa withdraws it within the hour. `payload` is the peer's opaque string and `null` on your own asking; `expires_at` is 24 h on a pending request and `null` on an answer, which waits for a dismissal. The body is checked **before** the id: an accept whose `from` is not a did is `400 bad_request` even on an id that does not exist, while a dismissal and a bodiless refuse reach the id and answer `404 not_found`; a `target` with a CR/LF is `400 invalid_line`; an unknown network is `404 not_found` | the local grappa: the table (empty, `0 request(s)`), then four refused calls — a bad `from`, a hostile target, a stranger id on accept, and the same id on dismiss and on a bodiless refuse | `rest::e2e_requests`/`e2e_request_ask`/`accept`/`refuse`/`dismiss` and the `delete_json` helper (a DELETE that may carry a body: a live dismissal is a CANCEL), `ui/src/e2eRequests.ts` (the derived `expired` and which action a state allows) | `tests/live_e2e_requests.rs` (4), `e2eRequests.test.ts` (18) |
| a consent frame is a **notification, not state**: `e2e_request` carries `{kind, network, request}` and `e2e_request_gone` carries `{kind, network, id}`, and neither is replayed — the table is `GET` on every (re)connect. Nothing in a single frame lets a client rebuild the table (the five states include the derived `expired`, and an answer has no deadline), so the fold carries the id that moved and the pane re-reads | the document's own §4i wording, then the frame shapes read off `CLIENT_PROTOCOL.md`; the fold's three cases are unit-tested against the two payload shapes | `live.ts` → `Applied.e2eRequest`, `App.tsx`'s counter, `E2eRequestsPane`'s `reloadKey` | `live.test.ts` (the `the consent table, pushed` cases) |
| a body's **verb follows the body**, and the device **is** the Olm account: a session that has not received anything yet keeps producing **pre-key** bodies however many lines the sender writes, so the label is read off `OlmMessage` and never assumed — a pre-key body labelled `msg` is one the peer cannot decode (`não é uma MSG`). The id block's `ed25519` is the account's own identity and S1 is signed by it (`Account::sign`), which is how the reference client builds it out of `session.account`; a second Ed25519 keypair for the device publishes a block nothing verifies, and grappa cannot catch it because **it verifies exactly one signature, the list's**. And `create_inbound_session` **consumes** a one-time key, so a repeated delivery must find the session it already made — the pre-key's `session_id()` names it, and `decrypt` accepts a pre-key message on an existing session | a defect measured twice: the status' own `seal_on` labelled a pre-key body `msg` and the peer answered `não é uma MSG`, and `verify_id` refused the block `id_block` produced. Then the live engine test: a copy sealed over a claimed bundle came back decrypted from B's inbox, acked, and the queue emptied | `e2e::verb_of`/`prekey_session_id`/`open_again`, `e2e_engine::Engine`, `rest::E2eMessage`'s `from_did`/`to_did`/`own` | `e2e_engine`'s nine unit cases, `tests/live_e2e_engine.rs` |
| `keyreq` is the **client's** verb and `keys` is the server's, and a client that gets that backwards is refused: the sendable set is `[:keyreq, :pkmsg, :msg, :nack]`, grappa answers an inbound `keyreq` itself by minting a `KEYS` from the bundle it hosts (`KEYREQ is never delivered: grappa answers it itself`), and a `POST …/e2e/messages` with `verb: "keys"` is `400 bad_request`. There is **no `listreq` frame** anywhere on the wire: the only `listreq` in the document is a verb **inside** the encrypted payload, and the server's side of the list is the REST `PUT|GET …/e2e/list`. The send is `POST /networks/:network_id/e2e/messages {target, verb, from, to, payload, priority?, expires_at?}` → `202 {msgid}`, and every refusal is silent to the peer, who asks again later | the route table read off grappa's router rather than the document, then the two comments that name the rule (`session.ex`'s `@e2e_send_verbs`, `server.ex`'s delivery clause), and the shapes from the wire serialisers | this is what the engine's send path may and may not do; `docs/PARITY.md` §1 no longer claims a `listreq` to answer | — |
| the traffic **around** an encrypted message is three frames, and none of them carries one: `e2e_incoming {kind, network, from, from_did, to, msgid}` is announced on the **first line** of a `pkmsg`/`msg` that spans more than one — it says a `msgid` will arrive and nothing about what it says, is **not replayed**, and is closed by the `e2e_message` carrying the same `from_did` + `msgid` (a `msgid` is unique **per sender**, not per network) or by a `_lost`; `to` is `*` when the message is for every listed device. `e2e_incoming_lost {kind, network, from_did, to, msgid}` withdraws that announcement and has **no `from`**: grappa no longer holds the nick's spelling once the message is gone. `e2e_send_dropped {kind, network, target, msgid, reason}` is the only word about a `202` that then fell, with `reason` one of `late`, `send_failed`, `session_ended`, and it correlates by the `msgid` the send answered with — it may even overtake that `202` | `CLIENT_PROTOCOL.md` §4f/§4l, then grappa's side of each shape: the announcement is emitted from the fragmenting writer and never from the replay, and the drop names the send's `msgid` because that is the only handle a client holds | `crates/tazzina-core/src/event.rs` (`HANDLED`), `live.ts` → `Applied.e2eArriving`/`e2eLost`/`e2eWhole`, `ui/src/e2eTraffic.ts`, `ChatPane`'s network subtitle | `e2eTraffic.test.ts` (twelve cases: the three shapes, the key a repeat and a loss share, the reasons in Italian) |
| a list of masks is removed **one letter at a time**: `unban` is `MODE #chan -b <mask>` and nothing else (`grappa_channel.ex`, the `"unban"` clause), while `banlist` queries **any** type-A letter the network published in its 005 (`"banlist"`, with `mode` optional and defaulting to `b` since #1251). So a `b` mask is lifted through the verb and an `e`/`I`/`q` mask only through `MODE #chan -<letter> <mask>` — the client writes the mode out rather than inventing a verb for it | read off the channel's two clauses, then the answer shape (`{channel, mode, entries}`) confirmed in `live.ts`'s fold and in the per-mask `$server` rows | `ui/src/banlist.ts::removalOf`, `BanRow` in `MessageList.tsx`, the line running through the composer (`onSend`) | `banlist.test.ts` (9) |
| `session_identity_changed` is `{kind, network_id, account, identified}`, pushed at the user-topic join: `account` is **present and may be `null`** («this nick carries no Services account», a different fact from `identified: false`), and `identified` is the boolean the server reads as its gate rather than the presence of a `+r` | the local grappa: `tests/live_identity.rs` catches the frame at the join (`{"account":null,"identified":false,"network_id":1}` — the harness account has no Services account) | `event::HANDLED`, `live.ts` → `Applied.identity`, `App.tsx` → `ChatPane`'s `$server` header, the CLI's summary | `live_identity.rs`, `live.test.ts` (3), the CLI's `the_nickserv_verdict_reads_as_one_line` |
| `visibility` and `client_closing` are the two verbs in the vocabulary that name **no network**: they ride the user topic and are keyed by the socket's transport pid, so they are the only ones a client can send before `/boot` answers. `visibility {visible: bool}` answers `{:ok, %{}}` and refuses a non-boolean with `invalid_payload`; `client_closing` (any payload) is `{:noreply, socket}` — no reply at all, and the socket stays usable | the local grappa: `tests/live_presence.rs` sends both states, then a string `visible` (refused `invalid_payload`), then the closing hint followed by a verb that answers — which is what proves the silence is the contract and not a dead socket | `command::Command::Visibility`/`ClientClosing` (`from_json` reads them **before** the `network` requirement, and `network()` answers `None`), `ui/src/presence.ts`, `App.tsx`'s two listeners, the CLI's `visibility [--hidden]` and `closing` | `live_presence.rs`, `presence.test.ts` (3), `command::tests` |
| `presence_error` is `{kind, network_id, reason: :list_full, detail}` and its `reason` is a **closed set with one member** (`session_wire.ex::presence_error/3` guards `reason == :list_full`). It is pushed when the network's watch list is at `Grappa.Notify.max_entries/0`, and the *same* cap answers the REST add with a `422 list_full` (`fallback.ex`), so the frame is the word for a list filled from another device rather than for the click that just happened | read off `session_wire.ex`'s typedoc + the builder's guard and `fallback.ex`'s 422 mapping; not measured on a socket — filling the cap on purpose would leave a hundred nicks on the harness account | `event::HANDLED`, `live.ts` → `Applied.presenceError`, `App.tsx` → `Watchlist`'s per-network line | `live.test.ts` (2), `watch.test.ts` |
| the server says what it keeps, in one block: `GET /api/server-settings` → `{http_host_aliases, upload: {global_cap_bytes, image/document/audio/video per-file caps, per_user_cap_bytes, per_visitor_cap_bytes, video_max_duration_seconds, active_host}, auto_away: {default_debounce_seconds}}`, and `server_settings_changed` pushes the same block. The caps are the operator's **round decimals** (10 485 760 = «10 MB»), which is why a client prints them on the decimal ladder and not as MiB. `bundle_hash` (`{hash, version}`) arrives unprompted on the user-topic join | the local grappa: `tests/live_server_facts.rs` reads the block and catches the push (`1.7.0`, `mt4l20Fs`) | `rest::server_settings` + both shells' `server_settings` door, `ui/src/serverFacts.ts`, `live.ts` → `Applied.serverFacts`/`Applied.bundle`, `ServerSettings.tsx` | `live_server_facts.rs`, `serverFacts.test.ts` (9), `live.test.ts` (3) |
| a message to a nick nobody holds is **stored first, refused later**: `POST …/channels/:nick/messages` answers `201` with the row, and the ircd's 401 comes back as `{kind: "no_such_nick", network: <slug>, nick}` on the user topic (§4j, v54). The server *also* keeps the 401 as a `notice` row in the open query, so the push is the word for a client-side conversation only — the encrypted one is the case it exists for | the local grappa: `tests/live_no_such_nick.rs` posts to `nessuno-cosi` and catches the frame; the shape read off `session_wire.ex`'s typedoc first | `event::HANDLED`, `live.ts` → `Applied.noSuchNick`, `App.tsx`'s row (the conversation, else `$server`) | `live_no_such_nick.rs`, `live.test.ts` (2) |
| `query_windows_list` is the **whole set of conversations**, not a delta — pushed at every user-topic join and after every open or close — so a window it does not carry was closed somewhere, and the map's key set is the network list of who has one | the local grappa, through a scratch socket: `{}` at join, then one entry per `open_query_window` (the same measurement as the row above), read as the whole list | `live.ts`'s fold: `closed` for a window it lost, reopened for one it carries again | `live.test.ts` (4 more) |
| a `/LIST` scan is a **background job**: `POST /networks/:slug/directory/refresh` takes no body and answers `202 {}` — the empty object is the whole reply — while `GET …/directory` answers the snapshot with `status` (a word: `fresh` here), `total`, `entries` and `captured_at`, and the stamp moves when the scan runs, not when it is asked for. The three `directory_*` pushes are its report, on the user topic, named by slug: `progress {count}`, `complete {total}`, `failed {reason}` | the local grappa: the crawl first, then `tests/live_directory.rs`, which reads `captured_at`, asks for a refresh and waits for the stamp to move (`22:12:45Z` → `22:16:10Z`) | `rest::directory_refresh`, `ui/src/directoryScan.ts::scanOf`, `live.ts` → `Applied.directory`, `DirectoryDialog`'s footer line | `live_directory.rs`, `directoryScan.test.ts` (5), `live.test.ts` (3) |
| `invite` is `{network_id, channel, nick}` on the **user** topic (RFC 2812 spells it `INVITE nick #chan`, and the payload names the two the other way round), and the 341 behind it comes back as `{kind: "invite_ack", network: <slug>, channel, peer}` — also on the user topic, so a client listening only to channel topics never hears it. A nick the ircd does not hold is answered `{:reply, :ok}` with **no** ack at all: the verb's reply says the line was taken, never that the invite landed | `tests/live_invite.rs` against the local grappa (1.7.0, protocol 68), once with a second nick on the private bridge and once with a nick nobody held | `command::Command::Invite`, `event::HANDLED`, `live.ts` → `Applied.inviteAck`, `App.tsx` | `live_invite.rs`, `event::tests`, `live.test.ts` (3), `slash.test.ts` (3) |
| a channel's mode set arrives on the **channel** topic and is named by **slug** — the two exceptions in one event — carrying `{modes: [letters], params: {letter: value}}`. An **empty letter list is a real answer** (a modeless channel) and is not «the server has not answered yet»; `/boot` carries no mode set at all, so a window shows one only after the topic is joined. `params` can hold the channel **key** (`+k`), which is why the header strip draws letters and never values | read off the `channel_modes_changed` row of `CLIENT_PROTOCOL.md` §6 and the fold in `live.ts`; `/boot` checked for a `channel_modes` field and has none | `live.ts`'s fold into `window.channelModes`, `ui/src/modeStrip.ts` (letters, duplicates, values kept out), the strip in `ChatPane.tsx` | `modeStrip.test.ts` (9), `live.test.ts` |
| `channel_created` is the 329 for a window, on the **channel** topic and named by **slug**, carrying `{kind, network: <slug>, channel, created_at: <ISO 8601 UTC>}` (`session_wire.ex::channel_created/3` formats a `DateTime`, so the string ends in `Z`). The day therefore comes **off the string**: re-rendering that instant in the reader's zone moves a channel made at 23:30 UTC to the next day, and a client that used `toLocaleDateString` would show a date the server never said | the payload read off the wire module, then the fold exercised in four cases (the frame lands, a case change is not a second window, a frame with no date is dropped, a window nobody holds is not created) | `live.ts`'s fold into `window.channelCreatedAt`, `ui/src/channelCreated.ts::createdDay`, the header line in `ChatPane.tsx` | `channelCreated.test.ts` (4), `live.test.ts` |
| four user-topic pushes carry a setting, and the **key is always present with `null` as a meaning** (`CLIENT_PROTOCOL.md` §4d/§4d-bis): `{"kind": "auto_away_reason_changed", "auto_away_reason": null}`, the same for `quit_part_reason_changed` and `away_nick_suffix_changed`, and `auto_away_debounce_changed` whose `auto_away_debounce_seconds` is three states in one scalar — `null` no preference, `0` auto-away off (`user_settings/wire.ex` sends `0` for the stored `:disabled`), `N` seconds. A client that read a missing key as a clear, or coalesced `null` into its last value, would show a setting the server never uses | the shapes read off `user_settings/wire.ex` (`auto_away_debounce_changed/1` and the three typedocs), then folded in four unit cases plus four in `live.test.ts` | `live.ts` → `Applied.settingsPush`, `ui/src/settingsPush.ts::pushOf` (presence-checked, type-checked), `ServerSettings`'s effect, the note beside the away-suffix field | `settingsPush.test.ts` (5), `live.test.ts` |
| the shell is **not** where the memory is: a `target/debug` build sits at **~166 MB** of PSS with the door on screen and ~330 MB after a login (guscio 91, `WebKitWebProcess` 217, rete 19), against Firefox's 667 MB on the same account. **`WEBKIT_DISABLE_COMPOSITING_MODE=1` is not a lever**: 162 MB against 166 MB, noise. **The release profile is not one either**: `thin` LTO, one codegen unit and `strip` (`src-tauri/Cargo.toml`) take the file from **322 MB to 15.6 MB**, and the door still sits at **160 MB** against the debug build's 164 MB — the symbols live on the disk, not in RAM | two throwaway instances of the same binary, 8 s each, PSS of the whole tree from `/proc/<pid>/smaps_rollup`; the release half is the same run on `target/release/tazzina` (§9) | `crates/tazzina-core/src/thread.rs` — the scrollback is the only thing we control that grows, and since `7dc3135` its ceiling is Rust's (`Applied.trimmed` names what went); the one other thing the shell kept past its rows was the peer-avatar cache, pruned on the routes the drawn rows still name (`ui/src/avatars.ts::pruneAvatars`) and, from the same round, `local`, capped per window on the rows that can be asked for again (`ui/src/thread.ts::capLocal`) | `thread.test.ts`, `avatars.test.ts` |

Event kinds seen on a live socket that the UI does *not* classify yet, in case they matter later:
`bundle_hash`, `server_settings_changed`,
`isupport_changed`, `notify_list`, `members_seeded`, `read_cursor_set`,
`window_counts`, `joined`, `channel_modes_changed`, `message`.
| the server's whole event vocabulary is **68 kinds**, and `parted` is not one of them: an own-PART archives a window by **removing** it from the window-state map, so absence is the signal and the `:part` row beside it is the feed line. `CLIENT_PROTOCOL.md` §9 lists them (issue 2260, held by a CI gate: a kind emitted with no row fails their build) and §9a says «there is no `kind: "parted"` and there never was» — issue 2260 had taken it from a regex over the server's own comments | read in `vjt/grappa-irc`, `docs/CLIENT_PROTOCOL.md` §9 + §9a (fetched 2026-12-02); the arm that folded `parted`/`closed` was drawn from the old TypeScript fold and is gone | `state::apply`; the list is `state::tests::INVENTORY` | `state::tests::every_kind_the_protocol_document_lists_is_named_by_the_fold`, `state::tests::a_part_is_not_a_frame_and_this_fold_does_not_imagine_one` |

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
6. **Display choices are local, and applied on the spot.** Order, shape and density of the
   conversation list and the size of the text live in `localStorage` (`tazzina.display`), not in
   grappa's `display_prefs`: they are how *this* screen is read, and a settings panel with a Save
   button asks a question the radio group already answered. The order sorts on `lastAt` (the row's
   `server_time`), never on the printed `HH:MM` — 23:59 yesterday is not after 00:05 today. The
   density and the text size are two attributes on `<html>` (`data-density`, `data-type`), and the
   numbers they select — three row heights, three type scales — live only in `tokens.css`: no
   component knows a pixel. The type scale has no step below 1, because 11px of `--text-tertiary`
   is already the floor of what passes AA on these surfaces.
7. **Pure logic lives in testable modules**: `boot.ts` (`/boot` → conversations), `layout.ts`
   (column clamps), `members.ts` (rank order). No `sort` or clamp arithmetic inline in components.
8. **Nothing is invented.** No fake unread counters, no delivery ticks, no "typing…". IRC has none
   of that, and the two places where the UI could have lied (badges, receipts) say nothing instead.
9. **Six palettes, three skins, two axes.** `data-scheme` (light/dark) and `data-skin`
   (`classic`/`irssi`/`macos`) are derived from one persisted id by `theme.ts`, and components read
   tokens only — so a skin can change the grammar (radii, selection fill, pill composer) without a
   colour being written twice. The picker's swatches are real: they carry the same three attributes,
   which is why a preview cannot go stale.
10. **The log skin forced one component to be honest.** A bubble-shaped skin names the first row of
   a run; irssi names every row. Rather than fork `Row`, the author span is *always* rendered and the
   stylesheet decides who shows it (`.row-line:not(.is-grouped):not(.is-own) .bubble-author`), which
   leaves the bubble skins byte-identical and gives the log skin its `<nick>` on every line.
11. **A popover is opaque.** `--popover` is a fifth surface, defined per palette exactly because the
   other four are translucent in the macOS skins. See bug 7.
12. **A WHOIS is a row, not a panel.** The answer is drawn in the thread where the question was
   asked, as a card the scrollback keeps: a whois is something you scroll back to, and a panel
   that closes has to be asked again. The same answer is where the host for `banhost`/`kickban`
   comes from, which is why those rows are grey until one has arrived — the reference client
   resolves a USERHOST on click, we take what the screen already knows.
13. **The door opens on nick and password.** Every account has one; a per-client token is created by
   hand from a browser and cannot administer. The token is still one click away, and `?lang=`/the
   language pill sit on the same screen for the same reason: the first screen is where a reader who
   cannot use the app fixes that.

14. **A reconnect is the cold boot's two questions, not a fan-out.** When the socket comes
    back, the session asks `/boot` and `/me` — the same two requests as a cold boot, so §10's
    rule holds across a drop too — and `resync.ts::mergeBoot` folds the answer into the room on
    screen: windows keep their counters, their members and their `state`, rows the thread
    already drew stay where they were read, and a window `/boot` no longer lists is left alone
    because leaving is a row the thread already carries (`thread.ts::markLeft`). `lastAt` moves
    forward or not at all: a stale answer must not age a window that kept talking. Both
    transports report the return —
    `openWebSocket` on its second `open`, the Tauri shell with a `{"type":"reopened"}` line
    the supervisor sends after a re-dial — so one rule holds in the dev shell and in the app.

15. **A scrollback is a cache, and it has a ceiling: 400 rows per window.** The archive is
    grappa's, not ours — `?before=` fetches the page in front of the oldest row still held, so
    nothing is lost that the reader cannot ask for again. Without a ceiling every window the
    reader ever opened kept every page the session ever fetched, for days, and the bill was
    paid by the web process. `thread.ts::trimThread` counts per window (a room of twenty
    quiet channels is not one channel of 8000 rows), returns the **same array** when no window
    is over, and `App` runs it in an effect on `room.messages` so React bails out and the cost
    is one pass of counting per commit. The ceiling is on `Message`s, not on the DOM: the
    `<div>` per row still exists for all 400, which is why virtualising `MessageList` is the
    next step if 400 turns out to be too small to read.

16. **Every network keeps a window of its own, and it is where the server's rows land.** A row
    announced with no `channel` — the pre-join notices, `server_event` — used to be dropped in
    `live.ts::applyRow` (`if (!row?.channel) return untouched(…)`), so the one voice that
    explains why a connection is not working had nowhere to be read. `conversationsFromBoot`
    now pushes one window per network with **the name the wire uses**: `$server`
    (`SERVER_WINDOW`, `id` `${slug}/$server`, `kind: 'server'`). Not the slug — an earlier cut
    named it after the network, and everything the shell subscribes to under `$server`
    (`live.ts` looks it up by that name for `server_reply`, `mentions_bundle`, `away_confirmed`
    and the digests, and `src-tauri/src/lib.rs` joins that topic) landed nowhere. `applyRow`
    routes the channel-less row into it, and it is *not* a row in the list: the network
    heading's name is its door (a button), next to the glyph that opens the channel directory —
    two doors, two jobs. It has no cursor to write (`writeCursor` returns for it: a read cursor
    on a network is a 404) and no composer (`ChatPane` leaves it out), because a network is not
    a channel. Its thread is filled on open: `/boot` has **no `$server` key at all** (§3), so the
    newest page comes from `history` the way a query window's does, and «carica i precedenti»
    pages back from there. In the tabs layout there is
    no heading, so the window is reachable only from the grouped one — the open end.

17. **The door says its promise at the display step, and says it in a bubble.** `--font-40`
    exists for one line — the tagline, 14ch wide, `line-height` 1.06, tracking -0.035em — and the
    card's heading dropped to 24 in the same breath: two headings at 28 tied, and a page whose
    label and whose promise are the same size has no hierarchy. The two claims below the pitch are
    `<p class="door-bubble">`, one `--bubble-in` and one `--bubble-out` with the thread's own
    corner-and-shadow, instead of a bulleted `<ul>`: same sentences, in the shape they will arrive
    in. In the two log palettes the bubble is not painted at all (§4.9) and the pair degrades to
    two indented lines — what that skin does to every message. The copy is «IRC, sempre connesso.»:
    the bubbles are on the screen, they do not need to be in the sentence.

18. **The settings dialog reads top-down: name, then place, then one block at a
    time.** Its header used to be a 15px title beside a search field that took the whole
    row, so the loudest thing on the screen was a tool and not «dove sono»: the title is
    now 20 and the field a fixed 280 on the right, where a hand looks for controls, with
    the `Esc` keycap still closing. Inside a pane the rhythm is 4/12/20 — a heading and
    its sentence are one thought (4), the control is the answer and stands off it (12),
    blocks are 20 apart — so the hairline under a block sits nearer the block it closes
    than the heading it precedes, which is the difference between a separator and a ruler
    drawn mid-gap. The footer leads with the promise («Le scelte valgono solo sul tuo
    dispositivo») and the count «22 impostazioni» is 11px tertiary at the end: it is
    scope, not a build stamp. «Server» and «Connessione» used to fly the same glyph; the
    second now has `SignalIcon` — the arcs and the dot — because two destinations that
    look identical are a lie the icons tell. And a pane whose *every* block is waiting on
    the same login says it once, above the blocks (`awayKey` in `preferences.ts`, which
    mirrors the dialog's guards): the door opens this screen with no session, and seven
    headings each repeating «si popola quando sei dentro un server» read as seven broken
    features. A pane with one working switch keeps the line under the block that needs it.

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
7. **A popover over a translucent surface is unreadable.** A menu painted with `--surface` in the
   macOS skin showed the rail through it (the avatar, the tab bar) because that token carries alpha
   there. Fix: `--popover`, opaque, one value per palette.
8. **`backdrop-filter` makes a stacking context.** The glass top bar trapped its own dropdown under
   the conversation panel; the fix is `position: relative; z-index: 20` on the bar, not a bigger
   z-index on the menu. And no blur on the side panes at all: the wallpaper behind them is a smooth
   gradient, so the filter cost a composited layer and bought nothing.
9. **A badge is not always a badge.** `.unread` is an `inline-grid` in the bubble skins, so
   wrapping it in `(`/`)` with pseudo-elements stacked the parens as grid rows — three lines of
   layout for one number. Fix: `display: inline` in the log skin.
10. **`flex-basis: auto` on a long line breaks to a new flex line**, so a log line wrapped to column
   zero instead of continuing after the nick. Fix: `flex: 1 1 0` with `min-width: 0`.
11. **Scroll anchoring fights a theme switch.** New bubble metrics leave the thread a few dozen
   pixels short of the bottom, which reads as "the last message is under the composer". Fix: on a
   theme change, re-anchor only if the reader was already at the bottom — and **one frame later**,
   because `App` writes the attribute in its own effect, i.e. after the child's layout effect ran.
12. **The account nick is the subject, not a pointer.** `GET /me` answers the subject itself
   (`{"kind":"user","name":…}`), and `account_from_me` was reading `/subject/nick` — so every verb
   died with "cannot find the account nick" plus a whole `/me` body, while `tail --user` hid it.
   Fix: decode `Subject` first, keep the old pointer as a fallback.
13. **A mode row is a `message` event.** `/op` looked like it did nothing because the summary read
   the event `kind` (`message`) and printed an empty body; the verb is `row.kind`, and the letters
   are in `meta`. Fix: `summary` dispatches on the row's kind.
14. **A mode row with no letters is unreadable.** Rendered as «X ha cambiato i mode», every
   `+v`, `+h` and `+b` in the thread looked identical — the letters are the content. Fix:
   `meta.modes` + `meta.args` are spelled out (`ha impostato +v tazzina`), and the bare sentence
   survives only for a row that really carries no letters.
15. **Driving the door from a script needs real input events.** React never sees `input.value = …`;
   `Input.insertText` through CDP does. Not a product bug, but any future UI test that types must
   go through the same door.
16. **The per-client token is not a session token.** Pasting a session bearer into the door's token
   field answers 401/503 and looks like a broken door; it is grappa refusing a token of the wrong
   kind. A per-client token (created with `POST /me/client-tokens`) logs in with the *account nick*
   as `identifier`.
17. **A Tauri window needs an icon before anything else.** `generate_context!` is a proc macro
   that opens `src-tauri/icons/icon.png` at compile time: with no icons directory the build dies
   with `failed to open icon … (os error 2)`, which reads like a path problem in your code and is
   not. `cargo tauri icon <1024.png>` writes the whole set.
18. **Tauri's hooks do not run in `src-tauri/`.** `beforeDevCommand: npm --prefix ../ui run dev`
   resolved to `/home/kerd/Progetti/ui` and died with ENOENT: the hooks run with the **repository
   root** as cwd. Fixed to `npm --prefix ui run dev`.
19. **A push and the REST call that causes it are spelled differently.** The channel topic
   carries `read_cursor_set`; `read_cursor` is the REST write. Listening for the write's name
   hears nothing, forever, with no error. Same trap one level down: a rename is a message
   `kind` of `nick_change`, and the reducer branched on `nick`.
20. **An empty page is the answer "there is nothing older".** The first channel in a fresh
   deployment starts at id 41 and answers `[]` to `before=41`; a client that keeps offering
   «carica i precedenti» keeps asking a question already answered. Short page = exhausted.
21. **A PART of your own has no user-topic event.** grappa drops the channel from
   `/boot.channels` and sends nothing else: the only signal is your own `part` row on the channel
   topic. A client that waits for a `window_*` event keeps a channel it has left.
   A window you leave is **not** a window any more: `dropWindow` takes it out of the list and its
   rows out of memory, because grappa archives what you leave (`GET …/archive`) and the archive
   pane is where that transcript is read. It used to stay as `state: 'left'` — a row nothing could
   be written to, kept until a cold boot rebuilt the list from `/boot`, which is the same action
   with two outcomes depending on when you looked. The neighbour above it takes the focus
   (`settings.ts::neighbourOf`), never a network window.
   And a window is created only by the five frames that say a channel exists
   (`live.ts::WINDOW_STATES`): `window_counts`, `members_seeded`, `topic_changed` and
   `read_cursor_set` are facts *about* a window, and one arriving for a channel already left
   used to materialise it again out of `blankWindow` — the row that came back with the name and
   0 users after the part.
22. **A read cursor never goes backwards.** `POST …/read-cursor` with an older id answers `200`
   and the *higher* `last_read_message_id` — the server keeps the maximum. Do not read that as
   "the write worked": compare the id it returns with the one you sent.
23. **A reason is a sentence, not a token.** `/kick nick basta   così` was split on whitespace and
   rejoined, so the reason lost its spacing. Fix: the reason is the raw tail after the nick —
   same lesson for `/topic`. Caught by `slash.test.ts`, not in the browser.

24. **A black window is not a broken app.** The Tauri window opened black while the page behind it
    ran perfectly: `localStorage` had `tazzina.theme`, `tazzina.locale` and the pane widths, and
    `WebKitWebProcess` was alive. Cause: WebKitGTK draws through DMABUF since 2.42 and on this
    machine (Intel + NVIDIA Optimus, Wayland, WebKitGTK 2.52) nothing is painted. Fix:
    `WEBKIT_DISABLE_DMABUF_RENDERER=1` **before the webview exists**, set at the top of
    `tazzina_desktop::run()` and only when the environment has no value of its own — `=0` stays a
    way out. Proven by `/proc/<WebKitWebProcess>/environ`, which shows the variable that the parent
    set after exec.

25. **Two transports, one shape — or the UI lies.** The Tauri `send` command returned grappa's row
    bare, while the dev shell's `/dev/send` wraps it as `{"row": …}`. The UI read `reply.row`, found
    nothing, and printed «202 accettato: il server non ha restituito la riga» after every message —
    a send that had worked. Fix: the command answers the same `{"row": …}` (null on a `202`), and
    the message is drawn optimistically anyway (`thread.ts::optimisticRow` + `settle`), because a
    reader looking at the bottom of a thread is not waiting for a receipt that IRC never had.

26. **A read cursor written on click is a cursor written for nothing.** Opening a window fired
    `onRead`, which took `newestId(messages)` from a thread that was still empty — history had not
    answered yet — got `null`, and wrote nothing. Every channel stayed unread forever, and the
    fact that the click also cleared the badge locally made it look like the server had
    forgotten. Fix: `onRead` only records *which* window is being read, and an effect over
    `room.messages` writes `nextCursor` (once per new row, never backwards, never twice) for that
    window; coming back to the app counts as reading it again, and a hidden window counts as
    nothing at all.
27. **A state written when the request resolves lands after the event it should follow.** A join
    marks the window `pending` … in the `.then()` of `POST /channels`. But `window_pending` and
    `joined` arrive on the user topic on their own, a few milliseconds apart, and the request's
    answer came back *after* both: the late `pending` overwrote `joined` and the row read «in
    corso» until a reload. Reported as «il rejoin non funziona». Fix: nothing is written to the
    window by the caller — the wire is the only author of `state`, and the client's own ask is
    already a row in the thread («ho chiesto di entrare in …»). The same class of loss lives one
    level down: `applyLive` reads the windows it is handed, so `withLine` derives the room from
    the state React is about to commit instead of a mirror beside it — otherwise two frames in
    one tick (`joined`, then `members_seeded`) both start from the same array and the second
    undoes the first.

28. **A rejoin that joins instead of leaving first.** «Rientra nel canale» sent `/join #chan`, and a
    JOIN for a channel the session already holds is the `202` above: accepted, and nothing happens.
    Reported as «il rejoin non funziona ancora». Fix: the row sends `/rejoin`, which PARTs and then
    JOINs, each request only after the other answered (`rejoin.ts`); the key is optional because a
    PART takes the channel off autojoin with it (`/rejoin la-chiave`). Two more halves were needed
    for the channel to be *usable* again, not just listed: the relay's topic subscription dies with
    the part, so the rejoin asks for `open` again, and the thread then reads the newest page,
    because a fresh subscription carries only what happens from then on — without it the PART and
    JOIN that did happen left no row to see.

29. **A centring that cannot work because the parent hugs the note.** `.thread-empty` carries
    `margin: auto`, but `.thread` is only as tall as its children and is itself pinned to the
    bottom by `margin-top: auto`: in a 900 px window the note sat at y=759 with 600 px of nothing
    above it, a hair off the composer. Fix: the thread takes the reading area when there are no
    rows (`is-empty` → `flex: 1`, no `margin-top`, `justify-content: center`). The bottom anchor
    is still what a thread with rows needs — see 1.

30. **`⌘` printed on a machine without a command key.** The search chip said `⌘K` and the settings
    tooltip `(⌘,)` everywhere, while the handlers listen for `metaKey || ctrlKey`: a Linux reader
    was told about a key the keyboard does not have. Fix: `keys.ts::modLabel` names the modifier
    the platform actually has (`⌘` on a Mac, `Ctrl+` elsewhere); the locale string takes it as
    `{mod}`.
31. **A deadline honoured by half the screen.** `PROBE_SECONDS` lived only in `checkAddress`,
    so the address line gave up at 8 s while «Connetti» on a dead host spent **30,46 s** with a
    disabled button nobody could stop — and then said «entro 8 secondi». The label was also at
    2,75:1 (light 2,05:1) because `.btn:disabled` halves the opacity of the one action a thumb
    has to hit. Fix: the sign-in builds its own `AbortController` and the same 8 s deadline
    around probe *and* login (`login` now takes a signal; in Tauri the command finishes on its
    own and only the waiting stops), `.door-go:disabled` keeps `opacity: 1` with a drawn
    spinner, and `.door-wait` names the host and carries «annulla». A check still in flight is
    cancelled when the sign-in starts: one wait at a time.
32. **One `401`, two different sentences.** `door.errorRejected` told a reader who typed a
    password that their *token* had been revoked, while the technical detail said
    `invalid_credentials`. Fix: `explain()` takes the credential mode and picks
    `door.errorRejectedPassword` or `door.errorRejectedToken`; `isCredentialRefusal()` marks
    `.field.is-invalid` on the secret and puts the caret back there.
33. **Two centred grid rows that do not fit overlap.** Below 1000px `.door-panels` kept
    `align-content: center` and the implicit rows shrank to `0px`/529px: at 800×600 the card
    covered 12px of the tagline and the primary action sat at y=611 on a 600px window. Fix: one
    flex column, form first, brand line last, `overflow-y: auto` on the panels (a grid row
    collapsed to zero, flex does not), plus `@media (max-height: 620px)` giving back 24px of
    padding and gaps so the primary stays in view at 720×560.
34. **A control that decides which fields exist, with no name on screen.** The pair
    «Token per-client / Nick e password» carried only an `aria-label`, so changing it made the
    nick field appear or vanish with nothing saying who decided; the token's whole guidance was
    the API (`POST /me/client-tokens`) in 11px; and the three questions a first run asks — what a
    bouncer is, which address, what a token is — had no answer anywhere in the screen. Fix: a
    visible «Come entri» that is the group's `aria-labelledby`, one consequence line per door
    («Il nick e la password del tuo account» / «Un token per-client: una credenziale sola, legata
    a questo client»), the endpoint moved into a folded help at the foot of the card, and the seed
    server named after its host instead of «Primo», which reads like an ordinal left over.
35. **A centred card moves when it grows.** An inline error made the card taller, and centring it
    in the row slid it 14px upward: the primary action moved out from under the pointer between
    two clicks. Fix: both columns start on the same line (`align-items: start`, padding
    `clamp(24px, 9vh, 80px)`) and `.door-panels` scrolls when the card passes the window — which
    is also what the folded help needs, since the page is exactly one viewport tall. The brand
    column now begins where the card begins, not 139px below it.
36. **«Carica i precedenti» jumped to the newest line.** The effect that pins the thread to the
    bottom ran on `messages.length`, which also grows when a page is *prepended* — so asking for
    the rows above the ones being read threw the reader 50 rows forward. Fix: the effect reads a
    `following` ref and does nothing when the reader has scrolled up; `jump-latest` is the one
    way back, and it is also the only thing that re-arms the follow.
37. **`memo` with a closure in the props is a `memo` that never fires.** `Row` is memoized so a
    burst of twenty rows does not re-tokenize the four hundred above them — which only holds
    while every prop is a stable identity: `onReply` takes the `Message` instead of being
    `() => onReply(message)`, `Chat`'s `onChannel` is a `useCallback`, and its
    `messages.filter(…)` is a `useMemo`. An inline arrow anywhere on that path turns the row
    memo back into a full re-render of the thread, with no error to notice it by.

38. **`/mode` from the webview left without its arguments.** `from_json`'s `list()` read one
    key — `nicks` — for two arms: the grants spell theirs `nicks` and the webview's `/mode`
    line spells its own `params` (`slash.ts`), so every `/mode +o nick` pushed `params: []`
    upstream and the mode never reached the ircd. The member menu was unaffected (it sends
    `nicks`), which is why a broken verb hid behind a working one. Fix: the arm reads the key
    the wire verb carries (§3), and a test decodes the exact line `slash.ts` builds — the
    seam itself, not each side of it alone.

39. **The wire's nick case was folded on one side of three matches.** IRC names are
    case-insensitive, but `live.ts` compared `window.name === name` in three places: a DM
    opened by typing `/query pluto` dropped every row the peer signed `Pluto`;
    `query_windows_list` minted a second window for the same person; and `read_cursor_set` —
    which arrives on a topic folded ASCII-lowercase while `/boot` keeps the server's
    spelling — missed the real `#Tazzina` and drew a lowercase twin whose badge never
    cleared. Fix: every window-name match folds (as `peer_away` already did), keeping the
    server's spelling on the window. Handle with care: the fallback that drew the twin is
    also what creates a genuinely new window (`$server` included) — folding must match, not
    stop inventing.

40. **The Tauri `send()` said `true` into a dead socket.** The WS path answers `false` while
    opening or gone; the IPC path fire-and-forget its invoke and returned `true`
    unconditionally, so a verb sent while the shell's ladder slept vanished («il socket si
    è chiuso» into an `onStatus` nobody reads), and `askTopic` consumed its dedupe key on
    the lie. Fix: the shell emits `{"type":"closed"}` when a run of the relay ends — the
    mirror of the browser socket's `onclose` — and `send()` means the same `false` on both
    transports.

41. **The kick sentence named the kicker.** A `kick` row's sender is who kicked, and the
    victim is `meta.args[0]`: the member list removed the victim while the thread said
    «{sender} è stato espulso» — two contradictory facts about one row. Fix: the sentence
    names both, and a kick with no argument says nothing rather than naming the wrong
    person.

42. **The cold boot ordered the list by the printed clock.** `boot.ts` sorted on
    `lastActivity` — the `HH:MM` string — so 23:59 yesterday outranked 00:01 today,
    violating §4.6 in the one place it decides which window opens first (`windows[0]`).
    Fix: the sort is on `lastAt` (the row's `server_time`), with `orderWindows`' tie-break,
    and a fixture across midnight pins it.

43. **A green `vitest` is not a green `tsc`.** The five-bug commit (`f513a62`) shipped
    two type errors its own tests never saw: `refused.window.toLowerCase()` inside a
    `find` closure (a narrowing made before the closure does not survive into it) and a
    `let … = null` that the flow analysis still read as `null` at the call —
    `callback?.()`, type `never`. Both were caught by `npm --prefix ui run build`
    (`tsc --noEmit`), which `vitest` never runs: the two §9 checks cover different
    halves of the same code, and only one of them sees types. Fix: the narrowing
    travels as locals, and the nullable callback is read through an indirection that
    returns the declared type.

44. **A base rule written after a media query wins over it.** `@media (min-width: 1001px)` said
    `.door-side, .door-art { overflow: visible }` — the wide door is one scroller, the page, so
    the card stays whole — but the base rules further down the same file still said
    `overflow-y: auto`, and being later they won. The door therefore kept three scrollers, and the
    card carried a scroll container exactly its own width: the `--shadow-3` blur (26 offset, 64
    blur) was cut on a straight edge 27px under the card, which every palette that paints a shadow
    showed as a ~1cm band of a slightly different colour. Fix: the base rules no longer clip, and
    the two breakpoints are the only places that name a scroller. The lesson is the tool:
    `scripts/door-shot.py` (§9) asks the engine who owns a pixel — reading a stack of `overflow`
    rules in source order is what missed this.

45. **The column lost its order in the lists written from outside.** Moving the sort out of
    `members.ts` into `roster::with_roster` (§7, the three modules that existed twice) left the
    walker reading the prefix as `mode` — the folded window's spelling. But the two answers that
    *replace* a list whole spell it `modes`: `GET …/members` and a `/names` reply carry the `353`'s
    seals, a set (voice plus half-op is two letters and one rung). Every row of both ranked
    `PLAIN`, so the column drew one alphabetical heading with nobody above anybody, and the member
    menu greyed out because the reader's own rank was `PLAIN` too. Reported as «la lista utenti non
    è più in ordine di grado», and only after a reload: the frames that go through the fold
    (`members_seeded`, `join`, a `mode` row) carry `mode` and stayed ordered. Fix: `roster::mode_of`
    reads both spellings, taking the highest seal in the network's order, and a `/names` answer is
    decorated like a window. `roster.rs` pins both:
    `a_names_answer_is_ordered_by_its_seals_like_a_window`, `a_members_read_is_ranked_from_its_seals`.

46. **A NOTICE in a channel was a silence.** `state::apply_row`'s match named the speech kinds as
    `privmsg|action`; a `notice` payload fell past the arm and was dropped whole — no row, no
    member bookkeeping — so the thread only ever showed the notices that *history* had shaped.
    Found by replaying a `message` frame with `kind: "notice"` through a scratch binary against
    `state::apply` and watching the window come back unchanged. Fix: `notice` takes the same arm
    and the same path (`plain`/`runs`, `own`), and `MessageList` keeps drawing it as the server
    talking. `state.rs`: `a_notice_in_a_channel_is_a_row_and_not_a_silence`.

47. **Two readers of one topic string, and the pushes keyed on the one the fold did not use.**
    `state.rs` had its own `parse_topic` beside `event::parse_topic`, and the two disagreed
    about the `:payload` shape they had to key on: the digest walked `event`'s answer, while
    `read_cursor_set` and `window_counts` looked up the window through `state`'s — so both
    pushes matched nothing and landed nowhere, silently, on a frame that was valid. Measured by
    printing the windows after the two frames: unread stayed `0` and `lastReadAt` stayed unset.
    Fix: one parser (`state::parsed` delegates to `event::parse_topic`), and the lookup is the
    same call in all three arms. `state.rs`:
    `the_two_pushes_that_name_their_window_only_on_the_topic_land_in_it`,
    `a_counts_frame_names_one_network_and_not_every_window_of_that_name`.

48. **Every row a frame drew carried the same id.** `state::event_row` minted its id from the
    frame's own second, so two phrased rows in the same second — a `part` and its `quit`, thirty
    lines of MOTD — arrived with one identity. React keys collide, the dedupe in `thread.ts`
    swallows the second, and a page that arrives twice hides a row. Measured by printing the ids
    of `server_reply`'s rows: five lines, one id. Fix: `state::next_local_id`, a counter that
    makes the id of a row without one unique for the life of the process, and the same function
    for `row_to_message`'s fallback. `state.rs`:
    `every_row_a_frame_draws_has_an_id_of_its_own`.

49. **A window that a frame gave birth to did not know its network.** `opened` creates a window
    for a channel the session had never seen, from a payload that names the network by **slug**
    only — and the fold stamped the numeric `network_id` from `/boot`'s map, which such a window
    is not in. Everything that reads a window's network (the `$server` window, the counters, the
    query map, the roster's own-nick lookup) then fell back to nothing. Fix: `state::network_id_of`
    resolves the slug through the networks `/boot` gave the session, and `live.rs::stamp` runs on
    every window the fold touched. `state.rs`: `a_window_born_from_a_frame_knows_which_network_it_is_on`.

50. **One own nick for every network.** The session held the nick `/me` answered, as one string,
    and every comparison against it was therefore about the *first* network: on a second network
    whose nick differed, the reader's own lines drew as somebody else's (wrong bubble, wrong
    rank), an own `part` closed the wrong window, and `keep_nick_changed` rewrote nothing. Fix:
    `state::OwnNicks` — one nick per network, `none`/`one`/`with`/`renamed`/`on`/`is_me`, the
    ASCII comparison in `same_nick` and the network-aware `same_nick_on` — and both shells feed it
    (`live.set_nicks` after `set_networks`). `Window.own_nick` carries it to the components, which
    is what `rankOfNick` and `ProfileRail` read instead of the global nick. `state.rs`:
    `a_second_network_has_its_own_nick_and_its_own_own_rows`.

51. **A phrased row was drawn when history brought it and not when the socket did.** The fold
    compiled `event` for a `privmsg` and left it empty for join/part/quit/kick/nick_change/mode/
    topic, so those rows reached `thread.ts` with an empty body *and* no event — and a row with
    nothing to say is not drawn (that rule is right, the fold was wrong). The same row read from
    `GET …/messages` went through `room::page`, which phrased it: one line, two behaviours.
    Fix: the fold emits them phrased too (`is_phrased` after the match), `row_to_message` makes
    every non-speech kind a row carrying the kind in `wire` and the reason in `meta.body`, and
    `systemLine.ts` learned the sentences that were missing: a part's reason, a quit's reason,
    the nick a rename became, and the topic itself rather than «il topic è cambiato». `state.rs`:
    `a_row_about_the_window_is_a_row_with_its_event_and_its_reason`; `systemLine.test.ts` pins the
    four sentences.

52. **Names were folded by `to_lowercase`.** Every window-name match in the workspace folded with
    Unicode lowercasing, while the network's `CASEMAPPING` is `ascii` and names go on the wire as
    bytes: `À`/`à` compared unequal here and equal there, so a member went missing from the
    roster for a name the server considered the same one — the reader's own included. Fix:
    `isupport::fold_by(name, casemapping)` and `same_in`/`same_nick` on the Rust side,
    `isupport.ts::foldBy`/`sameName` in the UI, `to_ascii_lowercase` in `state`/`roster`/
    `boot_fold`/`numerics`, and `rankOfNick`/`ProfileRail` fold the own nick the same way.
    `isupport.rs`: `a_name_folds_the_way_the_network_says_it_does`; `members.test.ts`: `finds the
    reader under the server's spelling, and not only under theirs`.

53. **A page replaced the thread, and the ceiling forgot what it dropped.** Two halves of one
    loss. `thread.ts::withPage` returned the page — so «carica i precedenti» put the older rows
    *in front of* the newest instead of merging them — and `live.keep` trimmed a window to its
    ceiling but answered only a count, so the rows it removed stayed in the webview's array and in
    its key caches: a channel reading «400 righe» while the thread held 800. Fix: `withPage` merges
    by id (a page and what the socket drew cannot disagree twice), `keep` answers the ids it
    dropped (`{trimmed}`, on `POST`'s answer and on the page route), and `dropRows` removes them
    from the thread and from the caches. `thread.test.ts`: `lets the page in front of what it
    holds, and keeps what it does not`, `forgets the rows a page named, and nothing else`.

54. **A cold boot asked a fan-out it had forbidden itself, and a slow answer undid a live row.**
    An effect ran `GET …/members` for every channel on mount — six channels, six round trips, on
    top of the two the room declares (`§4.6`) — and each answer landed whenever it landed: a
    `join` that arrived while one was in flight was overwritten by the older list, so the column
    lost the arrival it had just drawn. Fix: the fan-out is gone (the roster comes from
    `members_seeded` and the wire), and a read in flight no longer applies if the window moved in
    the meantime — `movesRoster` names the kinds that do, `rosterEpoch` is the token they bump.
    `members.test.ts`: `knows which rows move the roster, so a slow read cannot undo one`.

55. **Every verb's answer shared one slot.** `App.tsx` kept `lastVerb`, so the second
    `/whois` of a session could be read as the answer to a `/whowas` — the bundle landed in the
    wrong surface, and the first verb's request was considered answered. Fix: `askedFrom`, one
    entry per verb (whois, whowas, banlist, who, lusers), consumed by the bundle it belongs to.

56. **`/msg #chan` opened a conversation with a channel.** `slash.ts` routed `/msg` to the query
    window unconditionally, so the name was drawn as a DM and the message went out on a topic the
    server does not have: it vanished. Fix: the target goes to the channel window when it is a
    channel — `Context.chantypes`, so «is this a channel?» is the network's own marker, not `#` —
    and a channel this session does not hold says so (`app.noSuchChannel`) instead of opening a
    window named after it.

57. **The wire's own markers were taken for copy.** Three in one: a sentence kept the RFC `:`
    prefix (`/kick #c :motivo` sent `:motivo` as the reason — the colon is the parameter marker,
    not part of the words); a pasted line break went out inside one `POST /messages`, which the
    server reads as two lines and refuses or splits unpredictably; and `verb()` passed the payload
    through unchanged. Fix: `slash.rs::sentence` trims and then strips one leading `:`,
    `one_line`/`flatten` collapse CR/LF to the space they stood for in `verb()` and in
    `rest.rs::send_message`/`send_notice`, and `kick`/`msg`/`notice`/`topic`/`away`/`part` all go
    through `sentence`. `slash.rs`: `a_leading_colon_is_the_wire_marker_and_not_part_of_the_sentence`,
    `a_channel_is_a_channel_by_the_networks_own_markers`,
    `a_pasted_line_break_becomes_the_space_it_stood_for`.

58. **A MODE argument was dropped by the letter `l`, not by the network's table.** `mode.rs`
    decided «this parameter is a bare set/unset» by comparing the letter to `l`; the truth is a
    class in `CHANMODES` (type A always has a value, type C only on set), and the moment a network
    lists two type-C letters — or none — the parse ate or invented an argument. Fix:
    `is_drop_without_value` reads the classes out of `ISUPPORT`, and the letter is only a letter.
    `mode.rs`: `a_second_type_c_letter_also_drops_its_value`.

59. **A fragment cut through a character.** `e2e::fragment` chunked a body by byte count, so a
    multi-byte character that straddled the boundary went out as a lone continuation byte and the
    peer decoded a replacement glyph at every cut — invisible in a test of ASCII, systematic in
    Italian. Fix: `cut` advances to the next `is_char_boundary` before it slices, and `total` is
    recomputed once over the chunks that survived. `e2e.rs`:
    `a_cut_inside_a_multi_byte_character_is_taken_on_a_boundary`.

60. **A background with no foreground painted nothing.** mIRC's `^C,<bg>` — a comma straight
    after the code — means «keep the foreground, set the ground», but `mirc.rs` treated a missing
    foreground as a full reset, so the one form that sets only the ground dropped both. Fix: the
    reset happens only when foreground *and* background are both empty. `mirc.rs`:
    `a_background_with_no_foreground_paints_the_ground_and_nothing_else`.

61. **Five places where the UI decided instead of asking.** An Enter pressed to confirm an IME
    composition sent the half-written line (`event.nativeEvent.isComposing` was not read). A
    transcript of three days carried one separator, «Oggi», above rows that were not today —
    `date_format` was ignored. A CTCP ACTION drew as a bubble of speech, «pippo — ti bacio»,
    instead of the third person the wire means. Tab replaced only the half of the word left of the
    caret. And a window the wire removed left its rows and its caches behind, so the next window
    with that name opened on somebody else's history. Fix: all five read the fact they were
    guessing — `isComposing`, `displayPrefs.ts::formatDay`/`dayKey` per calendar day (the reader's
    own day, the server's `date_format`), `MessageList`'s `action-line` (`* nick text`),
    `complete.ts` replacing the whole word under the caret, and `App.tsx::forgetWindow` run from
    the window list. `displayPrefs.test.ts`, `complete.test.ts` pin the two that are arithmetic;
    `list.today` is gone with the hard-coded label.

62. **`/who` never drew a table, and its rows wore another row's places.** Two halves of one
    answer. `ui/src/who.ts::placed` asked `Array.isArray(user.at)`, while
    `numerics::dress_who` writes `at` as a **map** of column → `[ascending, descending]`
    (pinned by `a_who_frame_arrives_with_its_rows_placed`), so every row was rejected and the
    dialog said «nessun risultato» about a reply the thread had just drawn. And the dressing
    read `places.get(index)` — the element's position in the input — instead of
    `places.get(row)`, so a `who_user` with no nick before a real one shifted every place by
    one and the last row was left without any: `Zoe` vanished and `ann` sorted as her. Found
    by a reviewer reading the two files side by side, and by asking what a ghost in the middle
    of the list does. Tests: `ui/src/who.test.ts` (the shape, and the two directions of one
    column) and `a_who_frame_arrives_with_its_rows_placed`, which now also pins the ghost in
    front.

63. **`umode_changed` was thrown away: the frame names the network by id and the fold looked
    for a slug.** `server_of(&windows, network)` reads the payload's `network` or the topic's
    segment — and this event has neither: it rides the **user** topic and carries
    `{network_id, modes}` (§3, measured in `tests/live_umode.rs`). The arm returned
    `untouched` for every frame, so `Window.umodes`/`supported_umodes` were never written and
    the umode dialog was permanently empty («la rete non ha detto nulla»). The old test passed
    only because it invented `"network": "azzurra"` in its fixture — the fixture now uses the
    documented shape, and both roads are pinned: the window stamped with that id, and
    `/boot`'s pairs for a session that was never stamped. The *menu* half needed one more
    thing: `supported_umodes_changed` is `changed: false` by design, and the webview used to
    throw away every frame that changed no window — see §5.72.

64. **A conversation minted by a push was never subscribed, so it stayed mute.**
    `query_windows_list` draws a DM for a window this client did not have (and reopens one it
    had closed) — and answered `changed` with no `opened`, while the only thing that makes a
    shell write a `phx_join` is that flag (§7). The window was on screen and carried nothing
    for the session. Fix: the arm collects the windows it brought into being or reopened, and
    `Applied.opened` is a **list** now (`Option<Opened>` could only name one of them): one
    push from another device can carry every conversation at once. `live.rs` subscribes each,
    and both shells write a join per entry. Tests: `a_query_listed_by_the_server_opens_a_window_and_says_so`
    (one and two at a time), `a_conversation_the_list_carries_again_is_reopened`.

65. **A `quit` left a ghost in every column.** grappa files a quit with **no** `channel`
    (`e8326a7`), and `apply_row`'s channel-less branch returns before the roster bookkeeping —
    so the row was drawn in `$server` and the quitter stayed a member of every channel of that
    network: a nick the ircd no longer has, with a member menu that still offered `/op` and
    `/kick`, until the next subscribe reseeded the list. A `nick_change` had the same shape at
    one remove: it rewrote the roster of the channel the row named and no other, though a
    rename renames that person everywhere. Fix: `sweep_members` runs over the network's windows
    for both kinds. Tests: `a_quit_with_no_channel_lands_in_the_network_window_as_a_row`,
    `a_rename_reaches_every_channel_the_person_is_in`.

66. **A reported zero was turned into «the server did not say».** `lusers_bundle` kept only
    positive integers, so an ircd with no operators answered `operators: 0` and the row read
    «operatori —»: the row asked a question the server had answered. `null` is the reply that
    did not carry the count and a number is a count, zero included — the same distinction
    `digest::UploadCaps` documents in the other direction. Test:
    `a_lusers_tally_keeps_the_numbers_and_drops_everything_else`.

67. **The frame that lowers a badge was the one that never asked for it to be re-read.**
    `read_cursor_set` clears a window's counters and set no `applied.counts`, while
    `window_counts` and the channel join reply both do — and `counts` is the only live trigger
    for `refreshBadge()`. A read on another device emptied the channel and left the top bar
    on the old total. `App.tsx:735` describes this bug as fixed; two of the three carriers had
    been. Test: `reading_a_window_empties_it_and_seeding_members_ranks_them`.

68. **The page cache held the whole room under one window's name.** The effect that keeps what
    a window has drawn stored `room.messages` — every window's rows — and the paint path
    (`withPage`) put the page in front of the thread without asking whose rows they were: two
    windows plus «carica i precedenti» plus a switch drew the other thread twice, with the
    same id twice. `withPage` now takes a page as this window's rows and the cache keeps only
    them. While there: «carica i precedenti» ignored `page.trimmed` (the open path honoured
    it), so the webview outgrew the session's ceiling for ever and `oldestId` anchored the
    next request on a row nobody held. Tests: `lets the page in front of what it holds…`,
    `takes the page as this window's rows, even when the caller hands in a room`.

69. **`/msg` guessed a channel by `#`, and compared names byte for byte.** The verb routed
    `#canale` to the channel window — but with a literal sigil, the fix of §5.56 stopping at
    the door, so a `+canale` on a network that publishes `+` opened a conversation with a nick
    nobody has. And `/msg Pippo` for a session holding `pippo` minted a **twin** window
    (the id was built from the typed spelling and compared exactly), while `/msg Tazzina` was
    not recognised as the reader's own nick. Fix: one answer to «is this a channel?»
    (`isupport.ts::isChannelName` — the network's `CHANTYPES`, the RFC wide set when it said
    nothing; `slash.rs::is_channel` is the twin) and `sameName`/`foldBy` for every name
    comparison. The twin was not one: its fallback (no 005 yet) was `#&` while the UI's was
    `#&+!`, so `/invite alice` inside a `+canale` was refused by the client. Both read the
    wide set now, and §5.73 is the same mistake in the other half of the fold.

70. **The reader's own nick was one string for a session, not one per network.** `selfNick()`
    is the account's, and a session can be attached to several networks at once — so the
    optimistic row, the send, the history page's `own` marking, the e2e line, the notification
    check and the slash parse were all told the wrong nick on the second network: the reader's
    own line was drawn as a stranger's, and `settle` could not pair it with the echo, so it
    was drawn twice. `ownNickOf(window)` reads `window.ownNick` and falls back to the account's.
    The rail's «tu» badge was the visible half — it compared the account nick byte for byte and
    marked a member who happened to have it (`ProfileRail.tsx`): now
    `sameName(member.nick, window.ownNick ?? nick, casemapping)`.

71. **Six more, each a decision taken where the fact was available.** `speaksAlready` was
    membership where the question is a **count** (`lineCopies`): the same words typed twice
    stayed invisible until the echo landed, and a second send that failed was reported as
    delivered. Esc closed the thread search and left the keyboard on `<body>`, so the next
    line went nowhere. ↓ after ↑ gave back the line just recalled instead of the draft being
    written (`liveDraft`). `/part` chose its landing row from the room's insertion order
    rather than the ordered list the reader sees. Tab classified a word with `#&` while the
    rest of the client asks `CHANTYPES`. `Boot`'s channel list classified a `+prova` as a
    conversation (`boot_fold::CHANNEL_SIGILS`, wide set; the server's own `channels` entry
    is what settles it, and a name that only has history still gets no window — the rule
    `#`/`&` already had). Plus two wire facts: `Retry-After` is **seconds** and was stored in
    `retry_after_ms` unconverted (`rest.rs::retry_after`), and the strict casemapping is
    spelled `strict-rfc1459` — both files read it backwards, which folded a strict network as
    ASCII. Tests: `thread.test.ts` (the count), `settings.test.ts` (the ordered neighbour),
    `isupport.test.ts` (the strict fold and the markers), `retry_after`, `slash.rs` (a `+`
    channel, a DM with nothing to invite into), `boot_fold.rs` (`+prova`, `!gruppo`).

72. **The webview threw away every frame that changed no window — rows included.** `App.tsx`
    answered `if (!applied.changed) return;` before the one line that commits an answer
    (`withLine`), and `changed` is the fold's word for «a *window* moved». So a frame whose
    whole content is rows never reached the thread: `mentions_bundle` (the mentions card),
    `links_bundle`, `server_reply` from the socket, an away confirmation, a recovery step,
    `e2e_send_dropped` — and `supported_umodes_changed`, which is `changed: false` *by
    design* because the menu is not a change of ours, so the umode dialog stayed empty
    except on a busy socket. `withLine` already has the guard that is right (no row, no rows,
    nothing trimmed → the same room), and the shell now commits every answer. Found by
    asking what `adopt` does with a `changed: false` answer; no test covered it because
    `live.test.ts` tests `withLine` and not the shell's gate.

73. **A `+`/`!` channel was a channel in `/boot` and a conversation everywhere else.**
    `Window::blank` — the classifier for every window the *fold* mints (`window_pending`,
    `joined`, `invited`, `kicked`) — read `#&` only, while `boot_fold` had just been widened:
    a `/join +prova` produced a window with no rail, no channel menu and no topic, and the
    same window after a cold boot was the channel it is. The lesson of §5.71 repeated within
    the hour: a rule about names belongs in one place, and this one lives in three
    (`window.rs`, `boot_fold.rs`, `slash.rs`/`isupport.ts`). All of them read the RFC's wide
    set now; `window.rs` pins it (`every_sigil_the_rfc_allows_makes_a_channel`) and
    `slash.rs` pins the `#&`-would-refuse case.

74. **A page served from the session's own cache drew raw mIRC codes.** `room_page` answers
    `live.page_of(...)` — the fold's own `Message`s, which have no field for the resolved
    runs — while the archive path decorates through `room::page` and the frame path through
    `dress`. So «carica i precedenti» on a window the session still held drew `\u{2}`/`\u{3}`
    in the body, and one page further (served from the archive) was styled again.
    `room::cached` is the same shaping one shape lower, and both shells answer through it.

75. **A reconnect re-joined the account topic and nothing else.** `Live::hello` subscribes
    only what it has not subscribed before, and the desktop relay called it again on every
    re-dial with the same `Live` — so after a socket drop it wrote one `phx_join` (the user
    topic), told the webview `reopened`, and the shell looked healthy while no channel, DM or
    `$server` row ever arrived again. `Live::reconnect` — the function written for exactly
    this, whose doc says forgetting them «would leave the reader with windows that never
    speak again» — had no production caller. The relay now branches on the first dial.

76. **The CLI printed channels and never a private message.** `tazzina tail` joined
    `/boot.channels` only: a DM lives on its own topic and a network's news on `$server`, so
    `/msg tazzina ciao` was invisible in the one place a developer looks. It joins
    `live::windows_of` now — the same list both shells share, and the comment above the old
    loop already claimed the mistake had been avoided.

77. **Four small lies, each where a fact was already in hand.** `applyServerTheme` took a
    `previous` list that both callers omitted, so «Nessuna» cleared the store and left the
    theme's properties on `<html>` (the module remembers now). The settings dialog's capture
    effect depended on `onClose`, a fresh arrow per parent render, so every arriving row
    returned focus to the old opener and took it back — the field the reader was typing in
    lost the keyboard (the handler is read through a ref, the trap installed once per open).
    The draft history pruned by *first* use, because `Map.set` keeps a key's old position
    and `rememberWindow` — the function that moves it to the end — was test-only: the window
    the reader had just typed in was the first one dropped. And the upload-TTL ladder's
    default rung had value `"null"` while the select asked for `"default"`, so it drew
    nothing selected for the value it is actually in. Tests: `serverTheme.test.ts`,
    `drafts.test.ts`, and the shell covers the rest.

78. **A debug build's window is the Vite dev server, and no line said so.** Tauri takes the
    webview's URL from `build.devUrl` in every build without the `custom-protocol` feature —
    which is every `cargo build`/`cargo run` in `src-tauri`, release included — and the assets
    embedded from `ui/dist` are not served in that mode. So `cargo run` with nothing listening
    on `localhost:5173` opens a window whose entire content is WebKit's *"Could not connect to
    localhost: Connection refused"*: not a crash, not the fold, and not one line anywhere
    naming the process that is missing. `run()` probes the dev URL in `setup` — every address
    the name resolves to, 300 ms each — and prints the sentence with both cures: `npm --prefix
    ui run dev`, or `cargo tauri dev`, which starts it itself. Only in dev (`tauri::is_dev()`),
    and only when the probe fails. Measured both ways on this machine: the binary alone prints
    the sentence, with Vite up it prints nothing and the webview connects to `:5173`. Tests:
    `dev_server_tests` in `src-tauri/src/lib.rs`.

79. **`/invite` was a verb the vocabulary refused.** `slash.rs` has built `{channel, nick}`
    for `event: "invite"` since the composer learned it, and `command::from_json` answered
    `None` — the word was not in `VERBS`, and the guard refuses a word before the match runs.
    Both shells turn that `None` into «verbo non valido», so the composer row, the member
    menu's invitation and the CLI's own spelling left nothing at all. The word is in the
    vocabulary now, with its arm; the door's survey test carried a canary for exactly this
    (`if event == "invite" { assert!(None) }`) and it fired, so the exception is gone.
    Tests: `an_invite_is_a_verb_the_webview_may_send`, and `slash.rs`'s
    `every_verb_the_composer_builds_is_one_the_relay_accepts`.

80. **A half-op of two nicks asked for one letter.** `Grant::Halfop` builds `MODE` through
    the `mode` verb (`+h`), and the payload carried the letter **once** for any number of
    nicks: an ircd consumes one letter per parameter, so `+h a b` granted `a`, left the
    second letter without one, and refused the line — the second nick was never op-ed and
    the first was, which reads as a half-done command. The letter is repeated per nick
    (`+hh`, `-hhh`); the native grants (`op`, `voice`) still send `nicks` and let grappa
    build the MODE. Tests: `a_half_op_letters_one_sign_per_nick`.

81. **A channel verb typed in a conversation named the peer as the channel.** The composer's
    `channel` is the window's own name, and in a DM that name is the peer's nick: `/ban
    masquerade`, `/unban`, `/topic`, `/banlist`, `/names`, `/op`, `/kick` all sent it where
    the wire wants a channel, and the server answered `invalid_channel` about a window the
    reader never named. `/join` and `/invite` already said it (`notChannel`); now one helper
    says it for every verb that acts on a channel, and the sentence names the window.
    `/mode` is untouched — a nick is the wire's own target form. Tests:
    `a_channel_verb_typed_in_a_conversation_names_the_window`, and `a_bare_ban_...` (which
    used to say `needChannel`).

82. **`unknown_event` was not a token the CLI knew.** `ERROR_TOKENS` is the list the CLI turns
    into sentences, and this one — the server's catch-all for a verb its build does not have
    — was missing, so the one answer that says «nothing is wrong on this side» printed as an
    unknown token. Added, with its `verb_hint` arm; the list's own test walks both.
    Tests: `every_documented_refusal_has_its_own_sentence`.

83. **A 2xx with an `error` key was thrown away as a transport failure.** `api.ts::call`
    treated *any* body carrying `error` as a failed request, and the doors answer a
    successful `compose` with `{line, error}` on purpose (`/alias` with a cycle). Via Tauri
    the value arrived intact; via the dev shell the call threw, `run()` rejected without a
    `catch`, and the reader's line vanished. A refusal is now **the status**, and nothing
    else: a 2xx is the door's answer whatever keys it carries. Closed on the other side too
    — a door refusing with a success code (`login_step_of`'s legacy `202`) became a `502` in
    the proxy instead of a 200 the shell would read as a login without a token.
    Tests: `api.test.ts`, and `a_refusal_keeps_its_own_code_and_never_answers_a_success`.

84. **`/dev/notify_remove` demanded a `nick` the door does not.** The door takes
    `Option<&str>` — a nick removes one row, nothing clears the list — and the Tauri command
    already parsed an `Option`. The browser route declared `nick: String` and passed
    `Some(&args.nick)`, so «svuota la lista» was not expressible from the browser and a
    request without the field came back `422`. One optional field, both shells; an empty
    nick travels as it is instead of silently becoming «clear». Tests:
    `a_watch_list_remove_takes_a_nick_or_the_clear`, `api.test.ts`.

85. **Two folds for one name, and the wrong one in four lookups.** `isupport.ts::foldBy`
    lowercased with JavaScript's Unicode `toLowerCase()` while the Rust `fold_by` it must
    mirror is ASCII, so `É` and `é` were one name on one side of the fact and two on the
    other: `/msg #café` could land in the wrong window. ASCII-only now, matching
    `chars().to_ascii_lowercase()`. The same fold was open in `App.tsx`, where four answers
    about a window (`names`, `invite_ack`, `no_such_nick`, a refused subscription) found it
    with `.toLowerCase()`; they ask each candidate's own `casemapping` through `sameName`.
    Tests: `isupport.test.ts` (`#CAFÉ` vs `#café`, `sameName` both ways, the rfc1459 pair).

86. **A test asserted the wire's unit wrong.** `boot.test.ts`'s fixture wrote `lastAt` in
    **seconds**; `server_time` is milliseconds (§3) and `boot_fold::last_at` passes it
    through, and the assertion still passed because `clockOf` accepts both. The unit was
    invisible until somebody read the fixture. Tests: `boot.test.ts`, on milliseconds.

87. **`--control` is a size, used as a colour in ten places.** `background: var(--control)`
    computes to `32px` and an invalid declaration drops at computed-value time, so the field
    drew *nothing* — measured in WebKitGTK: `.cred-secret` resolved to `rgba(0,0,0,0)`. The
    ten sites now name the colour that was meant (nine `--surface-sunken`, one
    `--surface-raised` for the quiet button); sunken and not raised because on `dark` and
    `irssi-dark` raised is within a hair of the popover a panel sits on.

88. **Six tokens were used and never defined.** `--text`, `--border`, `--fg`, `--fg-muted`,
    `--muted`, `--radius-2` (and `--mono`) had no definition, so every border was `0px none`,
    every radius `0px`, and the ink was inherited — the identity field of a network drew the
    nick in the *tertiary* colour, 11px grey. Each use now names the token that means that
    (`--text-primary`, `--divider`/`--divider-strong`, `--text-secondary`, `--radius-md`,
    `--font-mono`). Checked in the engine the app ships, not only in the stylesheet.

89. **A server theme kept our skin's ink on its own accent.** The projection from grappa's 27
    colours left `--text-on-accent` and the two hover steps behind, so a theme whose accent
    was light drew its own text at 2.44:1 on the send button (and black-on-black on
    `irssi-dark`), and its hover was the local palette's blue. The ink is now chosen by
    measured ratio on the projected accent (`#0b0b0b` → 8.06:1) and the hovers step *away*
    from it; a value the door sends still wins. Tests: `serverTheme.test.ts`.

90. **`.action-author` was painted with the raw avatar colour.** 1.53:1 on `light`, 2.00:1 at
    worst elsewhere — the name in a `/me` row at the edge of legibility. It is
    `--accent-ink` now (4.86:1 on `light`, 5.48–10.55 elsewhere), and the monochrome-nick
    preference keeps its own rule.

91. **The macOS own bubble was text at 2.3–3.0:1.** The gradient went too light under the
    first line, and the meta, quote and link colours were translucent whites on top of it.
    The Apple blues are deeper (5.99/5.77:1 for the body, 4.77 for the 11px meta, 5.15+ for a
    link), measured on the lightest stop where the first line lands.

92. **The focus ring measured 1.48–1.86:1.** `--accent-line` is a tint at 32–44%, which is not
    an indicator: a keyboard user could not see it. There is a `--focus` role now, opaque and
    per palette, and the 22 `outline: 2px solid` and 4 `:focus-within` rules read it
    (minimum 5.44:1 on `irssi-light`'s sunken, 8.73 at best). `.resizer:focus-visible` lost
    its `outline: none` and kept the ring. `--accent-line` stays what it is: a selection tint.

93. **`theme_model.rs` had an assert that could not fail.** `assert_eq!(nick_slot("vjt"),
    nick_slot("vjt"))` under a name about the reader's palette. It now checks that the slot
    the hash picks is the slot `theme_nick` reads, for five nicks, and that `NICK_ROLES` is
    indexed the way the hash assumes.

94. **`trust()` never looked at the signed device list.** S1 is signed by the device that names
    it, so anybody can mint a block containing a stranger's master; `standing()` — the one
    rule that decides «listed, not revoked, this version» — had no production caller, and
    `trust()` accepted the bundle. A pin nobody voted for is a pin poisoned. `trust()` now
    asks `standing()` per device and refuses `UnlistedDevice`, and a device named twice is
    `RepeatedDevice` (a `devices[]` over four entries failed `bodies()` and took the whole
    send with it). Tests: `a_bundle_naming_a_device_the_signed_list_does_not_name_is_refused`,
    `a_bundle_that_names_the_same_device_twice_is_refused`.

95. **Dismissing a consent request told nobody.** The pane passes `from` without a payload,
    and the REST pair collapses a half-body to no body: the `DELETE` went out as a plain
    dismissal, the row disappeared here and the peer waited forever. The body is completed
    with the consent payload when there is a device (`dismissal`, as `ask` and `accept`
    already did) — the `CANCEL` the protocol has. Tests:
    `a_dismissal_that_names_a_device_carries_the_consent_payload`.

96. **An unreadable key file was overwritten.** `e2e_store::key` read the file with
    `if let Ok(text)` and generated a new key on **every** other error — including «the file
    is there and I cannot read it» — destroying an identity that was still on the disk. Only
    `NotFound` creates; anything else is the `StoreError::Io` `read()` already answered.
    Tests: `an_unreadable_key_file_is_a_refusal_and_keeps_its_bytes`.

97. **An alarm row was acknowledged away.** The engine's `read` excluded `Unreadable` and let
    `Alarm` through, so the row carrying «this pin changed» produced an `Ack` and the queue
    emptied: after the re-pin there was nothing left to read, and before it the notice was
    gone. `Alarm` stays in the queue now, and repeats on every read on purpose. Tests:
    `an_alarm_row_is_not_acked_away`.

98. **The devices pane named no key and printed the raw failure.** A device row is only useful
    if it says *which* key it is: the `ed25519` is now a fingerprint in groups of four
    (trimmed per character, so a non-base64 value neither panics nor truncates), and a
    failure goes through `doorError::explain` with the raw text kept in `title`. `404
    not_found` is the only reading that means «this account has no identity» — a 500 on the
    signed list used to say the same thing. Tests: `every_device_carries_its_key_as_a_fingerprint`,
    `e2eDevices.test.ts`.

99. **The CLI wrote its token file world-readable, then chmod-ed it.** With umask 0002 the
    window between `fs::write` and `set_permissions` was a `0664` token. `private_file` opens
    it `0600` from the start (as `e2e_store` and `prefs.rs` already did); the `chmod` stays to
    repair a file an older build left wide. Tests: `a_fresh_token_file_belongs_to_its_owner_only`.

100. **A session kept every topic it ever asked for.** `Live::subscribe` had no counterpart:
    a `/part` took the window off the list and left the socket joined, so the server went on
    pushing rows into a window nobody draws and the subscription set grew with every channel
    ever visited. There is a `leave` control line now — `Live::forget` on the session, a
    `phx_leave` on the socket, the mirror of `open` in both shells — and the webview sends it
    where a window goes away (`/part`, a closed conversation). The network's `$server` stays:
    it belongs to the connection.

101. **The desktop did not join what the browser did.** An `open` on a window the session had
    already subscribed sent **nothing** in `src-tauri` (it joined only the topics
    `drain_topics` returned, and a known window returns none), while `/dev/socket` joins on
    every `open` line — and the server answers a second `phx_join` by re-sending
    `members_seeded` (§3), which is the refresh. So the same gesture refreshed the roster in
    one shell and did nothing in the other, and a roster that had drifted stayed wrong for
    the rest of the session. The relay joins the window that was asked for (plus whatever is
    still owed, `$server` included); `Live::hello` keeps the other rule, because a reconnect
    must not re-subscribe twice.

102. **The global shortcuts fired under a dialog.** ⌘K and ⌘F are listeners on `window` and
    `document`, and they focused the search field while a modal was open — the field was
    behind the panel, and the modal's own focus trap handed the keyboard over with it. `⌘,`
    opened a second dialog over the first. All three ask `modalOpen()` (the `aria-modal`
    every dialog already writes) and stay quiet. Tests: `keys.test.ts`.

103. **The cache resurrected a key another window had removed.** A merge answers the document,
    and the cache added the answer's entries to what it already held: a preference deleted
    elsewhere stayed here and went back to the disk on the next write. The answer **replaces**
    the cache now; what is still dirty is exempt, because it was written after the merge
    left. Tests: `storage.test.ts` (the removal takes, and a later write survives).

104. **`/part` landed three headings away.** The landing row was computed on a flat
    `orderWindows` while the grouped layout draws network by network, so leaving a channel in
    the second group focused a row in another one. `drawnWindows` answers «the rows in the
    order the sidebar draws them» for the layout in use, and the `/part` landing and the
    alt+arrow walk both read it — the arrows had the same bug, crossing headings.

105. **The memory cited a test and a symbol that do not exist.** The DCC row's test column
    named `dcc.test.ts` (no such file — the row is covered by `upload.test.ts`) and two
    entries described `slash.ts::COMMANDS`, which is not a symbol in this tree: the verb
    vocabulary is `tazzina_core::command::VERBS`, and `slash.test.ts` covers the sentences. A
    citation that cannot be run is the one thing `docs/STATE.md` §9 promises it is not.

106. **An absent push label was read as «clear the name».** `PATCH /push/subscriptions/:id`
    takes `label` with two meanings — absent leaves the stored name alone, `null` clears it
    — and every layer between the webview and the wire carried one: `Option<String>` and
    `Option<&str>` answer the same for a missing key and a `null`, and the door always sent
    `{"label": null}`. The door and `rest::push_device_rename` now take a pair
    (`Option<Option<&str>>`) and an unnamed label sends a body **without** the key. The
    shells express it each in its own shape: over HTTP the two JSON forms already differ, so
    `PushArgs` keeps them with `#[serde(default, deserialize_with = "double_option")]`
    (`Option<Option<…>>` alone reads `null` as the outer `None`, the same answer a missing
    key gives); Tauri reads command arguments as plain serde types with no field attributes,
    so presence travels in its own `label_set` flag. Tests:
    `a_push_label_keeps_absent_and_null_apart`.

107. **`/part` and `/close` acted on whatever window the caret was in.** Both verbs need a
    window of their own kind, and neither asked: `Rule::Part` composed `Part` from
    `context.channel` in a conversation (where that string is the peer's nick) and in
    `$server` (where it is nothing), and the DELETE went to `/channels/<name>` — grappa
    answers the same `202` it answers for a channel it never had (§3), so the shell dropped
    the window, its rows and its draft on a success that changed nothing. `/close` read the
    *channel's* name as a nick in a channel: `close_query_window "#tazzina"`, then the
    channel's topic released (§5.100) and its roster emptied, a live channel left mute with
    no word said. `Rule::Part`/`Rule::Rejoin` now go through `needs_channel`, and bare
    `/close` outside a conversation is the new `Notice::NotConversation` (`ui/src/slash.ts`,
    `notConversation` in both catalogs — and the count of codes `slash.test.ts` pins reads
    17 now) with the window in its params.
    `/close <nick>` still closes that conversation from anywhere. Tests:
    `a_close_needs_a_conversation_unless_it_names_one`, and
    `a_channel_verb_typed_in_a_conversation_names_the_window` covers the two new refusals.

108. **A seeded session had no windows to fold into.** `Live::seed` wrote the rows and left
    the window list empty, so the first frame about a window the session had not been told
    about was dropped as unknown — the browser's own `/boot` is what fills it
    (`boot.ts::windowsOf`), and the desktop reloaded into a shell whose `Live` could not
    name a single window. `Window::of_boot(&Boot)` (`window.rs`) is that reading, shared:
    channels and queries from the two `/boot` lists, `looks_like_a_channel` for a query with
    no `kind`, and `seed` now sets the list. Test:
    `a_seeded_boot_is_a_session_the_fold_can_read`.

109. **A reconnect subscribed the windows it knew, not the ones `/boot` had just listed.**
    `src-tauri`'s reconnect handler drained its cached window list into `subscribe`, and the
    cache was the *old* boot: a channel joined on another device, or one the fold had just
    minted, went unheard until the next reload. The handler now takes `windows_of(&boot)`
    from the fresh `/boot` — the same reading as §5.108 — and subscribes that list.

110. **`serve`'s `open` did not register the topic, so its `leave` meant nothing.**
    `POST /dev/open` built the `open` command and left `Live` alone, while the desktop's
    `open` sets the topic; the counterpart `leave` (§5.100) then released a topic nothing
    held. `open` now records the topic in the same `Live`. The lock is taken and dropped
    **before** the `await` — a `MutexGuard` held across one makes the handler's future
    non-`Send` and the router refuses to take it.

111. **`upload_ttl_seconds` had no way to be cleared.** `prefs` takes the field with two
    meanings — absent leaves the stored TTL alone, `null` unpins it — and every layer
    carried one (`Option<u32>` answers the same for a missing key and a `null`), so «no
    expiry» was unsayable. Same shape as §5.106, one door over: the door's `prefs` takes
    `Option<Option<Value>>`, `PrefsArgs` reads it with `double_option`, the Tauri command
    carries `ttl_set`, and `ui/src/api.ts::uploadTtl` sends `ttl_set: true`.

112. **`own` was a byte comparison.** `row_to_message` decided whether a row was the
    reader's with `ours == sender`, and the rest of `state.rs` asks that question with
    `same_nick` (§5.39). One nick differing only in case made the reader's own line
    somebody else's — no bubble, no rank, and a mention count of one. Now `same_nick`.

113. **The gate that kept a stale conversation open never closed.** `apply_owned`'s
    `query_windows_list` branch skipped a window with `last_activity.is_empty()`, and
    `last_activity` is the *rendered* clock only the webview writes: every window the
    session built had it empty, so a conversation closed on another device stayed open
    here. The gate is `last_at.is_none()` — the session's own answer to «has this window
    ever carried a row» — and the three tests that built the precondition by hand set
    `last_at`.

114. **`server_time` was documented in seconds.** The field is milliseconds (it is
    `chrono::Utc::now().timestamp_millis()` on the wire, and §3 measured it); the doc
    comment said seconds and the fixtures carried `1_795_000_000`, so a reader following
    the comment divided twice. Doc and fixtures are the millisecond value.

115. **A `/` in a channel name truncated the topic.** `parse_topic` split the relay's topic
    on `/` to recover the channel, so a `#fusi/on` lost everything past the slash and the
    frame landed in no window. The channel is the part the relay wrote, split on the first
    `/` only when what follows is a server name. Test:
    `a_channel_name_with_a_slash_survives_the_round_trip`.

116. **A body this build could not read was reported as the reader's mistake.**
    `From<serde_json::Error> for RestError` answered `status: 0` with a `decode` code; the
    shells turn that number into `StatusCode::from_u16(0)` → `400`, so a refused decode
    told the reader their request was wrong. It is `502`, an answer this build could not
    read.

117. **The composer forgot a line the moment a door refused it.** `send()` cleared the
    input, put the draft aside and awaited nothing: a `compose`/`slash` that returned
    `false` (a door that refused, a command the vocabulary named and the shell could not
    build) left the sentence gone with no bubble to carry it. `ui/src/drafts.ts` now holds
    the four moves — `draftOf`, `keepDraft`, `forgetDraft`, `afterSend`, `withCommand` —
    and `send()` awaits `onSend` and restores the draft on `false`. The same module answers
    the menu's ⋯ rows: they used to *replace* the typed line (`withCommand`), Esc used to
    leave focus in the panel that closed (it refocuses the composer), and a draft used to
    die on a window switch (`keepDraft` per window). `App.tsx` wraps `compose('alias')`
    and `slashParse` in `try`/`catch` and says `app.sendFailed`. `RichText::styleOf` is
    exported for its own test: `--font-mono` instead of an unset `--mono`, and a reverse
    run takes its missing half from the palette, so `\x16` alone inverts the theme rather
    than inheriting a bubble colour.

118. **The «Codici mIRC» row was drawn and would not move.** `PREFERENCES` carries a
    `format` choice, `Display` carries the field, and the renderer reads it
    (`ChatPane::strip`), but `SettingsSheet` handed the dialog six values and `onChange` had
    six branches — `format` was neither, so the row drew with nothing selected and a click
    fell through the chain in silence. (The account's own `strip_formatting` in `PrefsPane`
    was the only live half, and it moved the same local field.) The two directions are now
    one list, `preferences.ts::DISPLAY_FIELDS` with `displayValues`/`withDisplayField`: a
    click on a row that is not the display's to change answers `null` instead of doing
    nothing, a value the row does not offer is refused, and a row in `PREFERENCES` that is
    missing from the list fails the test. `settings.ts`'s six copy tables (`ORDER_COPY`,
    `STARTUP_COPY`, `LAYOUT_COPY`, `DENSITY_COPY`, `TYPE_COPY`, `FORMAT_COPY`) are gone:
    each was referenced only by its own declaration, and one of them had been kept alive in
    the belief that the screen read it.

119. **«The rows the list draws» had three answers.** `drawnWindows` took the order and the
    layout and ignored the search box and the network tab, both of which are the sidebar's
    own state: the alt-arrow walk and the `/part` landing could activate a row the reader
    could not see (and marked it read on the way in). `drawnWindows(windows, order, layout,
    view)` now takes `{query, network}`, `drawnGroups` the same, and `Sidebar` passes its
    two states in. The `/part` landing in `App.tsx` still knows only order and layout —
    see §7's open question about lifting the other two.

120. **Seven dialogs each had their own idea of focus.** Only one trapped Tab; the rest let
    the caret walk out into the shell behind them, and two never gave focus back to the row
    that opened them. `ui/src/components/dialogFocus.ts` is one `useDialogFocus` (Tab and
    shift-Tab wrap inside the panel, Escape answers the panel's own cancel) used by all
    seven, plus `useFocusReturn` for the opener. `ProfileRail` filters members by the
    window on screen, `MemberMenu` returns focus to the nick.

121. **`ModeDialog` sent a bare letter for a switch that takes a value.** Ticking `+k` with
    nothing typed sent `/mode #c +k`, which the ircd reads as «no key» and grappa answers
    with a `mode` frame that puts the row back — the reader's click vanished. `modeWants.ts`
    holds the rule (a valued letter is never a bare flag, an untouched row goes back
    exactly as the server reported it) and refuses a valued letter whose field is empty.
    Tests: `modeWants.test.ts`.

122. **«Nessuna conversazione» was said while the archive was still loading.** `ArchiveDialog`
    drew its empty state over a request in flight, `Sidebar` said the list was empty without
    naming the cause (`list.emptyNetwork` vs `list.emptyAll` are two different sentences),
    and `windowMenu.ts`'s comment described a menu of two rows that had become one row for a
    conversation — the file now offers `/close` on an open one and `/query` on a closed one.

123. **The E2E engine kept a promise it had not written down yet.** A dozen separate
    mistakes in `e2e_engine.rs`/`e2e_store.rs`/`e2e.rs`, each one a step that read as
    success: the ack was sent **before** `Engine::save` (a peer took the `ack` and the
    bundle died with the process, so `save` now runs `sessions` → `device` → `pins` →
    `bundles` → `ledger` and the ack follows it); the ledger was folded twice for the same
    envelope (an anti-double-fold key); an inbox envelope that failed to open was dropped
    instead of being the retry it is; an `outgoing` session past its deadline lost its
    `CANCEL` (`actions_when_late` covered only `incoming`); the sender was compared to the
    peer instead of to the devices in the signed list, so a session started from a second
    device of the same account never matched; an unreadable device list was read as an
    absent one; a `read_nack` was honoured for a msgid that was not ours; a `refuse` went
    out with no payload and left half a pair; and `bundles`, `ver` and `list()` were read
    from the air rather than from what was persisted. `Pins::forget`, `Engine::repin` and
    `Engine::pins_json` are the three the trust page needed.

124. **A peer could be marked trusted, and nothing on screen could do it.** `e2e_trust` did
    not exist below the webview: a device could be verified only by editing the store. The
    door takes `server, token, network, account, peer, master, action` (`verify`/`forget`),
    `ui/src/api.ts::e2eTrust` speaks it, and `E2eDevicesPane` draws a «chiavi fidate» block
    with the two answers per device. *Left*: the same two answers **on the alarm row
    itself** — that button lives inside the note renderer, not in this pane (§7).

125. **The dev server's absence was announced where nobody was looking.** A build without
    the `custom-protocol` feature takes the webview's URL from `build.devUrl`, so the debug
    binary with no `npm --prefix ui run dev` behind it can only show WebKit's own page —
    «Could not connect to localhost: Connection refused» — which names neither the process
    that is missing nor the way to start it. The check existed and printed the sentence to
    **stderr**, which is not where a reader who launched the app from a launcher looks: the
    report of this bug was that page, verbatim. `dev_server_check` now also serves the same
    sentence as a page, on a port the system picks (`127.0.0.1:0` — never the dev port,
    which must stay free for the server the reader is about to start) and points the main
    window at it; the page quotes `dev_server_hint`'s words rather than retyping them, links
    back to `devUrl` as «riprova», and uses the webview's system colours because it is drawn
    before any `tokens.css` exists. Test: `the_page_says_the_same_thing_as_the_hint`, which
    also refuses a raw colour in the placeholder. *Proven on this box*: with 5173 empty the
    binary logged the sentence and listened on a random loopback port that answered the page
    on every path; with Vite up it logged nothing and the window loaded `localhost:5173`.

126. **A palette chose the grammar, so «Nord in the terminal» was unsayable.** `theme.ts` gave
    every id a `skin` (`classic`/`macos`/`irssi`) and `applyTheme` wrote all three attributes,
    so the grammar was welded to the colours: a reader who wanted a palette had to take the
    grammar that shipped with it, and the picker's six entries were really six *pairs* of the
    same two axes. The two are separate now and neither constrains the other: `Theme` names
    the palette (`data-theme` + `data-scheme`), `display.style` names the grammar
    (`data-skin`, written by `applyStyle`), and «Stile della chat» offers
    `bubbles`/`irc`/`macos` beside the theme — `look` gained a fifth row and
    `DISPLAY_FIELDS`/`withDisplayField` carry the field. `readDisplay` takes a
    `fallbackStyle` and `App` passes `styleOfTheme(theme)`: a display stored before the split
    has no `style`, and its palette is the only evidence of the look the reader had, so
    `macos-*` still opens in Apple's grammar and `irssi-*` in the terminal — nobody's screen
    changes under them on the upgrade. The list went from six palettes to **eighteen**: the
    twelve of grappa's curated gallery (`Grappa.Themes.Builtins` at `vjt/grappa-irc` `main`,
    read 2026-12-06) are in `tokens.css`, each carrying the reference's eleven measured colours
    and roles derived around them — surfaces a few per cent towards the ink, every ink pushed
    until it clears 4.5:1 on `--canvas`, `--surface`, `--popover` and `--surface-raised`.
    Three things the split exposed, and paid for: `--desktop` (the wallpaper the macOS grammar
    paints behind the pans) existed only in the `macos-*` pair, so any other palette worn in
    that grammar painted nothing — all eighteen define it now; the text face lived in the
    palettes (`irssi-*` mono, `macos-*` SF) and moved into the grammar blocks, where the
    decision belongs; and the `irc` grammar set `--font-14`/`--font-13`/`--font-12` to fixed
    sizes, which quietly ignored the reader's type scale — they are
    `calc(… * var(--type-scale))` now. Tests: `theme.test.ts` (the palette writes two
    attributes and no grammar, the axes move independently in both directions, the three
    grammars and nothing else, `styleOfTheme`), `settings.test.ts` (the field, and an old store
    read as the look it had), and the new `tokens.test.ts`, which reads `tokens.css` as text
    and holds all eighteen blocks to the floors. `ui/vitest.config.ts` exists for that one
    test: vitest stubs CSS to `''` by default, and a stub would have made the guard pass while
    measuring nothing.

127. **A page was «newer by construction», and the reader's own line sat on yesterday's block.**
    `thread.ts::withPage` ordered the union by *where a row came from*: the page first, then
    everything the thread held that the page did not, on the assumption that the leftovers were
    newer. The assumption dies the moment the reader has used «carica i precedenti» — then the
    leftovers are *older*, and the next page to land (a click, or the repaint after a send) drew
    yesterday's block under today's line: the reader writes, looks at the bottom where their own
    line is, and finds a day-old conversation underneath it. The order is the **rows'** now:
    `inRoomOrder` sorts on the server's id and leaves the rows without one (a card, a line not
    yet answered) after them, as everywhere else; a row already on screen keeps its own object, so
    a page that brings nothing new answers the same array. `thread.test.ts`: `keeps a row the page
    does not carry above it when the row is older`, `puts a row the page does not carry last when
    it really is newer`, `hands back the same array when the page changes nothing`.

128. **The day was a pill of digits, and the reader had no word for it.** Two halves of one
    ugliness. `formatDay` answered a number — `09/03/2026`, or the reader's `date_format` — so a
    transcript that had just been written in said nothing a person says, and the element around it
    was the thread's **third** pill (a system line, the unread divider, this one), which is what
    made a date read as a bubble that had lost its sender. The words are back and they are
    computed: `displayPrefs.ts::dayStamp` answers `today`/`yesterday`/`''` by **calendar** day
    (elapsed hours get the boundary wrong fifteen minutes after midnight, and on the night the
    clocks move), the catalogue spells `list.day.today`/`list.day.yesterday` in both languages, and
    anything older keeps `formatDay`, because `date_format` is the reader's choice and not this
    component's. The element is a label at the left margin on a hairline (`::after`, `--divider`):
    a seam in the flow instead of furniture. The `macos` skin keeps its bare centred caption (the
    rule is switched off) and the `irc` skin keeps its `--- OGGI ---` dashes, with the pseudo-
    elements told they are text again. `displayPrefs.test.ts`: `says «today» for any hour of the
    reader's own day`, `says «yesterday» for the calendar day before, whatever the distance`,
    `counts by the calendar, not by elapsed hours`, `has no day for a row whose instant is
    missing`. Seen at the shipping size, in both schemes: `scripts/component-shot.sh` (§9) over a
    fixture that loads the built `ui/dist` CSS and prints the three grammars, at `--scale 2` and in
    the engine the app ships. On the light ground the hairline is `#dcdcd6` and stays visible; the
    `macos` panel is a bare centred caption, the `irc` one keeps its dashes. (The first report of
    this change said the script could not run here — it was `python3-gi-cairo` missing, and it is
    installed now: the shot command is §9's, and the fixture is the way to see a component without
    a logged-in session.)

## 6. What the tests protect

| file | protects |
|---|---|
| `phoenix.rs` | v2 array frames, v1 objects, the ignored sixth element, reply status/response |
| `event.rs` | unknown kinds are data, unknown fields tolerated, ASCII-only topic fold |
| `proto.rs` | `protocol_version >= N` comparison, `min_protocol_version` as the only refusal |
| `rest.rs` | documented error tokens (`invalid_credentials`, `client_token_scope`, 426, 429), URL joins |
| `ws.rs` | upgrade URL shape, `client_proto`, the base64 bearer, the refused-upgrade status |
| `command.rs` (`from_json`) | the verbs a webview may send, `raw` refused and `invite` accepted (§5.79), a verb missing a field it cannot do without (a `banlist` without its channel, a `whowas` without its nick) refused |
| `tazzina/src/main.rs` (`verb_hint`) | every token in `command::ERROR_TOKENS` has a sentence of its own — a new refusal added to the list without one fails the build's tests, which is how `unsupported_list_mode` was caught |
| `systemLine.test.ts` | the sentences a system line prints: a `whowas` answer as read out of its bundle (mask, realname, logoff time), a forgotten nick naming itself rather than the mask it lacks, one row per ban with its setter, and `null` — no sentence at all — for a ban entry with no mask |
| `wire.rs` | `/boot` decode, bare-network object, `MessageKind` round-trip, `Subject` |
| `thread.rs` (`core`) | the scrollback ceiling: an id held twice is one row, a window is part of the key, nothing goes below the limit, the oldest of each window goes and is **named** back, and `/boot`'s page counts towards the total |
| `roster.rs` (`doors`) | the order and the headings: heading, then rung, then nick without regard to case; the spans tile the list and the heading of an unknown sigil; the `NAMES` reading on the network's ladder; the twelve menu rows and which rank each admits; the umode switches; and **both spellings of a prefix** — a folded window's `mode` and a `/names` answer's or a `members` read's `modes` — ranked into the same column |
| `live.test.ts` | the applier, before anything moves it: a raw frame draws nothing, a refused subscription lands in the window its topic named, the relay's counters are not read twice, the same id is never drawn twice, an optimistic line is settled **in place**, a batch keeps its order, and a frame that changed nothing hands back the same room (so React does not re-render) |
| `tokens.test.ts` | the palette file itself: eighteen `[data-theme]` blocks that are exactly the ids the picker offers, each declaring the scheme the catalogue declares, each defining the same colour roles, every text ink ≥4.5:1 on every opaque ground it is printed on, the focus ring ≥3:1, and a `--canvas` that is never also its `--surface` |
| `boot.test.ts` | `/boot` → windows + threads, system lines, mode letters, "don't invent counters", junk payloads |
| `live.test.ts` | relayed frames → windows: `privmsg`/`action`/`join`/`part`/`quit`/`kick`/`nick`/`mode`/`topic`, ranks from `meta.member_modes`, a frame for a window nobody has open, the two lookup bundles, and `query_windows_list` — its numeric map key, the `target_nick` spelling, the network id kept on the window it draws, and no window invented for a network it cannot name |
| `layout.test.ts` | column clamps, "the chat never goes below 420px", keyboard steps |
| `members.test.ts` | rank order, unknown prefix, no mutation, grouping with counts, who may do what (halfop reaches voice and kick, nobody reaches upward) |
| `slash.test.ts` | the half that is still the webview's: one sentence per `NoticeCode` (`NOTICE_KEYS` is a `Record` of them, so a code without one is a compile error), with no placeholder left unfilled. The parse itself is `crates/tazzina-doors/src/slash.rs`, and its cases are pinned there |
| `rejoin.test.ts` | a rejoin PARTS before it JOINs (the order is the feature), asks nothing back when the part was refused, names the step that failed with the server's own words, and gives the key to the join only |
| `windowMenu.test.ts` | the channel menu's two rows: nothing is ever disabled, the hover says what the state is, «back in» means `/rejoin` when the client believes it is inside (a plain `/join` there is the `202` that does nothing) and `/join #chan` when it believes it is out, and a conversation gets no menu at all |
| `complete.test.ts` | Tab completes the word under the caret (not the last one), addresses a nick at the head of the line, leaves the punctuation alone (`anna,` not `anna ,`), gives only the shared prefix when several names fit, and answers `null` — so the key keeps its own meaning — when there is nothing to finish |
| `theme.test.ts` | all six ids, a unique scheme/skin pair each, `?theme=` over storage over system, the three attributes, the cycle |
| `api.test.ts` | the one rule both transports share: a **status** is a refusal and a 2xx body is the door's answer, whatever keys it carries (`compose` answers `{line, error}` on purpose); the sentence of a refusal, and `http <status>` when there is none |
| `keys.test.ts` | which modifier the hint names (`⌘` where the key exists, `Ctrl+` elsewhere) and whether a modal is on screen — the question every global shortcut asks before it fires |
| `storage.test.ts` | the document on the disk: a debounced merge of the keys that changed, a failed flush left dirty, the migration off `localStorage` once, and the answer of a merge **replacing** the cache, so a key removed in another window stays removed |
| `i18n.test.ts` | every Italian key has an English one and nothing else, no key claimed by two areas, the same `{placeholders}` in both, no empty text, `?lang=` over storage over browser over Italian, `tc` one/other |
| `network.test.ts` | the change sets the network pane sends: only the boxes that changed, `""` for a cleared one and no key at all for an untouched one (an untouched save is not a request); the answer folded back in keeps the **live** nick, because the credential carries the stored one, and keeps the network's own names; `failed` is not a state the client offers |
| `mode.test.ts` | the MODE line computed from a difference: a switch nobody touched never travels, adds go in the network's table order before removes, a value rides only the classes that take one (`-l` never carries the limit it drops, `-k` carries the key it removes), a ban list is not cleared by removing the mode, and an untouched dialog answers `null` — nothing to send |
| `isupport.test.ts` | the 005 table understood: the whole payload narrowed, an absent length read as «not advertised» and never as zero, a frame that is there and wrong dropped whole (a rank order naming a letter the map lacks included), the ranks in the network's own order with the wide default before any 005, and which mode letters take a value |

## 7. Roadmap, with acceptance criteria

0. **Portare la logica in Rust, lasciando a React solo ciò che è pixel.** Deciso: Rust possiede
   stato, protocollo, persistenza e tempo; React resta componenti, focus, tastiera, scroll, i18n
   e le API del browser (WebAuthn). Tre fasi, in ordine di rischio. *Fase 1*: i fold puri —
   `mirc` (i codici di formattazione, che la CLI stampa ancora grezzi) e `isupport` (la tabella
   005) e la riga `MODE` da costruire (`mode`) sono già in `tazzina-core` con i loro test; restano
   `members`, `banlist`, `whois`,
   `who`, `systemLine`, `recover`, `watch`, `umodes`, `alias`, `quote`, `settingsPush`, `boot`,
   `resync`, `network`, `serverFacts`, `doorError`, `complete`, `topics`, `thread`, `e2e*`.
   *Fase 2*: ~~preferenze, draft e settings su file~~ **fatta**: `prefs.rs` scrive
   `~/.config/tazzina/prefs.json` (documento `{v, entries}` di **testo**, merge per chiave,
   scrittura atomica via temporaneo, `0600`), le tre porte sono `local_prefs` in Tauri e in
   `tazzina-serve`, e `storage.ts` tiene la cache sincrona che il resto della UI legge: le
   letture restano sincrone, le scritture sono un merge con debounce di 150 ms, e un
   `localStorage` di un'installazione vecchia viene **adottato una volta sola** quando il
   file è ancora vuoto. L'unica `localStorage` rimasta è il rapporto di crash, di proposito:
   gira nel motore che sta per morire, e un debounce lo perderebbe con lui.
   *Fase 3* (in corso): il socket e il fold degli eventi in Rust — la UI riceve stato già
   ripiegato (`Applied`, la forma che `live.ts` produce oggi), e con lei spariscono `live.ts`,
   `socket.ts` e il fold di `api.ts`. **Fatto finora**: `window.rs` (i tipi `Window`/`Message`/
   `Applied` con i nomi che i componenti già leggono, camelCase, assente invece di `null`) e
   `state.rs`, il fold per i kind che sono **stato e nient'altro**: `web_session_severed`,
   `connection_state_changed`, `connection_progress`, i tre «rileggi le superfici»,
   `archive_changed`/`purged`, `keep_nick_changed`, `isupport_changed`, `own_nick_changed`,
   `channel_modes_changed`, `channel_created` e i sei che aprono o chiudono una finestra.
   Poi i kind con una riga: `message` (privmsg/action/notice, join/part/quit/kick,
   `nick_change`, `mode`, `topic`, `server_event`) più `window_counts`, `read_cursor_set`,
   `members_seeded` e `topic_changed`. La riga esce **phrased** — `event` compilato, `body`
   vuoto — perché la frase è i18n e l'orologio è del lettore; `own` lo decide il chiamante
   (`apply_as` con il proprio nick), e un part proprio chiude la finestra.
   I **digesti** stanno in `digest.rs` — le regole di lettura una volta sola, con i
   test — e `state.rs` decide solo *cosa* è un frame: `whois`/`whowas`, `names_reply`,
   `who_reply`, `lusers_bundle`, i quattro push di impostazioni (§4d: la chiave è
   sempre presente e `null` è un significato), `banlist_bundle`,
   `session_identity_changed`, `presence_error`, `bundle_hash`,
   `server_settings_changed`, `no_such_nick`, `directory_*`, `invite_ack`,
   `e2e_request(_gone)`, `e2e_message`, `e2e_incoming(_lost)`, `whois_avatar_ready`.
   Un frame che c'è ed è sbagliato torna `untouched` intero (`Frame::names_nothing`).
   Poi le righe che non sono un messaggio, tutte in `$server` tranne il `peer_away`
   (che va nella DM che riguarda, o in `$server` se non c'è): `peer_away`,
   `away_confirmed`, `e2e_send_dropped`, `recover_progress`/`recover_result`,
   `mentions_bundle` (testata, righe, e la riga del cap quando il server ne ha
   toccato uno), `links_bundle` (una riga per maglia, e una riga anche quando la
   maglia è vuota), `server_reply` (le righe del server sono il corpo, non una
   frase) e `umode_changed`/`supported_umodes_changed` sulla finestra.
   Poi `query_windows_list` (la mappa id→slug arriva come parametro: `apply_with`, perché
   un numero di rete si sa solo da `/boot`), `window_invite_declined` (la finestra
   dell'invito rifiutato se ne va, non si svuota), le tre righe di `join_failed`/
   `kicked`/`window_invited`, `opened` per la finestra che il fold fa nascere (il relay
   deve iscriversi al topic o non porterà mai una riga) e le due famiglie che l'app
   ripiega da sé (`watch`, `dcc`). Con questo il fold copre **tutti** i 66 kind di
   `live.ts`.
   `core::live` è la sessione: tiene le finestre, ripiega un frame (`apply`), e sa l'unica
   cosa che un fold non può sapere — **quali topic il relay non ha ancora**. Una finestra
   che nasce da un frame non ha topic, e senza topic non porterà mai una riga: `opened`
   diventa una iscrizione dovuta, e `drain_joins` consegna i `phx_join` da scrivere, con i
   `ref` che sono un contatore della sessione e non un numero inventato dal chiamante.
   `hello` fa il primo giro (topic dell'account per primo, poi ogni finestra, `$server` una
   volta per rete) e `reconnect` ripropone **gli stessi** topic: un reconnect non è una
   sessione nuova, e dimenticarli lascerebbe finestre mute. `live::windows_of` legge
   `/boot` una volta per entrambi i gusci: le due liste di join che Tauri e
   `tazzina-serve` tenevano separate ora sono una sola, e la sessione ricorda i topic
   invece di riscriverli — un `phx_join` ripetuto è un join che il server conta.
   Le due porte sono aperte: Tauri (`folded_line`) e `/dev/stream` in `tazzina-serve`
   emettono `{"type":"applied","applied":…}` per ogni frame e lasciano passare grezza
   solo la `phx_reply` — un frame *e* il suo ripiego che viaggiassero insieme
   raddoppierebbero ogni conteggio. La UI ha `adopt` (in `live.ts`) che rimette la union
   taggata del fold sotto i nomi che i pannelli leggono, e `phrased.ts` che scrive la
   frase di ogni `event` e legge l'orologio: le righe escono dal Rust con `body` e `time`
   vuoti proprio perché quelle due cose sono del lettore.
   Il fold TypeScript non c'è più: `live.ts` è passato da 1606 a 521 righe e tiene solo
   `adopt`, `applyLive` (le due cose che restano sue: un `error` e la `phx_reply` di un
   join), gli helper dei membri e `withLine`. I sei file di test che provavano il fold
   sono spariti con lui: quello che provavano ora è in `state.rs` — e dove mancava un
   caso (`connection_state_changed`, `keep_nick_changed`, `archive_changed`,
   `whois_avatar_ready`) il caso è stato aggiunto prima di cancellare il test.
   **Fase 3 chiusa** su tutti e tre i punti: il fold, la sessione, le porte, il flip.
   Chiuso nello stesso giro anche un buco di parità piccolo ma vero: le tre push
   `e2e_pairing_*` di §4g erano **buttate**. Ora `event.rs` le classifica,
   `digest::Frame::{PairingOffered, PairingMessage, PairingClosed}` le ripiega e la UI
   le riceve come `Applied.e2ePairing`. Il messaggio non porta payload — è un
   **campanello**: il contenuto è una lettura REST che possono fare solo le due parti,
   e la push arriva a ogni dispositivo dell'account. Forma letta da
   `Grappa.E2ePairing.Wire` (`@type e2e_pairing_*_payload`), non dedotta.
   *Fatto quando*: la UI non ha più un secondo elenco di `ERROR_TOKENS` né un fold di eventi, e
   le tre superfici (CLI, desktop, `tazzina-serve`) chiamano lo stesso codice. *Nota*: finché
   la fase 3 non è finita, la UI continua a ripiegare in TS — un kind che `state.rs` non
   conosce torna `untouched`, che è sicuro per un frame che non cambia niente e una bugia per
   uno che cambia qualcosa, quindi il flip è l'ultimo passo e non il primo.
1. ~~**Socket in the UI.**~~ **Done in the dev shell** (`/dev/socket` relays; `live.ts` folds
   frames into windows; the composer posts to `/dev/send`; backoff to 15 s). *Proven*: logged in
   from the door as `tazzina`, the thread filled from the socket, the member list came from
   `GET …/members`, and a `voice` verb sent through the relay landed as `MODE +v` with
   `member_modes`. *Left*: nothing — a reconnect asks `/boot` again and fills the hole
   (§4.14); `?after=` on a single window is still unread but no longer needed for this.
2. ~~**Verbs from the UI.**~~ **Done**: `slash.ts` parses `/op`, `/deop`, `/halfop`,
   `/dehalfop`, `/voice`, `/devoice`, `/kick`, `/ban`, `/unban`, `/mode`, `/topic`, `/help`, and
   the member menu offers what `actionsFor` allows. *Proven in the browser*: `/voice tazzina`
   produced `ha impostato +v tazzina`, `/topic ciao dal webview` appeared in the header, `/help`
   and an unknown command became local rows, plain text posted a message. The member menu was
   then rebuilt on the reference client's rule (PARITY.md §4): a fixed eight-row list — op, deop,
   halfop, dehalfop, voice, devoice, kick, ban — with the rows your rank cannot reach drawn and
   disabled, opened by right-click at the pointer and by Enter or Space on the row, and placed by
   `menu.ts` so it flips and clamps inside the viewport. *Proven in the browser*: a right-click on
   `tazzina` in `#menu-2` opened the list at the press point, a right-click at 1430,880 flipped it
   back inside, Enter put the focus on «Dai operatore», and «Dai voice» produced
   `tazzina ha impostato +v tazzina`.
2a. ~~**La porta non manda nessuno a casa di qualcun altro.**~~ **Done.** Tre cose che una critica
   della schermata di login aveva lasciato aperte, misurate sul render e non lette. (1) `SEED` non ha
   più l'host personale del manutentore: l'elenco semina **una** istanza, `PUBLIC_SERVER`
   (`https://irc.sindro.me`), e la porta si apre già compilata su quella — un indirizzo pubblico come
   predefinito è un punto di partenza, il box di una persona conosciuta solo dall'autore è una
   credenziale digitata verso uno sconosciuto. La frase «Non ne hai uno tuo? Prova sindro.me» è
   sparita con lui: ripeteva il campo che aveva già quel valore (`door.publicAsk` non esiste più, né
   in `it` né in `en`). Questo **sostituisce** la spilla descritta in 2q, che sotto il campo non c'è
   più. (2) `doorError.ts::explain` non chiude più su `{ text: raw }`: un guasto che il client non
   riconosce parla italiano (`door.errorUnknown`, che nomina l'host e dice cosa controllare) e la
   frase del trasporto finisce in `detail`, dove serve a un bug report e non a chi entra; una sonda
   fallita mette comunque il campo indirizzo in colpa, perché prima di una credenziale è l'unica cosa
   che è stata chiesta. (3) Il caret nel nick non trascina più la finestra: `autoFocus` è diventato
   `focus({ preventScroll: true })` in un effetto di montaggio, perché a zoom 200% (640×390) la
   porta si apriva già scorsa e la prima riga visibile era «Ho un link di condivisione». *Proven*:
   schermate a 640×390, 1180×780, 1280×800 e 1440×900 — a 640×390 il titolo è in cima e il campo
   indirizzo legge `https://irc.sindro.me`, a 1180×780 la card chiude a 732 su 780; `servers.test.ts`
   e `doorError.test.ts` portano il nuovo contratto (il seme è uno, e un guasto sconosciuto non cita
   il trasporto). *Aggiunta*: le due scelte che non sono una credenziale — «Entra come ospite» e
   «Sessione effimera» — stanno su una riga sola e la loro conseguenza (`door.incognitoNote`) compare
   quando la scelta è presa, non prima: da impilate erano 85px di card in più, cioè la porta di nuovo
   fuori dalla finestra a 1180×780, dove la card chiude di nuovo a 770 su 780.

2b. ~~**The nick menu, complete.**~~ **Done**: op/deop/halfop/voice/kick/ban, the two host rows,
   WHOIS and Query, all in one fixed list (`members.ts`), with the WHOIS card the host rows feed on.
   The query window is drawn by the client (`App.tsx::onQuery`) and pushed to the server as
   `open_query_window`, so the row is the server's and every other client learns it from its
   `query_windows_list` (an earlier note here claimed this build answers `unknown_event`; it
   answers `ok`, measured). *Proven in the browser*:
   right-click → «Query» on our own nick answered with the "not yourself" row, `/query pippo`
   opened and focused a window called `pippo`, a message sent there stayed (a `202` has no row to
   settle), and coming back to it cleared the count — the DM read cursor works.
   *Left*: the CTCP group (see PARITY §4).

2c. ~~**The four dead buttons.**~~ **Done.** Every control in the pane now does something:
   - «Cerca nella conversazione» opens a bar that filters the thread (`search.ts::searchThread`,
     case- and accent-blind, author and body at once), shows `n su total`, and closes on Escape;
     an empty result says so instead of borrowing the "no scrollback" line.
   - the emoji button opens a closed grid of 32 faces (`emoji.ts`) and inserts at the caret,
     where the caret was when the picker opened — not at the end.
   - the paperclip is honest: this build carries no attachments, so it writes that in the
     thread rather than doing nothing.
   - «Altre azioni» is a real menu: «Argomento…» hands a half-written `/topic ` to the composer,
     «Ricarica i membri» reads `GET members` again, «Esci dal canale» runs `/part` and is grey on
     a DM.
   *Member list*: the same `loadMembers` answers the cold start, the menu row and a window that
   comes back into view, at most once every 30 s (`memberAge`); the socket is still what keeps
   the list honest between reads. *Proven in the browser*: the search bar counted `0 su 5`,
   the grid inserted `bella 👍`, the paperclip wrote its row, the menu offered the three rows and
   «Argomento…» put `/topic ` in the composer.

2q. ~~**A public instance is a first-class server.**~~ **Done.** The door claimed «Gira sul tuo server,
   non sul nostro», which is one promise too many: this client talks to anyone's grappa, and the
   maintainer's instance (`https://irc.sindro.me`, answering `protocol_version: 68`) is one of them.
   The line became «Qualsiasi grappa: il tuo, o uno pubblico», the pitch («Un client per grappa: il
   tuo server, o un'istanza pubblica») says the same, `servers.ts` holds `PUBLIC_SERVER` and
   `SUGGESTED_SERVERS` in one place, the door offers the public instance as a chip under the address
   field (one click fills the field *and* probes it), and the first run — nothing in
   `localStorage['tazzina.server']` — now starts there instead of the developer's LAN box
   (`http://192.168.1.40:4000`, which answered only on one machine). *Proven in the browser*: with
   `tazzina.server` removed the field read `https://irc.sindro.me`, the chip drew
   «grappa 1.7.0 · protocollo 68 · floor 1 · push aes128gcm», and clicking the shortcut refilled the
   same field from a stale address.

2p. ~~**The door, made to look like a product.**~~ **Done.** Three things changed shape. The screen is
   now a header (wordmark left, language and theme right) over two panels instead of three grid
   children fighting for a row; the brand half is left-aligned — cup, tagline, three facts («Gira sul
   tuo server, non sul nostro», «Resti dentro anche quando chiudi», «Tutte le tue reti in una finestra
   sola») with the accent on the icons — and the card is 440 px of one column: title at `--font-28`,
   a hairline of accent along the top edge, a rule between «where the server is» and «who you are»,
   and **one** primary action at 46 px. (There used to be a demo behind a quiet line underneath; it
   was removed — a sample account nobody asked for is a second product to keep true.) The error
   block is two parts now: the sentence a reader can act on, then the transport's own line in mono,
   clamped to three lines (`doorError.ts` returns `{text, detail}`, which is why the locale strings
   lost their trailing `({text})`). Under 1000 px the brand panel goes and the card centres.
   *Proven in the browser*: 1440×900 in `dark`, `light` and `macos-light`, plus 900×760 for the
   stacked layout; the probe chip drew «grappa 1.7.0 · protocollo 68 · floor 1 · push aes128gcm», a
   dead name reddened the field and printed the two-part alert, a wrong password printed the refusal
   without reddening anything, and a clean address logged in.

2o. ~~**A channel's topic is a line of its own, and it survives a reload.**~~ **Done.** The topic was
   a tail on the member count and started empty on every login. *Measured*: `GET /boot` carries no
   topics at all (`channels` is `[{name, source, joined}]`, dumped from the local grappa), there is no
   REST door to ask for one, `GET /networks/:slug/channels` lists the same three fields, the channel
   topic's join reply carries only `read_cursor` and `window_counts`, and `raw TOPIC #x` is refused
   to the app by design (`command::from_json` answers `None` for it, with a test). So a topic is
   known only when the server pushes it: `topic_changed` with `{text, set_by, set_at}` — `set_by`
   arriving as a mask after a re-join. The header now draws it on its own line under the name
   (`ChatPane`, `RichText` so a link in a topic is a link), says «nessun argomento» when the server
   said `''`, says nothing while nothing is known, and puts «impostato da {nick} · {ora}» on the
   hover. `topics.ts` keeps the last answer per server/network/channel in `localStorage`
   (`tazzina.topics`, folded like IRC, capped at 400, `''` from the wire always winning over the
   book) so a reload starts with what the server last said instead of a blank line.
   *Proven in the browser*: with an empty book `#prova` showed an empty line; a `/topic` from the
   CLI drew «argomento finale con esempio.org dentro» with a working link and the hover «impostato da
   tazzina · 17:32»; `localStorage['tazzina.topics']` held it; and a full reload — new socket, no
   push — put it back from the book. *Tests*: `topics.test.ts` (key folding, mask trimming, garbage
   in storage, same book when nothing changed, `''` winning, DMs untouched).

2n. ~~**No menu row is ever grey.**~~ **Done.** `windowMenu.ts` used to disable «Rientra nel canale»
   while the window read «dentro» (`state` `joined`/`pending`/`invited`) and «Esci dal canale» while
   it read «fuori». That state is the client's *belief*: a window can keep reading «dentro» after the
   server dropped the channel, and then the one row that would fix it is grey — which is exactly
   how the row was reported, twice, as «non mi ci fa cliccare». Now both rows are always live for a
   channel (`WindowAction` has no `enabled`), and the state is said on hover instead («Risulti già
   dentro: lo chiede lo stesso al server»). A JOIN you did not need costs one request and the
   server's answer; a grey row costs the channel until a reload.
   *Proven in the browser*: on a window reading `joined`, the menu offered «Rientra nel canale» with
   the hint and no `[grigia]`; the click wrote «ho chiesto di entrare in #nuovotest1» and the row went
   `pending`, then «Esci dal canale» wrote its row and the row went `left`. *Tests*: `windowMenu`
   now checks that no row carries `enabled` for any of the six states.

2m. ~~**«Entra nel canale» non poteva più tacere.**~~ **Done.** The row on a `#channel` used to send
   `/join #name` through the composer's slash parser, from "the window on screen, or the first
   channel" — two hops, one of which could return without a word (`onSend` bails when the stage is
   not live), and a `from` that could be undefined on a DM-only screen. Now `Chat` calls
   `onJoin(window, channel)` directly: the window in view always has a network, its thread is where
   the answer belongs, and `App::onJoin` writes «ho chiesto di entrare in …» *before* the request,
   so a click always leaves a mark and a refusal leaves a second one with the reason. The lookup is
   `channels.ts::channelTarget`, which prefers the window on the network you are looking at and
   compares names the way IRC does (`sameChannel`, no case) — the same name on another network no
   longer steals the selection, and `#Prova` in a sentence finds `#prova`. *Proven in the browser*:
   a body with `#provanuova9`, right-click → «Entra nel canale», and the row
   «ho chiesto di entrare in #provanuova9» was in the thread it was clicked from while the new
   window appeared and took the focus; a second right-click on the same name offered
   «Vai al canale». *Tests*: `channelTarget` (case, same network first, a DM still has somewhere to
   send from, nothing at all).

2l. ~~**«Il nome non esiste» era la diagnosi sbagliata.**~~ **Fixed.** `EAI_NODATA` («No address
   associated with hostname») means the name exists and the answer came back empty, which is a
   resolver or a filter talking — not a missing record, and not «il DNS non conosce quel nome».
   `doorError.ts` now reads it as its own kind, before `EAI_NONAME`, and says so
   (`door.errorNoAddress`: a DNS filter — Pi-hole, a router's rebind protection — dropping a public
   name pointed at a private IP). *Measured on this machine*: `dig @1.1.1.1 grappa.kerd.dedyn.io A`
   answers `192.168.178.107`, `dig @192.168.178.101` (the Pi-hole) answers the same with `aa`, and
   `dig @192.168.178.1` — the Fritz!Box, whose IPv6 address `systemd-resolved` prefers — answers
   `NOERROR` with an empty answer section: rebind protection, a public name resolving to a private
   IP. `curl --resolve grappa.kerd.dedyn.io:443:192.168.178.107 https://…/api/config` answers
   `protocol_version: 68` with a valid `*.kerd.dedyn.io` certificate, so the server was never the
   problem. *Proven in the browser*: with the resolver as it is, the door printed «grappa.kerd.dedyn.io
   esiste, ma il resolver non gli dà nessun indirizzo…» and the English pill the same sentence.

2k. ~~**The address field takes the blame.**~~ **Done.** `doorError.ts::blamesAddress` says whether a
   failure is the address (`dns`, `unreachable`) or the credential (`401`, `403`), and the door uses
   it: the field goes `is-invalid` (danger border and label, `aria-invalid`), the caret lands in it
   with the text selected, so the next character replaces the dead name instead of landing in the
   nick that was already right. The failure is kept as the problem itself, not as its sentence
   (`explain(problem, server, tr)`), so an error still on screen is re-translated when the language
   pill flips — with `t()` it lagged one render, because the module-level language changes in an
   effect after that render. *Proven in the browser*, with `tazzina.server` at a name that no
   longer resolves: after Connetti the label read `INDIRIZZO DEL SERVER` in danger, `aria-invalid`
   was `true`, `document.activeElement` was that input with `selectionStart/End` `0..28`, the pill
   turned the same line into English, and `Input.insertText` wrote `http://127.0.0.1:4000` over
   it — then the login went through.

2j. ~~**The password can be read back.**~~ **Done.** The door's secret field carries a reveal button
   at its right edge (`EyeIcon`/`EyeOffIcon`, `aria-pressed`, label «Mostra la password» or «Mostra
   il token» depending on which door is selected), because a secret written blind is a secret typed
   wrong. `type` switches between `password` and `text` and the caret stays in the field:
   `onMouseDown` is prevented, so the button acts without taking the keyboard away. *Proven in the
   browser*: typing then clicking turned the field to `text` with the value intact and
   `document.activeElement` still the input, a second click masked it again, the shell stayed
   42 px tall, and the label followed the token door and the language.

2i. ~~**A failed login says why, and to which host.**~~ **Done.** `RestError` is
   `#[error(transparent)]` around `reqwest::Error`, whose `Display` stops at «error sending
   request for url (…)»: a name that does not resolve, a port with nobody on it and an expired
   certificate all reached the door as that one line, so «non mi fa fare il login» had no
   diagnosis in it. `tazzina_core::rest::detail` (and `RestError::detail`) walks the cause chain
   and joins it with «: » — the desktop commands and the dev shell's `Failure::rest` both print
   that now, so the wire keeps `{"error": "… : dns error: failed to lookup address
   information: …"}`. `ui/src/doorError.ts::explain` then reads the chain: a name that does not
   resolve gets its own sentence (renew the dynamic record; `http://127.0.0.1:PORTA` for the box
   at home), anything else transport-shaped gets the old one, and **both name the host**
   (`hostOf`), because the address field is remembered from the last session and a stale name in
   it is the most likely reason a login does not happen.
   *Proven in the browser*, with `localStorage['tazzina.server']` set to a name that no longer
   resolves: the door printed «grappa.kerd.dedyn.io non risolve: il DNS non conosce quel nome…»
   and the same form, with the address corrected to `http://127.0.0.1:4000`, logged in without a
   reload. *Measured*: `POST /dev/probe {"server":"https://grappa.kerd.dedyn.io"}` answers
   `{"error":"error sending request for url (…): client error (Connect): dns error: failed to
   lookup address information: No address associated with hostname"}`. *Tests*:
   `doorError.test.ts` (host extraction, dns vs unreachable, 401/403, the untouched fallback,
   English) and `rest.rs::a_failure_is_reported_with_the_cause_that_explains_it`.

2h. ~~**A channel name in a thread can be reached.**~~ **Done.** `ui/src/channels.ts::channelsIn`
   reads `#canale` and `&canale` out of a body with a rule narrow enough to leave prose alone: a
   name only starts at the beginning of the text or after a space, `(`, `[`, `<`, `"`, `'`, and it
   stops at whitespace or punctuation (`TRAILING` trims what a sentence needs), so `#prova,` is
   `#prova`. Fragments of a URL (`…/page#x`, `irc://host/#x`) and `parola#x` are not names, and a
   bare `#` seals nothing. `RichText` draws them as `.chan` spans — `role="button"`, `title`, and
   the same offer on `Enter`, because a right-click that only works with a mouse is half a rule —
   and the right-click reaches `ChannelMenu` in `Chat`, one row: «Entra nel canale» when no window
   has that name (`/join` sent in the window on screen, or in the first channel the reader has:
   the command has nowhere else to go), «Vai al canale» when it does, which just selects it. A
   name joined this way is remembered until its window appears, and that window is then the one
   on screen — asking for a channel and being left where you were reads as a failed click.
   *Proven in the browser*: `ci vediamo in #prova, ok?` was drawn as
   `<span class="chan" title="#prova">#prova</span>` plus `, ok?` — the comma stayed prose. A
   right-click on `#nuovotest9` (no window yet) offered «Entra nel canale», the click added the
   window and put it in front, and a right-click on the same name afterwards offered «Vai al
   canale», which selected it. *Tests*:
   `channels.test.ts` (sentence, punctuation, URL, bare seal, dedup, `splitChannels` recomposes
   the text).

2g. ~~**«Esci dal canale» now leaves.**~~ **Done.** The `DELETE` was going through — the local row
   «ho chiesto di uscire» is only written on a 2xx — but the window kept looking joined, because
   the state change waited for a `part` row and grappa answers a PART by dropping the channel from
   `/boot.channels` without a user-topic event. The 202 is applied to the window itself: first as
   `state: 'left'` (`markLeft`), then — because a row reading `fuori` for a channel you are out of
   looked like a window still joined, and `/boot` dropped it at the next cold boot and not before —
   as `thread.ts::dropWindow`, which takes the window and its rows away (§4.21). *Proven in the
   browser*: joined `#via6`, «Esci dal canale» — 1.2 s later the row was gone from the list and the
   focus had moved to the row above; the channel was in the archive.

2g0. ~~**«Rientra nel canale» answers at once too.**~~ **Done.** Same shape as the row above, the other
   direction: `POST /networks/:slug/channels` answers `202`, and a window that keeps reading `fuori`
   after you asked to come back looks like a button that does nothing. `thread.ts::markPending`
   writes `pending` on the 202; `window_pending` and `joined` still rule when they arrive.
   *Proven in the browser*: leaving `#re1` then «Rientra nel canale» sent `POST /dev/join` and the row
   read `RE|#re1|in corso|1 membro` within four seconds.
   ~~A grey «Rientra» is not a broken button: it means the client believes you are in the channel.~~
   **Wrong, and paid for twice** — see 2n: the belief goes stale and the grey row is then the only
   way back in, greyed out.

2f. ~~**The caret is already where you write.**~~ **Done.** Choosing a window puts the focus in the
   composer (`ChatPane` is keyed by window id, so the mount effect runs once per switch); the
   thread search, when it is open, keeps the keyboard because it is what the reader just asked
   for. *Proven in the browser*: after login `document.activeElement` was the composer textarea,
   clicking `#prova` brought it back there, `Input.insertText` landed in the draft with no click,
   and `Ctrl+F` moved the focus to the search field.

2e. ~~**The settings screen.**~~ **Done.** The old dialog was two hand-written radio groups; the new
   one is a shell around `ui/src/preferences.ts`, where the settings are data: 3 groups
   (Aspetto, Conversazioni, Avvisi), 5 rows today (tema con 6 palette, lingua, ordine, forma
   della lista, avvisi sulle menzioni), one JSON map of values and one `onChange`. Adding a
   setting is one entry there and one branch in `Chat` — the markup does not change, which is
   what "ready for many" means. The screen has a search across label, note, choice labels and
   the group's own name (`filterPreferences`, tested), a rail that drops groups with no match,
   segmented choices, a real `role="switch"` for the notification preference, and the count of
   rows in the footer. Every group and every row carries a glyph from `Icons.tsx`, chosen by id in
   `preferences.ts` (`palette`, `globe`, `sort`, `layout`, `bell`, `list`) and drawn through
   `components/settingIcons.tsx`; five of them were added for this screen in the same 24px, 1.6
   stroke style, and a test fails if a row ever asks for a glyph that does not exist.
   A row with more than three values is a dropdown, not a row of pills (`INLINE_LIMIT`,
   `usesMenu`): the theme's six palettes open from one line, while the two-value rows stay
   segmented. *Proven in the browser*: one `select` in the Aspetto group listing all six themes,
   the language still two pills, and picking `irssi chiaro` from the dropdown set
   `data-theme="irssiLight"`.
   *Proven in the browser*: the rail offered «Aspetto* / Conversazioni / Avvisi», the pane showed
   «Tema» and «Lingua», typing «menzioni» left only the Avvisi group with its one row, the switch
   turned `aria-checked` to `false` and wrote `"notify":false` into `tazzina.display`, and
   «Giorno» switched the theme to `light`.
   *Left*: everything else a big settings screen eventually holds — fonts, density, sounds, per
   network rows — but each is now one entry in that list, not a new dialog.

2d1. ~~**The menu on a channel.**~~ **Done.** A right-click on a row in the list used to open the
   *webview's own* menu, whose «Ricarica» reloads the page: the session goes away and the reader
   lands on the door, which is exactly what a right-click on a channel must never do. Now
   `main.tsx` blocks `contextmenu` everywhere except in a text field (copy and paste is the one
   thing the native menu is good at), and a channel row opens `WindowMenu` — «Esci dal canale» and
   «Rientra nel canale», one of the two enabled at a time (`windowMenu.ts`, so the rule is a test
   and not a click). The rows run the same slash commands the composer would: `/part` and
   `/join #name`. *Proven in the browser*: right-click offered the two rows with «Rientra» grey;
   «Esci» turned the row to `fuori`; the next right-click enabled «Rientra» and greyed «Esci»;
   «Rientra» put it back to `in corso`.

2d0. ~~**NOTICE, the field that does work.**~~ **Done**: `rest::send_notice` (same door as a message,
   plus `notice_target`), carried by `/dev/notice` in the dev shell and by `notice` in the
   desktop commands, typed as `/notice #canale testo` or `/notice nick testo`. The target is
   mandatory because the alternative — guessing where the nick ends and the sentence begins —
   turned `/notice ciao a tutti` into a notice to `ciao`. *Proven against the local grappa*:
   `POST /dev/notice` with a bogus token answered `401` (the route is wired), and
   `/notice #tazzina ciao dal notice` drew its row at 14:59.

2d. ~~**Keys and the commands that were missing.**~~ **Done.** `Alt+↑`/`Alt+↓` walk the same
   list the sidebar draws (`orderWindows`, so pinned first and the chosen order), wrapping at
   both ends; `Ctrl/⌘+F` opens the thread search and `Esc` closes what is on top (panels
   first, then the search). `/whois` and its alias `/who` ask the server about a person;
   `/names` writes the member list the client already holds, no request; `/list` says the
   protocol has no such verb instead of inventing one. *Proven in the browser*: `Alt+↓` moved
   from `#menu-2` to `#tazzina` and `Alt+↑` back, `Ctrl+F` opened the bar and `Esc` closed it,
   `/names` wrote `#menu-2: @tazzina`, `/list` answered with its notice, `/whois tazzina`
   painted the card.

3. ~~**The Tauri shell.**~~ **Compiles, launches and draws.** Fifteen commands (NOTICE joined), the
   socket as a Rust task feeding a `tauri::ipc::Channel`, and one reducer for both transports
   (`ui/src/socket.ts` picks one). The window was black on Linux — the DMABUF bug in §5.24 — and now
   starts painted without any variable to export.
   Two things were broken and are fixed: `beforeDevCommand` said `npm run dev` while tauri-cli 2.12.6
   runs an hook in the **app directory** — the parent of `src-tauri`, where there is no
   `package.json` — so `cargo tauri dev` died on `ENOENT …/tazzina/package.json`; it says
   `npm --prefix ui run dev` now, and `beforeBuildCommand` the same, because the same rule applies to
   it. (An earlier note here claimed Tauri ran the hook *inside* `ui/`; that was wrong, and the error
   message's own path is what says so.) Also fixed: Tauri's
   default argument naming is camelCase, so `read_cursor` wanted `messageId` while the webview sent
   `message_id` — the desktop cursor never moved and nothing said so. Every command is now
   `#[tauri::command(rename_all = "snake_case")]` and `socket_start` sends `on_line`, which makes one
   payload shape for the IPC and for the dev shell's `/dev/*`. `every_command_reads_snake_case_arguments`
   in `src-tauri/src/lib.rs` is the guard: it reads that file because no other test can see the boundary.
   *Left*: a human still has to log in from the window and press send — this box has no screenshot tool
   and the window is a Wayland surface, so the click-through cannot be automated from here. Window
   The deep-link is not written.

3b. ~~**Tray, close-to-tray, notifications.**~~ **Done, and one of them is proven.**
   `TrayIconBuilder` with a two-row menu («Mostra tazzina», «Esci»): closing the window hides it
   instead of quitting, but only when the icon really made it onto the desktop — `TRAY_READY` is
   set after `tray.build`, so a session without a tray keeps a working close button instead of an
   unreachable window. *Proven*: the rebuilt app logs `libayatana-appindicator` registering and
   starts without a panic, which is the tray being created; the two menu rows still need a hand.
   Notifications are decided in the UI (`ui/src/notify.ts`: a spoken line, not yours, naming you,
   in a window that is not on screen and not muted) and raised by the `notify` command through
   `tauri-plugin-notification`; the dev shell answers `/dev/notify` and drops it, so the browser
   path stays one shape. *Proven by test*: `mentions` treats a nick as a word (`tazzinaro` is not
   a mention), and `shouldNotify` says no for your own line, a muted window and a visible app.
   The tray's two rows follow the app's language too: `tray_labels` spells them in `it` or `en`,
   and the `set_locale` command re-spells the live menu items when the reader switches, because a
   menu stuck in one language beside a window that changed is a menu that looks bolted on.
4. ~~**`/me`.**~~ **Done in both shells**: the badge is `/me`'s `badge_count`, the per-window
   counters land on their windows, opening a window POSTs the cursor for its newest row, and
   the thread pages back with `?before=` — the button now says how many rows are left, because
   the count (`?after=0`, §3) is a fact and a short page was a guess. *Left*: the live
   `window_counts` / `read_cursor_set` pushes are not folded in yet, so a badge that moves
   while the socket is open still needs a reload.
5. ~~**Window state, join and part.**~~ **Done**: `window_pending`, `joined`, `join_failed`,
   `kicked` and `window_invited` are folded in on the user topic, `/join` and `/part` go through
   `POST`/`DELETE /channels`, a window learned that way gets its topic subscribed with an `open`
   control line, and your own PART row takes the window out of the list (there is no user-topic
   event for it — grappa only drops the channel from `/boot.channels`, §4.21). Live `window_counts`,
   `read_cursor_set` and `members_seeded` are folded too, a refused verb leaves a row, and
   `web_session_severed` returns to the door; `/names` asks the server and replaces the roster
   (`names_reply`, §3), and a refusal taken on another device (`window_invite_declined`) takes
   the `invited` window out of the list. *Left*: a button on an invite banner — the two answers
   exist as `/join` and `/decline`, not as buttons.
6. **Media.** `POST /api/uploads`, `infer` on the bytes, thumbnails with `image`, `<media://>`
   cache with Range. *Done when*: pasting an image uploads it, posts the link, and the preview
   renders from local cache with no reload. **In progress**: paperclip and paste upload
   (`rest::upload_b64`, bytes base64 so both shells share one shape), the link is posted through
   the ordinary send path, and `/uploads/<slug>` links in any body draw the attachment card as an
   external link (never embedded — §4.8). *Proven in the browser*: picking `pixel.png` wrote
   «Carico pixel.png…», then the echo row with the card `i4tlh4….png · PNG`. *Left*: thumbnails
   and the local cache preview; the wire carries no `attachment` field in this build (measured:
   a body that is only the URL comes back a plain `privmsg`), so the card is derived from the
   link path.
7. **The shell, made an app.** Window state, tray, close-to-tray, notifications with a deep-link
   to the message, and a signed bundle (`cargo tauri build`). *Done when*: closing the window
   leaves the tray, a mention raises a notification that focuses the right window, and the shell
   still never touches the network.
8. **End-to-end encryption.** vodozemac, pairing, SAS, and the JSON conformance corpus from
   `cicchetto/src/lib/e2e/vectors/`. *Done when*: the corpus is green and a DM with a second
   account decrypts.

9. ~~**Le lingue.**~~ **Done**: every visible string lives in `ui/src/locales/*` as an
   Italian/English pair (`i18n.ts`, `useT()` in components, `t()`/`tc()` elsewhere), the door
   carries a two-word pill in its header, and the settings panel opens with the same pill next to its
   title — above the fold at 640 px, because a reader who cannot read the panel must not have to
   scroll to find the language. The choice is stored under `tazzina.locale` and sets `<html lang>`. *Proven in the browser*: `?lang=en` opened the door in
   English («Sign in to your bouncer»), the pill switched it back live, the settings block switched
   the shell to «protocol 68 · Message #menu-2 · Enter to send · Shift+Enter for a new line», and a
   reload kept English. *Left*: the system lines already sitting in a thread (`boot.ts`, `live.ts`)
   were written in the language active when they arrived — they are messages, not chrome, and
   re-translating them needs the row's `kind`/`meta` kept on `Message`.

## 8. Unknowns worth resolving first

- ~~Does `/boot.heads` list every window, or only those with history?~~ **Answered** (§3): only
  the channels that have history. `$server` is not there at all, so a network's window asks
  `history` for its newest page when it opens.
- What exactly do `window_counts.severity` values mean, and how do DMs count versus channels?
- ~~Pagination: `?before=` / `?after=` shapes, and `/messages/count` thresholds — contract §5i/§5e.~~
  **Answered** (§3): the six cursors are one mutually exclusive set, the id ones are row ids and
  the time ones epoch **milliseconds**; `count` is the raw threshold *own rows included*, while
  the display split (`messages` + `events`) excludes them — so the split is never the count with
  another name, and a `cap` answers `{count}` alone.
- ~~The upload door~~ **Answered**: multipart field `file` + optional `expire` (seconds, default
  ~24 h); 201 `{url, slug, expires_at}`, 413 `file_too_large {max_bytes: 10485760}`, 415
  `unsupported_media_type`. `/uploads/:slug` answers inline with the inferred content-type,
  `accept-ranges` and `cache-control: public` — images can render same-origin, CSP permitting.
- Presence muting (`{"presence": false}` join param) needs `protocol_version >= 7`; not used yet.
- Whether a per-client token (`POST /me/client-tokens`) logs in through the same door as a password
  on a real deployment: on paper yes (the token goes in the `password` field).

### The three modules that existed twice, and what each one needed

Measured 2026-12-01, at `106e7fc`, after the parity audit named them.

- **`isupport` — folded once, and its derivations too.** The fold was already `state.rs:216`;
  `ui/src/isupport.ts::foldIsupport` had no production caller and is deleted. The five *readers*
  followed the same road: `with_mirc` now resolves, for every window that carries the table, the
  two things a screen derives from it — `ranks` (the network's own order, highest first) and
  `modes` (`{letter, kind, takesArgument}`) — so `ranksOf`, `channelModes` and `takesArgument`
  are gone from the webview, and `prefixIn`/`modeOfSigil` were deleted outright: their only caller
  was their own test. What stays in `ui/src/isupport.ts` is the `Isupport` type and
  `DEFAULT_RANKS`, which is a fallback for a network that has not spoken yet, not a derivation.
- **`mirc` — one copy now, and it is the Rust one.** `crates/tazzina-core/src/mirc.rs` was dead
  code (nothing referenced it but `pub mod mirc;`) while the live copy was `ui/src/mirc.ts`. The
  rows reach both shells as ready-made JSON strings, so the runs could not be filled at the socket
  without parsing every frame; the seam found instead is `tazzina_doors::with_mirc`: it walks the
  **boot payload** and the **`applied` value** — the two places a row becomes JSON for the webview
  — and adds `runs` + `plain` to every row and `topicRuns` + `topicPlain` to every window. `148`
  bodies are therefore resolved once, in Rust, where the nine tests of `mirc.rs` already pinned the
  grammar; `ui/src/mirc.ts` and its thirteen tests are gone, and `RichText` draws runs it is
  handed. A locally composed row (an echo, a notice) carries no runs and is drawn as one bare
  run, which is correct: it is this client's own sentence and has no sender's codes in it.
- **`slash`: the vocabulary was written three times** — `command.rs`'s `match`, `verb_from` in
  `tazzina-serve`, and `ui/src/slash.ts`'s hand-kept list. Now `command::VERBS` is the list
  `from_json` itself gates on (a `match` arm missing from it is dead, and a test reads this file to
  prove the two agree), and `tazzina_doors::slash` classifies a typed line: the words, the masks it
  expands, the grant it names and the code a missing argument earns. `ui/src/slash.ts` went from 362
  to 135 lines and keeps only what a catalogue owns — `helpText` and the `code → sentence` map.
  Enter goes through the door (`slash::parse`), Tab through the same table (`slash::commands`), so
  completion cannot name a word the parser refuses.
- **`theme`: the token model is validated where the server validates it.** `POST /themes` takes the
  whole model or nothing, and its refusal is a `422` that names no field. `theme_model.rs` now holds
  the 27 keys with their defaults, the eight families, the hex expansion, the draft and
  `sanitize`, and the `theme` door calls it **before** the request and dresses the answer with
  `with_theme_model` (the closed vocabulary, the builtin background keys, and on every row the
  `draft` it opens on and the `variables` it applies). `themeDraft.ts` and `serverTheme.ts` went
  from 430 to 260 lines: what stays is the DOM write and the palette keys of `tokens.css`.
- **`roster`: an order is not a render.** `members.ts` sorted and grouped at every paint, and
  `actionsFor` asked the same policy per menu. `roster::with_roster` — chained to `with_mirc` as
  `tazzina_doors::dress`, so a shell cannot apply one and forget the other — visits every window
  once and writes `members` ordered (heading, rung, nick), `roster.groups` as spans of that order,
  `roster.names` as the `NAMES` reading, `roster.menu` as the policy (`atMost`) and `umodeRows` for
  the switches. The member menu's *decision* still needs the reader's own rank, which is not in the
  frame the shells hand over: it travels as `atMost` and `roster::allowed` is pinned by tests.
  `members`, `names` and `umodes` lost `RANK`, `rank_of`, `bucket_of`, `sort_members`,
  `group_members`, `actions_for`, `umode_rows` and `umodes_line`; the REST answer of the `members`
  door is dressed through the same walker, so the cold start opens on a grouped column. **A prefix
  has two spellings and the walker reads both**: a folded window says `mode`, a `/names` answer and
  a `members` read say `modes` — the `353`'s seals, a set, since voice plus half-op is two letters
  and one rung — so `roster::mode_of` takes the highest of the set in the network's order
  (`isupport::prefix_in`) and both sort into the same column. A `/names` answer is walked like a
  window too (an object with a `channel` and a `members` array): it replaces one window's list
  whole, so it arrives ordered, runged, with the spans and the gate `App.tsx` adopts as the
  window's own.
- **`compose`: four things the composer built, and one of them was dead in Rust.** A channel's
  mode line was `tazzina_core::mode::command` in Rust with **no caller**, while the live copy was
  `ui/src/mode.ts` — and it re-read the 005 table, which `with_mirc` had already resolved. A reply's
  shape, an alias expansion (a cycle is an error naming the chain, not a hang) and the DCC fold are
  wire facts too. They are one door, `compose(kind, …)`, because they are one subject: the reader's
  own input, which cannot be decorated in advance. `with_mode_rows` joins `dress`. What stays is the
  buffer — the draft, the caret, the map between two reads — and the clock in the two dialogs.
- **`numerics`: a reader is not a view.** `/who` re-applied ten orders per click, the WHOIS card
  recomposed the same facts per render, and `serverFacts.ts` was a second `digest::facts_of`.
  `with_numerics` decorates the frames where they enter: every WHO row carries its position in each
  of the ten orders (so a header click sorts integers), a WHOIS bundle carries `facts`, a banlist
  entry carries its mask, and a window's 005 carries `listLetters`. `/api/server-settings` answers
  the same shape the push already used. What did not move is `network.ts`: it projects a row into
  the form the reader is typing, and a seam that missed would send `""` — «clear» — on every field.
- **`e2e`: a line arrives where it was sent.** Three readers of the engine's answer became seams —
  `with_e2e_pass` (rows carry the window they belong to, plus the four notes), `with_e2e_devices`
  (`label`, `lastSeen`) and `with_consent` (the order, and per row what it means and what it offers,
  including the reading it takes once its deadline passes). The clock stayed: this workspace has no
  date parser and no clock, `expires_at` is an RFC3339 string, and a row re-decided on every
  keystroke cannot wait for a command boundary — so `lapsed` is the one comparison left in
  `e2eRequests.ts`, and it compares against what Rust already wrote. Every sentence is still a
  catalogue key.
- **Two pieces the last round left open, and both are one seam each.** (a) The `/part`
  landing (§5.119) still knows only the order and the layout, because the search box and the
  network tab are `Chat`'s state, not `App`'s: either that pair rises into `App` and lands
  with `drawnWindows`, or the landing moves inside `Chat`, which is the component that
  already holds them. (b) «Fidati di questa chiave» **on the key alarm itself** (§5.124) is a
  button inside the note renderer, not in the E2E pane: the pane offers `verify`/`forget`
  per device, and the row that says «questa chiave non è quella di prima» still has no
  answer on it.

- **`userhost` was never a duplicate.** `ui/src/userhost.ts` speaks the `resolve_userhost` control
  line on the socket and decodes the `phx_reply`; in the browser shell that socket belongs to the
  webview, while `userhost.rs` does the same job for the CLI and the native shell. Same protocol,
  different transport — the shape both sides must agree on is the ask and the two tokens
  (`not_cached`, `invalid_nick`), not the code.


### Where the next session starts

Measured 2026-12-01, at `6ed86c3`. Six areas left the webview in two rounds (`slash`, `theme`,
`roster`, then `compose`, `numerics`, `e2e`); `ui/src` went from 25502 to 24859 lines of
non-test TypeScript, its tests from 685 cases to 534, and `crates/tazzina-doors` from a handful
of `pub fn` to 8127 lines with 174 tests.

**What stays, and it is not an oversight.** The i18n catalogues (`ui/src/locales`, 1937 lines);
`api.ts` as the typed surface over the doors; and the four things a browser alone can do or hold —
the socket and the `EventSource` (`live.ts`, `socket.ts`), `storage.ts` and `drafts.ts`
(`localStorage`), `passkeys.ts` and `pushSubscribe.ts` (WebAuthn, Push API), the DOM writes of the
theme layer, `displayPrefs.ts`'s date and clock formatting (the reader's locale), and `lapsed` in
`e2eRequests.ts` (there is no clock and no RFC3339 parser in this workspace). The buffer — draft,
caret, the alias map between two reads — is state, not a derivation.

**The candidates are closed, and the flip is in place.** Measured after the two rounds below:
`boot.ts` walks nothing, `rejoin.ts` is gone, and every frame — on both transports — is folded by
`tazzina-core::state`; the webview receives an `applied` line and `src-tauri/src/lib.rs::folded_lines`
/ `tazzina-serve`'s relay are the only places a frame is read. The last derivation that was still in
the webview, the `window_counts` snapshot of a channel subscription's **reply**, is
`state::join_reply` now, and `live.ts::foldCounts` went with it: a reply reaches the shell only for
the refusal it may carry, which is a sentence.

So `live.ts` and `socket.ts` stay, and no longer for a reason of timing: `socket.ts` is the browser's
`WebSocket` to the relay, and `live.ts::adopt` is the translation of Rust's `Applied` into the shape
the components read (plus `phrased`, which is the catalogue). Both are transport and copy.

**What is left is not a fold, and the vocabulary is checked.** A kind `state.rs` does not name comes
back `untouched` — safe for a frame that changes nothing, a silent lie for one that changes something.
The list of kinds lives in `vjt/grappa-irc`, `docs/CLIENT_PROTOCOL.md` §9 (68 kinds, held by their CI
gate), and it is now **in this tree** as `state::tests::INVENTORY`: every one of the 68 reaches an arm,
asserted by `every_kind_the_protocol_document_lists_is_named_by_the_fold`. When upstream adds a kind,
that test is where the list gets updated.

The measurement stays as the second line of defence: the fallthrough calls `note_unknown`, which prints
«tazzina: kind … is not folded by this build» — naming the kind — **once per kind per process** on
stderr, and `state::unknown_kinds()` answers the sorted set. A session against a live server with
`cargo run` therefore also reports what the document forgot.

The rest of the plan is unchanged and is written below: the four modules that remain are state, and
they move only with the room.

**The candidates, as they were, for the record.** *First round below; the list is now exhausted.*

- ~~`boot.ts` assembles `/boot`~~ **Done, and the rows are shaped by the fold too.**
  `crates/tazzina-doors/src/boot_fold.rs::with_boot` runs **inside the boot door**, so the walk
  happens on the trip a cold start already pays for: which windows exist (declared channels, DMs
  that only have history, the `$server` window per network), what kind each is, the network id that
  only `/boot` holds, the order (`lastAt`, then the name without regard to case), and the
  `server_event` with nothing to say dropped. It answers **`messages`** — one shaped row per line,
  through `state::row_to_message`, which is the same function the socket path uses, so a row from
  history and a row that arrives live cannot disagree about what a row is. `plain`/`runs`, which
  `with_mirc` resolved on the raw payload, are carried across by the shaper: `Message` has no field
  for them and a shaper that dropped them would draw `\u{2}` in the middle of a body.
  `conversationFrom(assembly)` is left with the half the catalogue owns — the sentence of a system
  row and the clock of every row, written by `phrased` — and one rule that needs that catalogue: a
  row with an empty body and an event nobody can phrase is not a row. That rule is only as honest
  as the fold that feeds it: a row whose kind the fold forgot to compile (`join`, `part`, `quit`,
  the whole phrased family) is a row the UI cannot draw, which is §5.51. `rowToMessage` and
  `readableRow` are gone; `clockOf` moved to `displayPrefs.ts`, where the clock formats live, so
  `boot.ts` and `phrased.ts` are no longer a cycle. `phrased`'s `phrase` falls through to
  `systemLine`, so a boot row and a socket row are phrased by one call.
- ~~**What still hands the shell raw rows**: the history page and the echo of a send.~~
  **Done**: `tazzina_doors::room` — `page(nick, window, rows)` and `echo(nick, window, row)` — shapes
  both where the room lives, with `state::row_to_message` again, so a page arrives with the order a
  thread reads (the server answers newest first and the door reverses it), without the rows that are
  not rows, and with every body's `runs` already resolved. `own` is a comparison with the session's
  nick, and the three doors (`history`, `send`, `notice`) are handed it as `nick` by the caller: a
  shell comparing nicks again was a second copy of the rule. `history` answers `{messages, count}` —
  `count` is the page's, before a row was dropped, because «was this page full?» is a question about
  the page. `boot.ts::rowMessage` and the `WireRow` type are gone; `thread.ts::threadPage` is
  `mergePage` (dedupe by id, nothing else) and `pageExhausted` takes that count.
- **`resync.ts`, `thread.ts`, `settings.ts`, `topics.ts` are not doors.** They were listed here as
  "the parts that are pure have not been separated"; measured, the pure part is not the expensive
  part. `mergeBoot` takes the whole conversation and hands it back, `thread.ts::settle`/`trimThread`
  run on every commit, `settings.ts::orderWindows` on every render, `topics.ts` on every
  `topic_changed`. A door for any of them is a second copy of the room across IPC — the cost the
  migration exists to remove. Their home is **the flip**, where the state itself moves and the
  operation disappears with it.
- ~~`rejoin.ts`~~ **Done**, and it was the only door left in that list. `tazzina_doors::rejoin`
  holds the order (PART answers, then JOIN): the JOIN races the ircd otherwise, and that is a fact
  about the server, not a preference of the webview. The answer names the step that was refused
  (`{ok: false, step, text}`) instead of being one refusal, because the caller prints two different
  sentences. Its four TypeScript tests went with the module; the order they pinned is now the line
  order of one `async fn`, and only a live server can exercise it.
- **The other six stay, and each for a reason that is not «not yet».** `menu.ts` (57) is layout
  arithmetic on numbers the caller measured — presentation, like `theme.ts`'s palettes.
  `upload.ts` (79) recognises a file link in a body and runs on every render that draws one.
  `directoryScan.ts` (56) folds `directory_progress`/`_complete`/`_failed` and `watch.ts` (90) folds
  `notify_list`/`presence_*`: per frame, so they are the same story as `topics.ts` and belong to the
  flip. `recover.ts` (89) is «the copy and only the copy» — steps and reasons are the server's, the
  words are the catalogue's, and the catalogue stays. `serverBook.ts` (77) is a `localStorage`
  address book.

The rule that held across both rounds, and that the next one should keep: a seam decorates the
frame where it enters (one walk, no per-render cost), a door is for the reader's own input (which
cannot be decorated in advance), and anything that would need a *synchronous* answer at mount stays
where it is — that is exactly why the six palettes of `theme.ts` never moved.

### The room: one array, and the cards are rows too

Decided 2026-12-01, after the fold was done and `thread.ts` was the last thing standing.

The webview holds the room itself (`App.tsx`'s `room.messages`), read at thirty-five places, and
five of them *append* a row this client composes: the WHOIS card, the banlist, a mentions reply, an
e2e request, a DCC offer. Two ways to move the room into Rust, and the difference is where the seam
lands:

- an **overlay** — Rust keeps the rows, the shell draws its own array plus the session's — leaves a
  merge between two sources at the hottest render point there is, and it stays there for ever;
- **the card is a row** — one `Message` with an `event` and an empty `body`, walked to Rust like
  every other row, the sentence written by `phrased` at render — keeps **one** array, so paging,
  search, unread counts and the language switch at runtime (a card re-read when the reader switches
  language) all have a single source.

The second, and it is the rule already written above: a row carries the event, the words are the
catalogue's. `core::thread::Thread` therefore holds the rows themselves and not only their ids:
`push`/`append`/`prepend` (a page asked twice is one page), `rows_of(window)` and
`page(window, before, limit)` — the anchor is a row id the shell already draws — while `trim` keeps
answering the ids the ceiling let go, because the shell can only forget a row the session names.
`Live::seed` hands `/boot`'s rows in as bare rows (window, id, author, instant): the words come with
the flip, not before.

The order, then, and each step is a commit of its own: ~~`boot_fold` ships `messages`~~ **done**,
~~the history page and the send echo shape their rows~~ **done**, so `conversationFrom` only phrases
and no wire row reaches the webview at all; and ~~the room is reachable from a command~~ **done**
(`room_page`). Next: `room.messages` becomes a page read from that door instead of an array the shell
grows, then `thread.ts`, `resync.ts`, `settings.ts` and `topics.ts` are deleted.

**The room is shared, and that is the plumbing the flip needed.** The relay is the only place a frame
is read, so it is the only place that *has* the rows — and until now it owned them privately, which
made "give me the page before this row" unanswerable from anywhere else. Both shells now build the
session's `Live` inside a `Mutex` and publish it: `src-tauri`'s `Rooms` state and `tazzina-serve`'s
registry keyed by login (with a `Drop` guard that removes the entry only if it is still its own, since
a reconnect registers a new room before the old task ends). The lock is held for one fold, or one
page, and never across an await.

**The one thing that blocks the swap, measured.** The rows in the shell's array are of two kinds, and
only one of them is the server's. Five sites append this client's own sentences — the WHOIS card, the
banlist/mentions cards, the e2e and DCC offers, `systemRow`'s `rifiutato:` lines — with an id of the
form `local-<ms>-<what>`, the asking window's id, `kind: 'system'` and an `event`. They are in no
archive: a window's page comes back from `room_page` without them, so a shell that swapped
`room.messages` for a page would watch its cards disappear on the next window switch. That is why
decision B (above) says the card is a row too: until local rows live where the room lives, the sweep
of the eleven write sites is not mechanical.

~~Two commits, in this order: first the local rows get a home of their own, then the swap.~~ **The
first one is done**: `App` holds two lists — `room.messages` (the archive's rows, what a page will
replace) and `local` (this client's own: the five cards, `say`'s refusals, the line typed before the
server answers) — and one `useMemo` joins them for the thread, server rows first. The order is the
merge's, not each call site's, which is the point: the local rows are always written *now*, so the
end of the thread is their place, and «carica i precedenti» prepending above them is what keeps them
there. A window that goes takes its local rows with it (`local.filter(... windowId ...)`), because a
channel joined again later has the same id and a card about the visit before would be a row about a
conversation that no longer exists. `sendText` is the one place that touches both: the optimistic
line is local, the server's echo is not, so the reply settles the room's rows and forgets the local
one — and a `202` (no row) leaves the local line where it is, which is what the reader typed.

**`local` gets a ceiling too, and the rows that are the only copy are exempt.** It was the last
array in the shell that grew without one: a card or a refusal stayed for as long as the window
lived. `thread.ts::capLocal` keeps the newest 50 per window of the half that can be asked for
again, and keeps **everything** that exists nowhere else — the line typed but not answered (a `202`
carries no row, so nothing will bring it back) and the decrypted line (grappa holds the cipher, so
no page can). `thread.ts::isOnlyCopy` is the one place that rule is written; the sealed row's twin
and the cards keep their own rules.

**The sealed row and its twin, paired by `msgid` (done).** An encrypted line reaches the archive
as a CTCP frame in the body — `\x01E2E <VERB> <msgid> <i>/<n> <from> <to> <chunk>\x01`, measured in
`core::e2e`'s own grammar — so `state::row_to_message` now reads it (`e2e::parse_frame`) and ships the
row **sealed**: empty body, `event.kind = "e2e_sealed"`, and `meta.msgid` plus the frame's verb and
counters. The plaintext arrives from the engine as a local row carrying `event.kind = "e2e_plain"` and
the same `meta.msgid`, and `thread.ts::withoutSealedTwins` drops the sealed row **only when its twin is
here**: a sealed row with no twin stays on screen as «messaggio cifrato», because a message this device
cannot open is a fact, while the same message drawn twice is a bug.

**The decrypted line is the third species, and it is local too.** `landE2e` used to append its row to
`room.messages` with an id of `e2e-<peer>-<msgid>`; it goes to `local` now, for the reason cicchetto's
`lib/e2e/chatStore.ts` writes its own chats to a device-local, sealed store: grappa holds the
ciphertext, and a message "once decrypted and acknowledged exists nowhere else". A page that came
back from `room_page` would carry the cipher, not the plaintext. The pairing — the archive's sealed row against the decrypted
line — is the paragraph above: `meta.msgid` on both sides, and the sealed one hidden when its twin is
here.

`room_page` (a Tauri command and a `/dev/room_page` route) answers a full page from the session when
it holds one and asks the archive — then **keeps** what came back, through `Live::keep`, where the
ceiling counts it — when it does not. A short page is the signal, so the cache running out is an
ordinary answer and not a miss. Two facts are the reason this is a door and not a cache layer in the
shell: the anchor is a row the reader draws (an id the session minted from the server), and the
ceiling must apply to what a page brings exactly as it applies to what the socket did.

**A seeded row is shaped, not bare (bug, fixed).** `Live::seed` used to put `/boot`'s rows into the
session as `Message::bare` — window, id, author, instant. That was enough while the shell drew `/boot`'s
own `messages` and only the ceiling counted the session's rows; the moment `room_page` began answering
**pages**, those bare rows became what the reader saw: a nickname and a clock, no sentences. `seed` now
runs the same `state::row_to_message` the door does, and the pinning test is
`live::tests::what_boot_seeds_is_a_drawable_row_and_not_a_bare_id`.

**The swap, and the shape it leaves (done).** `room.messages` is no longer the room grown row by row: it
is **the page of the window being read**, and only that. `App`'s `onRead` — which `Chat` already calls on
every change of the active window — asks `room_page` for it, and the answer **replaces** what the room
held: the rows of the window the reader just left are a page nobody is looking at, and holding them was
the whole cost the migration set out to remove. Clicking the window already open changes nothing, which
is what makes the guard one `some(...)` and not a set of ids asked for. Two consequences worth naming:
`/boot` still seeds every window's first page — that is what makes the first paint instant — and the
first `onRead` narrows it to one; and the re-`/boot` of a socket that came back (`resync.ts`'s
`mergeBoot`) merges every window's rows and is then filtered to the reading one, because a merge that
brought back the dead pages would undo the swap on every reconnect.

**And the cache the swap needs (measured as slowness, fixed).** One window's page means a click on the
window just left is a round trip before a single row appears — which is exactly how «i messaggi vengono
caricati molto lenti» showed up. `App` keeps a `Map` of the pages this session has already drawn (one
page per window, 50 rows, freed when the window goes), paints from it at once, and lets the request that
follows correct it. The request is therefore always made — a window read while the reader was elsewhere
has rows this client never appended, because `live.ts` appends only to the window being read — and the
`paging` set keeps a double click from asking twice. A page that lands after the reader has moved on goes
into the cache and not onto the screen.

What is left in the shell is then one array of one window, plus `local` (the client's own rows, which no
page can bring back) joined to it at render. `historyAsked` — the set that remembered which windows had
had their first page asked for — is gone: the room's own rows are the answer now, so the guard is
whether they are the ones being drawn.

## 9. Commands

```sh
cargo test                                   # the Rust tests; the live ones are #[ignore]d and run one file at a time, below
cargo clippy --all-targets                   # no warnings, keep it that way
npm --prefix ui test                         # the UI cases (vitest, one file per module)
npm --prefix ui run build                    # tsc --noEmit + vite
cat ~/.config/tazzina/prefs.json             # what this installation remembers (theme, widths, drafts, servers)

# looking at the UI, in the engine the app ships (WebKitGTK, the WebView Tauri uses on
# Linux; there is no Chrome here). Needs `python3-gi`, `python3-gi-cairo` (a shot is a
# cairo surface, and without the converter the script dies taking one) and `gir1.2-webkit2-4.1`, and
# `tazzina-serve` must be up on 4173 (`?theme=dark|light|irssi-dark|…` picks a palette).
# `--scale 2` renders the same CSS layout at twice the pixels: that is how the 2880x1800
# files in `docs/screenshots/` are made, and the layout does not move to do it.
WEBKIT_DISABLE_DMABUF_RENDERER=1 LIBGL_ALWAYS_SOFTWARE=1 \
  python3 scripts/door-shot.py shot http://127.0.0.1:4173/ 1440 900 /tmp/door.png --scale 2
# a component on its own, no session and no account: the fixture loads the built CSS
printf '<div class="day-separator">Oggi</div>' | scripts/component-shot.sh /tmp/seam.png dark bubbles
# «who owns this pixel»: the element, its box, its paint — JSON on stdout, same engine
WEBKIT_DISABLE_DMABUF_RENDERER=1 LIBGL_ALWAYS_SOFTWARE=1 \
  python3 scripts/door-shot.py js http://127.0.0.1:4173/ 1180 780 \
  "JSON.stringify(document.querySelector('.door-side').getBoundingClientRect())"

# the live suite, one file at a time; two of them need the harness to be in a state:
#   live_invite  needs a second nick (`ospite`) connected to the local ircd
#   live_e2e     needs the account to hold no E2E master yet — `409 master_mismatch`
#                means an earlier run left one; `scripts/local-grappa.sh purge` resets it
GRAPPA_PASSWORD='una-password-di-prova' cargo test -p tazzina-core --test live_names -- --ignored

# NOT a check: `cargo fmt --check` fails on ~170 hunks in ~30 files, because this tree is
# wrapped by hand at about 100 columns and is not rustfmt-shaped — no `rustfmt.toml` tried
# (`max_width`, `use_small_heuristics`) comes close. Format only a file you wrote; a
# workspace-wide `cargo fmt` rewrites other people's code (AGENTS.md, house rules).

# the memory §3 quotes: PSS of an app's whole process tree, 8 s after launch
tree() { local out="$1"; for c in $(ps -o pid= --ppid "$1"); do out="$out $c"; tree "$c"; done; echo "$out"; }
pss()  { for p in $(echo $(tree "$1") | tr ' ' '\n' | sort -u); do
           awk '/^Pss:/{print $2}' /proc/$p/smaps_rollup 2>/dev/null; done | awk '{s+=$1} END {printf "%.0f MB\n", s/1024}'; }

# the §3 release half: the same two functions, on the built-and-stripped binary
npm --prefix ui run build && cd src-tauri && cargo build --release
./target/release/tazzina >/dev/null 2>&1 & sleep 8; pss $!; kill $!

# the counts §1 quotes, at any commit (the Rust one includes the #[ignore]d live fns,
# which is why it reads larger than `cargo test`; the UI one skips `it.each` tables,
# so the runtime line above is the number of record)
git grep -c -E '#\[(tokio::)?test\]' HEAD -- crates | awk -F: '{s+=$NF} END {print s " Rust test fns"}'
git grep -c -E '(^|[^.a-zA-Z])(it|test)\(' HEAD -- 'ui/src/*.test.ts' | awk -F: '{s+=$NF} END {print s " UI test cases"}'
cd src-tauri && cargo tauri dev               # the desktop app (needs WebKit + tauri-cli)
npm --prefix ui run dev                       # ...the Vite server it loads: a bare `cargo run` there needs it (§5.78)
cargo tauri icon /tmp/icon-1024.png           # regenerate src-tauri/icons/
cargo run -p tazzina-serve                   # http://127.0.0.1:4173
scripts/local-grappa.sh up | down | purge
# the live tests (§2 must be up; the password is the one the script prints)
GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_watchlist -- --ignored --nocapture
GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_ignores  -- --ignored --nocapture
GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_umode    -- --ignored --nocapture
GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_dcc      -- --ignored --nocapture
GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_push     -- --ignored --nocapture
GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_e2e      -- --ignored --nocapture
GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_e2e_engine -- --ignored --nocapture   # a copy through the relay and back as a line
# the engine from a pipe, no screen: one `e2e_message` per line on stdin
printf '%s' "$FRAME" | tazzina e2e-open --profile 'http://localhost:4000|tazzina|azzurra' --network azzurra
GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_who      -- --ignored --nocapture
GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_names     -- --ignored --nocapture
GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_counts    -- --ignored --nocapture
GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_upload_encrypted -- --ignored --nocapture
GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_settings -- --ignored --nocapture
GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_themes   -- --ignored --nocapture
GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_lusers  -- --ignored --nocapture
GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_query    -- --ignored --nocapture
GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_perform  -- --ignored --nocapture
GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_vhost    -- --ignored --nocapture
GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_aliases  -- --ignored --nocapture
GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_network  -- --ignored --nocapture
GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_isupport -- --ignored --nocapture
GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_server_reply -- --ignored --nocapture
GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_links -- --ignored --nocapture
GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_channel_modes -- --ignored --nocapture
GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_mode           -- --ignored --nocapture
GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_away           -- --ignored --nocapture
GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_avatar         -- --ignored --nocapture   # own avatar + the peer route
GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_password       -- --ignored --nocapture
GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_nick           -- --ignored --nocapture
GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_share          -- --ignored --nocapture
GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_attach         -- --ignored --nocapture
GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_prefs          -- --ignored --nocapture
GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_count          -- --ignored --nocapture
GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_logout         -- --ignored --nocapture
GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_passkey        -- --ignored --nocapture   # refusals only: no authenticator here
GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_theme_editor   -- --ignored --nocapture   # creates, patches and deletes its own theme
GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_e2e_requests   -- --ignored --nocapture   # the consent table: refusals only, no peer needed
GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_invite        -- --ignored --nocapture   # needs a second nick; the header has the one-line docker run
GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_directory     -- --ignored --nocapture   # asks for a real scan and waits for its stamp
GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_no_such_nick -- --ignored --nocapture   # posts to a nick nobody holds and waits for the 401's push
GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_server_facts -- --ignored --nocapture   # the operator block by REST, the bundle hash by push
GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_presence     -- --ignored --nocapture   # visibility in both states, its refusal, and the closing hint's silence
GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_identity     -- --ignored --nocapture   # the NickServ verdict, caught at the user-topic join
GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_userhost    -- --ignored --nocapture   # the userhost cache: a `not_cached` miss and a warm host
GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_recover     -- --ignored --nocapture   # the recover door answers; this account is refused `forbidden`
GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_oper        -- --ignored --nocapture   # `oper` is a shape the relay accepts; the ircd has the last word
GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_credentials -- --ignored --nocapture   # TOTP status/enrolment (a bad code arms nothing), a minted token revoked, a share link
cargo run -p tazzina -- --server http://localhost:4000 tail --user tazzina

# the verbs, against the local grappa (see §2)
cargo run -p tazzina -- --server http://localhost:4000 send '#tazzina' 'ciao'
cargo run -p tazzina -- --server http://localhost:4000 history '#tazzina' --limit 3
cargo run -p tazzina -- --server http://localhost:4000 op '#tazzina' tazzina --watch 2000
cargo run -p tazzina -- --server http://localhost:4000 halfop '#tazzina' tazzina
cargo run -p tazzina -- --server http://localhost:4000 ban '#tazzina' '*!*@evil.example'
cargo run -p tazzina -- --server http://localhost:4000 kick '#tazzina' nick 'motivo'
cargo run -p tazzina -- --server http://localhost:4000 raw 'JOIN #tazzina'
cargo run -p tazzina -- --server http://localhost:4000 visibility --hidden     # the two verbs with no network
cargo run -p tazzina -- --server http://localhost:4000 closing

# the dev shell's doors, all POST + JSON, with the CLI's token (see §2)
TOKEN=$(cat ~/.config/tazzina/token)
curl -s -X POST 'http://127.0.0.1:4173/dev/members' -H 'content-type: application/json' \
  -d "{\"server\":\"http://localhost:4000\",\"token\":\"$TOKEN\",\"network\":\"azzurra\",\"channel\":\"#tazzina\"}"
curl -s -X POST 'http://127.0.0.1:4173/dev/send' -H 'content-type: application/json' \
  -d "{\"server\":\"http://localhost:4000\",\"token\":\"$TOKEN\",\"network\":\"azzurra\",\"channel\":\"#tazzina\",\"body\":\"ciao dal relay\"}"
# /dev/socket?server=…&token=…&user=… is a WebSocket; frames arrive as JSON lines, and
# {"type":"verb","event":"voice","network":1,"payload":{…}} is executed on the same socket
```

Screenshots are rendered from the real build, never mocked:

```sh
~/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome --headless=new --no-sandbox \
  --hide-scrollbars --force-device-scale-factor=2 --window-size=1440,900 \
  --virtual-time-budget=4000 --screenshot=/tmp/chat.png \
  'http://127.0.0.1:4173/?sidebar=400&rail=340'
```

The URL accepts `?sidebar=`, `?rail=` (pinned widths, used by the screenshots), `?theme=` (`dark`,
`light`, `irssi-dark`, `irssi-light`, `macos-dark`, `macos-light`) and `?lang=` (`it`, `en`).
`?lang=` is a dev affordance like `?theme=`: it wins over the stored choice, which
lives in `localStorage['tazzina.locale']` and is what the language pill writes.

## 10. Conventions

- **Code and comments in English; commit messages in Italian** (imperative); **UI copy in Italian
  and English**, never inline: every visible string is a key in `ui/src/locales/*`, added to both
  languages in the same commit (`i18n.test.ts` fails otherwise), read through `useT()` in a
  component and `t()`/`tc()` outside one.
- Wire identifiers keep the server's spelling forever (`server_time`, `dm_with`): a field is never
  repurposed and an unknown one is ignored.
- Never gate on the release `version` string: only `protocol_version >= N`.
- A cold boot is two requests. No fan-out per channel, ever.
- README-facing claims must be reproducible with a command in this file, or they are removed.
