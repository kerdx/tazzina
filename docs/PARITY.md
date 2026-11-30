# PARITY — grappa (server) vs tazzina (client)

## 0. What this is, how it was derived, and what it leaves out

A feature-parity inventory of what the grappa bouncer offers a client, against what
`tazzina` does with it today. Written 2026-11-28.

Read directly for this file, never quoted from memory:

- `/tmp/router.ex`, 896 lines — grappa's Phoenix router, the authoritative route list.
  Cited as **bare line numbers** (`315`), which name a route or the comment above it.
- `/tmp/CLIENT_PROTOCOL.md`, 2427 lines — grappa's client protocol. Cited as **`§N`**
  (`§5i`); every § cited is one of 4a–4n, 5a–5m, 6, 6a, 7, 8a–8f, 9, 9a, or 1–3.
- The repo at `HEAD 3aa30de` **plus the uncommitted working-tree edits present at
  2026-11-28 14:12 UTC** — `rest.rs`, `wire.rs`, `tazzina-serve/main.rs`,
  `src-tauri/lib.rs`, `ui/src/{App.tsx,api.ts,thread.ts}` and the components around the
  thread. The tree was being edited while it was read, so every tazzina claim names the
  file and function it rests on, and each was re-checked against that minute's code.
- `docs/STATE.md` for what the project already knows about itself.
- **§5 only**: the `cicchetto/src` tree of `vjt/grappa-irc` at `main`, read on 2026-11-29, plus
  `NON-GOALS.md` and the root `README.md` (its principles 7–9). Every row names the file that
  earns it; nothing is quoted from a screenshot or a memory.
- **Update 2026-11-30**: grappa re-read at `a19c888` (the router is line-identical outside
  the admin/test blocks, so every bare line number below still names what it named at
  `3aa30de`), cicchetto re-listed from the same tree. The new rows and cells of that date
  say what they rest on — a `grappa_channel.ex` clause and its module doc, a router line,
  a file under `cicchetto/src` — and were **not** measured on a live socket unless the cell
  says so.

Two rules. **"What tazzina does today" is read off the code**, and a capability that exists
in the library with no UI path reaching it says so. **No shape is guessed**: where the
protocol document states none, the cell says so instead of inventing one.

Dropped as out of scope, with the reason:

- **Loopback admin** — `POST /admin/reload`, `POST /admin/cic-bundle-changed` (142–143).
  The `:admin` pipeline is a transport-peer gate for `docker exec`, not a client surface.
- **Operator console** — the `GrappaWeb.Admin` scope, 156–256 (overview, visitors,
  sessions, db_latency, network/server/featured CRUD, reaper, circuit, users, credentials,
  settings, uploads, session_log, ws_presence, vhosts). `:authn + :admin_authn` needs
  `is_admin` **and** a full session, and §7 says a per-client token answers
  `403 client_token_scope` there — no third-party client can reach it by design.
- **Credential management** — the `:full_session` scope, 324–398: `GET /me/totp` and its
  `enrollment`/`enrollment/confirm`/`DELETE` (331–334), every `/me/passkeys` management route
  (335–342), `DELETE /me` (352), `/me/client-tokens` (356–358), `POST /me/share-token` (371),
  the `/e2e/pairings` relay (378–383) and `DELETE /session/networks/:slug` (398). The router's
  own comment (318–322) states the rule: everything here *can change what the account IS*, so a
  per-client token answers `403 client_token_scope` and only a browser session gets through.
  The bar is at the **scope**, not in the controllers: `POST /session/networks` (418) rides the
  lighter pipeline beside it and *is* reachable, which is the asymmetry the router documents at
  386–397. What stays in perimeter is therefore the **login** half of these surfaces, under
  `/auth` (275–297, pre-auth by design): `passkeys/options`/`verify`/`second-factor`/`recover`
  (280–283) and `share/consume` (289).
- **Test-only routes** — `POST …/read-cursor/force`, `POST …/e2e/inbox/expire` (868–876),
  compile-gated to `:dev`/`:test`; the prod release does not contain them (872–873).
- **Embedded SPA** — `GET /service-worker.js`, `GET /*path` (893–894): the reference web
  app's own bundle, not a wire contract. `GET /healthz` (136) is a probe, not a feature.

## 1. REST feature areas

| area | what grappa offers (route + §) | what tazzina does today | gap | effort |
|---|---|---|---|---|
| config | `GET /api/config` (315): `server`, `version`, `protocol_version`, `min_protocol_version`, `push_content_encoding` (§1) | `rest.rs::config`; CLI `config` prints the unmet floors from `proto.rs::FEATURES`; the door's "Verifica server" chip prints version/protocol/floor/push (`api.ts::probe`) | the UI path only displays them: no component gates a feature on `protocol_version`, so an old server is used as if it were current | S |
| login / tokens | `POST /auth/login` (278), `/auth/totp/verify` (279), passkeys (280–283), `POST /auth/share/consume` (289 — the visitor's half of a share), `DELETE /auth/logout` (404), `/me/totp` GET + `enrollment`/`enrollment/confirm` + DELETE (331–334, self-enrollment), `/me/passkeys` registration/mode/passwordless + `DELETE /me/passkeys/:id` (335–342, management), `/me/client-tokens` GET/POST/DELETE (356–358), `POST /me/share-token` (371), `DELETE /me` (352 — self-service account deletion, #157); §7 | `rest.rs::login_step`/`totp_verify`/`share_consume`; the door offers a per-client token or nick+password, a 202 `two_factor_required` turns it into a code step, and a share link is a third way in (`share.ts::tokenOfLink` reads the fragment); CLI `login` writes the bearer to a token file | no logout call at all (TopBar "Esci" only returns to the door), no passkey door on either side of the wire — and the two halves are not the same reach: `passkeys/options`/`verify`/`second-factor`/`recover` (280–283) and `share/consume` (289) ride `/auth` and are reachable from a client, while every **management** route here (TOTP enrollment 331–334, `/me/passkeys` 335–342, `DELETE /me` 352, client tokens 356–358, `POST /me/share-token` 371) sits behind `:full_session` and answers `403 client_token_scope` (§0); the shell pins one `x-grappa-client-id` per run because the server binds the TOTP challenge to it | S |
| me (badge/unread/cursors) | `GET /me` (420) answers `badge_count`, `unread_counts`, `read_cursors` in bulk (§6a) | `rest.rs::me`/`me_state` → `api.ts::me`, fetched once per session start: `App.tsx` sets the TopBar badge and folds per-window counters in with `thread.ts::withUnread`; opening a window posts `…/read-cursor` at its newest id and clears the counter locally (`App.tsx::onRead`) | the badge is the last frame's sum, never re-read from `/me` after a burst, and `severity`/`mentions` collapse to one boolean | S |
| boot | `GET /boot` (437): networks + channels + newest page per channel, the two-request cold boot (§6a) | `rest.rs::boot` → `boot.ts::conversationsFromBoot`, called by the door before entering the chat **and again after a reconnect** (`App.tsx::resync` → `resync.ts::mergeBoot`), so the hole a dropped socket leaves is filled with the same two requests | nothing for the message gap; `/boot` is not asked again on a network event the socket missed (§4.14) | S |
| networks / session | `GET /networks` (576), `PATCH /networks/:slug` (665), `/identity` (672), `/profile` (679), `/keep_nick` (686), `/perform` (758–759), `/password` (766), `/server_pass` (774–775), `POST /nick` (813), `POST /session/networks` (418), `DELETE /session/networks/:slug` (398); §4e, §4n | the whole row: `rest.rs::networks` reads the rows (the whole settings surface — identity, the five CTCP USERINFO fields, `keep_nick`, the state) and `network_state`/`network_identity`/`network_profile`/`network_keep_nick` write them, one `networks`/`network` door per shell, drawn by settings ▸ Connessione ▸ «Rete e identità» (`NetworkPane.tsx`), which opens on the stored values, sends **only the keys that changed** (`""` clears) and redraws the credential each write answers with; `/perform` is as it was (§5c); the two **write-only secrets** are the pane's own sections: `PUT …/password` is a field that only writes (a blank box is not «erase» and is refused before it leaves), and `GET/PUT …/server_pass` is set-ness plus set/clear — the read answers `server_pass_set` and never the value (`rest.rs::server_pass`/`server_pass_set`, `serverPass`/`networkPassword` in `api.ts`, `tests/live_password.rs` for the read, the innocuous `""` and the 422 on a secret that is not one wire token); `tests/live_network.rs` proves the read and the idempotent writes against a local grappa; `POST /nick` is the **live** rename and lives beside the identity box («Rinomina ora», `rest.rs::nick_set`, `tests/live_nick.rs`): it answers `202 {ok: true}` — a promise, not the rename — the read afterwards carries the nick in use, and the confirmation is `own_nick_changed`, which is folded; `POST /session/networks` is «Aggiungi una rete» at the foot of the same pane — `rest.rs::session_attach` sends only the slug, the server answers **204 with no body**, and the pane asks the app for a fresh `/boot` (`onAttached`) instead of drawing a network it was not given; `tests/live_attach.rs` measures the refusals a client in the normal position sees | nothing folds `connection_state_changed`/`keep_nick_changed`, so a change made elsewhere shows at the next open (§2); `DELETE /session/networks/:slug` stays out — it is `:full_session` and answers a per-client token `403 client_token_scope` (§0) | M |
| channels (join/part/topic/list/directory/featured) | `GET/POST /channels` (777–778), `DELETE /channels/:channel_id` (779), `POST …/topic` (780), `GET /directory` + `POST /directory/refresh` (790–791), `GET /featured` (794) | windows come from `/boot.channels` plus any DM name found in `/boot.heads`; `/topic` works through the WS verb (`command.rs::Topic` → `topic_set`/`topic_clear`); join/part go through REST (`join`/`part` commands, also from `DirectoryDialog.tsx`); a PART takes the window and its rows out of the list at once (`dropWindow`, §4.21) because grappa archives what you leave (`GET …/archive`, which the archive pane reads) — keeping the row as `state: 'left'` showed a window nothing could be written to until a cold boot; directory + featured through REST (`directory`/`featured` commands → `DirectoryDialog.tsx`); no REST call for list (grappa has no `/list` route) | a channel joined elsewhere (`channels_changed`) never appears: the window set is still boot plus live events | S |
| messages (send/page back/page by time/count) | `POST …/messages` (797, §5a), `GET …/messages` with id cursors and `before_time`/`after_time`/`around_time` (§5i), `GET …/messages/count?after=&cap=` (§5e) | all of it, and the cursor is a **type** rather than a habit: `rest.rs::Cursor` names one of the six (`before`/`after`/`around` and the three epoch-ms twins), so two at once — the `400` the controller documents — cannot be spelled; `Page` carries that one cursor plus the limit, and both shells refuse a second before leaving the machine. Paging back is `before` + `limit: 50`, reversed and deduped by `thread.ts::threadPage`, behind «Carica i precedenti» (`MessageList.tsx`); a gap is resumed from `/boot` after a reconnect, deduped by `resync.ts::mergeBoot`. The count is what the button now knows: `?after=0` is the window's total under the same filter the pages go through, `older.ts::olderRemaining` subtracts what the thread holds, and the label says how many rows are left instead of guessing from a short page. `tests/live_count.rs` measures the lot against a local grappa — count equals the page, `before_time`/`after_time` take exactly the rows strictly on their side of a middle pivot, `cap` answers `{count}` with no split, `after=-1` is a `400`. The CLI reaches all six (`tazzina history --before-time …`) and the count (`tazzina count`) | nothing on the wire. What is not drawn is a *far-behind bar*: the bar is for a client that keeps its own tail while the server moves on, and this one refetches the tail from `/boot` instead (`§4.14`) | closed |
| members | `GET …/members` (808); `members_seeded` on 366 RPL_ENDOFNAMES (§9) | `App.tsx` fetches members once per window at session start (`api.ts::members` → `membersFrom`); live `join`/`part`/`quit`/`kick`/`mode` rows keep it in step (`live.ts::applyLive`) | the list is the client's own ledger: `/names` re-prints what it already holds (§5b) and nothing re-asks the server on demand — the socket, not a read, is what keeps it honest | S |
| uploads / media | `POST /api/uploads` (603), `POST /api/uploads/encrypted` (607, §4k), `GET /uploads/:slug` (658, no auth), `POST /themes/background` (614); caps are readable but not actionable (§8b) | `rest.rs::upload_b64` (multipart `file` + `expire`, bytes as base64 so both shells share one shape); the paperclip and pasting an image upload and post the link; `MessageList` recognises `/uploads/<slug>` links by path and draws the attachment card (this build attaches no `attachment` field to rows — measured) | encrypted uploads and server-side thumbnails; the card opens the file in a new tab, never embedded in the scrollback | S |
| DCC | `GET /networks/:id/dcc_offers` (750), `POST …/:offer_id/accept` (751), `DELETE …/:offer_id` (752), `GET /dcc_files/:slug` (659), `GET/PUT /dcc-auto-accept` (841–842); §4b, §4c | `event.rs` classifies `dcc_offer` (not `dcc_offer_resolved`). The **arrival** half is done: a finished transfer lands as an ordinary `privmsg` carrying a `/dcc_files/<slug>` link (§4b, v21 — the bytes are top level and unauthenticated, the same surface as `/uploads/:slug`), and `upload.ts` recognises that prefix beside `/uploads/`, so the row draws a card and the click opens it in the media viewer (`upload.test.ts`) | the **consent** half is closed too. `DccBanner.tsx` is the strip above the thread, and it lives in the window the payload names — never one of its own (§4b): `dcc.ts::dccWindowOf` reads `network`/`channel` off the offer, and an offer whose window is not on screen is simply not drawn. The socket carries `dcc_offer` and `dcc_offer_resolved` through `live.ts` as an `Applied.dcc` door, folded by `dcc.ts::foldDcc`; the resolution comes down on **every** device, whatever this client clicked, which is why the button that answered is not the one that decides it. The cold path is per network: the first banner asks `GET …/dcc_offers` and the answer is cached in a ref, deduped by `offer_id` (`dcc.ts::mergeOffers`) so a push and a read cannot draw the offer twice; a `503 no_session` is a network that is down, not an empty list, and draws nothing. «Rifiuta» sends nothing to the peer — `DELETE …/:offer_id` answers `200` and IRC's `DCC REJECT` is never spoken — and the copy says so, beside «accettare vuol dire ammesso, non arrivato» | closed |
| ignore | `GET/POST /ignores` (827–828), `DELETE /ignores/:mask?text_pattern=` (829); an entry is a mask+text PAIR (§8c) | done: settings ▸ Ignora — per-network rules over `GET/POST /networks/:slug/ignores` and `DELETE /ignores/:mask?text_pattern=`, the pair drawn as one row, refusals with the server's token (`invalid_mask`, `list_full`); `tests/live_ignores.rs` proves the round-trip against a local grappa (§5b) | nothing broadcasts a change: a rule added from another client is not seen until the page re-opens | S, closed |
| notify / highlights | `GET/POST /notify` (818–819), `DELETE /notify/:nick` (820), `DELETE /notify` (821); `mentions_bundle` with `id`/`dm_with` (§5g), `truncated` (§5j), muted-aware (§5k); `notify_list` (§9) | per-network watch list over REST (`/networks/:slug/notify`, POST body `{"nicks": […]}`), live state from `notify_list`/`presence_snapshot`/`presence_changed`, drawn on the settings screen's watchlist page with presence dots and a watch/unwatch row in the member menu; `mentions_bundle` still dropped | the mention digest (what came while away) is still the user's memory | S |
| archive | `GET /archive` (810), `DELETE /archive/:target` (811); entries carry `target`, `kind`, `last_activity` (`row_count` removed at v8, §2b); `archive_changed`/`archive_purged` (§9) | `event.rs` classifies `archive_changed`; no REST method and no pane | a parted channel simply disappears from the app: nothing lists or purges what was archived | M |
| settings | per-key `/me/settings/*` for 13 surfaces (445–544): `display_prefs` with eight keys (§8a), `command-counts` (§8f), `auto_away_debounce_seconds` (§8e), reasons (§4d), nick suffix (§4d-bis), aliases, vhost, ban mask, notification-prefs (445–446), upload-ttl-seconds (453–454), show-peer-profiles (460–461), upload-confirm-enabled (467–469); `GET /api/server-settings` (592, §8b) | the door shows `push_content_encoding` and nothing else; the settings screen's rows are local choice (`localStorage`), and the **server-side** preferences this client reads and writes are: the highlight list — `UserSettings.highlight_patterns`, through the `watchlist` push — the command aliases (`/me/settings/aliases`), the vhost (`/me/settings/vhost`) and, on settings ▸ Connessione ▸ «Il tuo account sul server» (`PrefsPane.tsx`), the upload TTL as a **ladder** (`null` = «come decide il server», then an hour/day/week/month — a number box would offer `0`, which is a `422`), the pre-upload confirm and the peer-profile opt-in, each read on open and written one at a time through the `prefs` door; `tests/live_prefs.rs` proves the three round trips and the refusal | `display_prefs` (the eight keys of §8a) is still untouched — the types of `time_format` and `presence_filter` have not been read, and guessing them is what the row above forbids; the notification-prefs, ban mask, command counts, auto-away debounce and nick suffix are unwired too, so those still cannot outlive this tab | M |
| push notifications | `GET /push/vapid-public-key` (301), `GET/POST/PATCH/DELETE /push/subscriptions` (583–588), the INVITE push (§4h), `push_content_encoding` as the capability (§1) | `probe` prints the encoding in a chip; there is no subscription, no service worker and no permission request | nothing is ever pushed, so a mention while the window is closed is silent (STATE.md §7 item 6) | L |
| e2e | 18 per-network routes: send/inbox/ack/keys/claim/copies/list (728–740), requests ask/accept/refuse/dismiss (744–748); 6 pairing routes (378–383); events `e2e_message`, `e2e_incoming(_lost)`, `e2e_request(_gone)`, `e2e_send_dropped`, `e2e_pairing_*` (§4f, §4g, §4i, §4l); encrypted upload (§4k) | `event.rs` classifies `e2e_message`; `live.ts` drops it; no vodozemac, no device registration, no key material | the relay half has no client half — nothing is sealed, queued, acked or paired (STATE.md §7 item 7) | L |
| themes | `GET /themes`, `GET /me/themes`, `POST /themes`, `GET /themes/:id`, `PATCH/DELETE`, `publish`/`unpublish`/`copy` (553–571), `GET/PUT /me/theme` (573–574), `GET /themes/backgrounds` (559), `GET /themes/unpublished` (565) | six palettes in `theme.ts`, persisted in `localStorage` and applied by `applyTheme`; screenshots pin them with `?theme=` | the choice lives in one browser profile on one device, and `/me/theme` is never called | M |
| avatars / profile | `PUT /avatar` (852), `DELETE /avatar` (690), `GET /networks/:id/peer_avatar/:slug` (698), `PATCH /profile` (679), `whois_avatar_ready` carries the route (§9) | both halves. **Mine**: settings ▸ Connessione ▸ «Rete e identità» ▸ Avatar — a picker whose bytes travel base64, the MIME checked against the server's own allowlist before sending, the stored URL drawn from the credential the write answers, and «Togli l'avatar» for the DELETE (§5). **A peer's**: the route the wire names is fetched once per route (`avatars.ts::dataUrlOf`) and `Avatar.tsx` draws the photo in the whois card instead of its monogram — a data URL, because the route wants a bearer and an `<img src>` cannot send one. A card drawn before the cache had it is patched in place when `whois_avatar_ready` arrives (`live.ts` → `Applied.peerAvatar`), so the picture appears without a second `/whois` | nothing on the wire. What is not drawn is a peer's avatar anywhere the route is not known — the member list, the rail: those carry a nick, not a route, and inventing one from a slug would be a second spelling of an address the server already gave | S |
| invites | `DELETE /invites/:channel_id` (788, refusing the offer), the `invite` verb with `invite_ack` (§9), an inbound INVITE opening a `window_invited` window and raising a push (§4h) | CLI `invite` sends the verb (`main.rs::Command::Invite`); an inbound INVITE opens a window in state `invited` with a row naming the inviter (`live.ts`), `/join` accepts, and `/decline [#channel]` refuses it over `DELETE …/invites/:channel` — nothing goes upstream, and the row says so | a refused or accepted invite is answered from the app; `window_invite_declined` (an invite refused *elsewhere*) is not classified yet | S, closed |

Shape not documented in CLIENT_PROTOCOL for these, so their rows cite the route alone:
`/themes*` and `/me/theme`, `/avatar`, `peer_avatar`, `/profile`, `/notify*`, `/ignores` GET,
the `/archive` envelope, `/directory`, `/featured`, `/push/*`, the plain `POST /api/uploads`,
`POST /channels`, `POST /nick`, `POST /session/networks`.

## 2. The WebSocket side

`CLIENT_PROTOCOL.md` documents **events**, not the verb vocabulary: the `do_handle_in/3`
payloads are not in it (§9a scopes itself to event kinds, and §6 documents only the
`rate_limited` refusal). Everything below about verbs therefore comes from `command.rs`,
which read them off `grappa_channel.ex` (STATE.md §3), plus §5c for `banlist`.

The whole vocabulary, re-read off `grappa_channel.ex` at `a19c888` — 33 verbs plus the
fallback: the ops rows below; `who`, `whois`, `whowas`, `banlist`, `lusers` (have — their
bundles are rows in the push table); `invite`, `raw` (CLI only, the note below); `umode`,
`open_query_window`, `close_query_window` (have); `motd`, `links`, `names`, `info`,
`version`, `admin` (query verbs — their answers drain through `server_reply`,
`links_bundle`, `names_reply`); `recover`, `watchlist` (their progress and lists are rows
in the push table); `away`, `client_closing`, `visibility`, `oper`, `resolve_userhost`
(the rows below); and `unknown_event`, the fallback's answer for a verb the channel does
not know (the note below).

Every verb is a push on the **user** topic answered `{:reply, :ok}` or
`{:error, %{error: …}}`; the effect is a later row on the channel topic, never the reply —
two exceptions, marked in their rows: `client_closing` answers nothing, and
`resolve_userhost` answers *with the data*. A refused verb is not silent: the rejected
reply carries the server's token, `live.ts::refused` remembers the window that asked
(`App.tsx::lastVerb`), and `command.rs::ERROR_TOKENS` has a sentence per token (§3.3).

| verb | what grappa offers (payload + §) | what tazzina does today | gap | effort |
|---|---|---|---|---|
| `op` | `{network_id, channel, nicks}`; effect as a `:mode` row with `meta.member_modes` (§5m) | `/op` in `slash.ts`, member menu in `members.ts`, CLI `op`; `live.ts` applies `meta.member_modes` | a refusal leaves a row with the server's token in the window that asked (§3.3 closed) | S, closed |
| `deop` | same shape, minus the mode | same three doors | as `op` above | S, closed |
| `halfop` | no such verb upstream: `mode` with `+h` (`command.rs::Grant::Halfop`) | `/halfop`, menu, CLI; `mode` letters carried in `meta.modes` (§5d) | `$server` is joined now, so the §4j refusal has a place to land | S, closed |
| `dehalfop` | `mode` with `-h` | as above | as above | S, closed |
| `voice` | `{network_id, channel, nicks}` | `/voice`, menu, CLI | as `op` above | S, closed |
| `devoice` | same | same | same | S, closed |
| `kick` | `{network_id, channel, nick, reason}`, reason being a sentence | `/kick nick motivo` keeps the raw tail as the reason (`slash.ts`); menu sends an empty reason | the window takes state `kicked` with the menu offering the way back (`windowMenu.ts`) | S, closed |
| `ban` | `{network_id, channel, mask}`; a bare nick is expanded server-side | `/ban` and the menu expand to `nick!*@*` client-side (`slash.ts::maskOf`) | the mask `unban` needs is now readable with `/banlist`, but the two are not joined: the list is a row of text, so a removal still means copying the mask by hand | S |
| `unban` | `{network_id, channel, mask}` | `/unban` and CLI | no `+b` list to pick a mask from: `/banlist` prints the masks, it does not offer them as buttons | S |
| `mode` | `{network_id, target, modes, params}`; `target` may be a nick | `/mode` always targets the current window (`slash.ts`), so a nick target is unreachable from the UI; the CLI takes any target | a member's own modes cannot be set from the app, only a channel's | S |
| `topic` → `topic_set`/`topic_clear` | `{network_id, channel, text}`; empty text clears it | `/topic testo` and bare `/topic` to clear; header updated from the `:topic` row and from `topic_changed` (a row below) | both carriers are used | S, closed |
| `client_closing` | any payload; the pagehide/beforeunload hint so `WSPresence` fires `:ws_all_hidden` at once instead of waiting the 30 s debounce; **answers nothing** (`grappa_channel.ex` 744, module doc; visitors report too) | nothing — the shells close the socket and let the debounce guess | the session looks «visible» for up to 30 s after the app dies, and auto-away is late by the same amount | S |
| `visibility` | `{visible: boolean}` → `WSPresence.set_visibility`; a non-boolean is refused `invalid_payload` (769/776); only user sessions drive auto-away | nothing — the app knows it is hidden (`notify.ts` gates notifications on its own visibility) and never tells the server | grappa's presence sees a client that is always in the foreground: multi-device visibility is wrong and auto-away cannot honour the window | S |
| `away` | `{action: "set"｜"unset", network: slug, reason}`, optional `origin_window` for the 305/306 routing; visitors rejected; answered `ok` or `invalid_payload`/`user_not_found`/`network_not_found`/`no_session`/`not_explicit` (module doc, clauses 799/823) | **done**: `Command::Away` carries the **slug** beside the id (the one verb the wire addresses by name) and renders `set`+`reason` or `unset` without the key; `/away motivo` and `/back` in `slash.ts`, the reason required because the wire wants a string there; the confirmation `away_confirmed` lands as a row in `$server`. `tests/live_away.rs` sets and clears it against the local grappa | have |
| `info` · `version` | `{network_id}` each — the bare RFC queries; the burst drains through `server_reply` (1151/1164, and the `motd` comment names the family) | **done**: `Command::Info`/`Command::Version` (payload `{network_id}` and nothing else), `/info` and `/version` in `slash.ts`, and the answer folded by `live.ts` into `$server` — a heading naming the source and one row per server line, drawn as a block, with the empty lines kept because INFO art and MOTDs are made of them. `tests/live_server_reply.rs` proves both doors against the local grappa | have |
| `motd` | `{network_id, target?}` — an optional target server, validated as one wire token; an unknown target is 402 upstream, surfaced through the same `server_reply` (1181) | **done**: `Command::Motd` drops a blank target rather than earning the 402, `/motd [server]` in `slash.ts`, answer in `$server` as above | have |
| `admin` | `{network_id, target?}` — the IRC `ADMIN` query, same family as `motd` (1209) | **done** as a verb and a row: `Command::Admin`, `/admin [server]`, answer in `$server`; the dialog is not the point, and the row notes that upstream ADMIN is a spy-level command whose ask is visible to the target opers | have, no dialog |
| `oper` | `{network_id, name, password}` (1409) | nothing — `command.rs` has a test asserting `Grant::from_word("oper")` is `None`, so the word is known only to be refused | IRC OPER up is unreachable from the app and the CLI | S |
| `resolve_userhost` | `{network_id, nick}` — **answered with the data**: `{:ok, %{user, host}}` from the session's `userhost_cache` (JOIN prefix / 311 / 352), or `not_cached`, the fail-closed signal cicchetto's `/kb` surfaces as «run /whois first» (module doc, #386); read-only, so visitors are entitled | nothing — `banhost`/`kickban` take the host from the WHOIS answer already on screen (§4) | the on-demand door the grey §4 row was waiting for: the host could be resolved at click time, with `not_cached` as the honest refusal | S |

`invite` and `raw` exist in the CLI only: `command.rs::from_json` refuses them, so the
webview cannot send a line it composed itself. Anything the channel does not know is
answered `unknown_event` — the catch-all that keeps a hostile frame from crashing the
channel pid (`grappa_channel.ex` 1563) — and `command.rs::ERROR_TOKENS` has a sentence for
that token, so the two sides agree: an unknown verb never leaves this client.

### Push events (every `kind` in §9)

| event | what grappa offers (topic + §) | what tazzina does today | gap | effort |
|---|---|---|---|---|
| `archive_changed` | user; refetch the archive listing | classified in `event.rs`, dropped by `live.ts` | nothing to refetch into: no archive pane exists | S |
| `archive_purged` | user; one target's archived rows were deleted | dropped | as above | S |
| `auto_away_debounce_changed` | user; the subject's auto-away window changed (§8e) | dropped | no setting is rendered from it | S |
| `auto_away_reason_changed` | user; `null` means the built-in text (§4d) | dropped | as above | S |
| `away_nick_suffix_changed` | user; `null` means the rename is off (§4d-bis) | dropped | the decorated nick is rendered as-is, with no explanation | S |
| `away_confirmed` | user; upstream acked an AWAY/BACK | folded: `{network (slug), state: present｜away}` becomes one row in `$server` (`sei assente` / `sei di nuovo presente`). No reason on the event — that is what the client sent — so the row says which side of the line the session is on, which is the thing a reader cannot see otherwise | have |
| `banlist_bundle` | requester; one list, `mode` names which (§5c) | folded by `live.ts` into one row per mask, plus a row saying the list is empty; `App.tsx::answerRow` lands them where `/banlist` was typed | the masks are text, not rows a menu can act on | S |
| `bundle_hash` | user; a new front-end bundle is live | dropped | irrelevant until the app self-updates | S |
| `channel_created` | channel; 329 RPL_CREATIONTIME | classified, dropped; `wire::Channel` has no creation time | the window cannot show when the channel was made | S |
| `channel_modes_changed` | channel; the channel's mode set (§5d) | folded into `window.channelModes` (`{letters, params}`) — the same event for the 324 snapshot after JOIN and for every later change, on the **channel** topic and named by **slug**, the two exceptions in one shape. An empty letter list is a real answer (a modeless channel), so «absent» and «empty» are different screens | the header still draws no mode strip: the dialog (§5d) is where the set is read, and a header indicator would be a second place to keep in step | S, closed |
| `channels_changed` | user; the active channel set changed | dropped | a channel joined elsewhere never appears | M |
| `connection_progress` | user; `connecting`/`connected` badge | dropped | the sidebar's connection state is whatever `/boot` said | S |
| `connection_state_changed` | user; refresh `GET /networks` | dropped | a network that drops keeps showing its boot state | S |
| `dcc_offer` | user; an offer awaiting consent, `offer_id`/`from`/`filename`/`size` (§4b) | carried by `live.ts` as `Applied.dcc` and folded by `dcc.ts::foldDcc` into the window the payload names; the banner is `DccBanner.tsx` | nothing — an offer for a window that is not on screen is held and drawn when it is | closed |
| `dcc_offer_resolved` | user; `accepted`/`refused`/`expired` (§4b) | folded by the same `dcc.ts::foldDcc`: the banner comes down whatever this client clicked, because the decision may have been taken on another device | nothing | closed |
| `directory_complete` | user; the `/LIST` scan finished | dropped | the pane is fed by REST `GET …/directory`, so these scan events stay dropped | S |
| `directory_failed` | user; the scan failed or timed out | dropped | as above | S |
| `directory_progress` | user; scan progress count | dropped | as above | S |
| `e2e_incoming` | user; a multi-line encrypted message began (§4l) | dropped | no reassembly state to fill | L |
| `e2e_incoming_lost` | user; it will not reach the named device (§4l) | dropped | as above | L |
| `e2e_message` | user; one whole encrypted message for one device, queued until acked (§4f, §4l) | classified, dropped; `live.ts` has no branch and no inbox `ack` is possible | the decryption half does not exist, so the payload is unreadable anyway | L |
| `e2e_pairing_closed` | user; `closed`/`expired`/`replaced` (§4g) | dropped | no pairing flow | L |
| `e2e_pairing_message` | user; `seq` posted, payload fetched separately (§4g) | dropped | as above | L |
| `e2e_pairing_offered` | user; a rendezvous opened, with code and `expires_at` (§4g) | dropped | as above | L |
| `e2e_request` | user; an ask to start an encrypted chat, or its answer (§4i) | dropped | no consent UI | M |
| `e2e_request_gone` | user; answered, dismissed, cancelled or expired (§4i) | dropped | as above | S |
| `e2e_send_dropped` | user; `late`/`send_failed`/`session_ended` (§4f) | dropped | nothing to report a drop to | S |
| `invite_ack` | user; 341 RPL_INVITING, an INVITE the ircd accepted | dropped; only the CLI sends `invite` | a CLI invite is not confirmed in the UI (no UI invite exists) | S |
| `isupport_changed` | user; the network's 005 set, `chanmodes_a`, `list_modes_queryable` (§5c) | folded: `isupport.ts::foldIsupport` narrows the whole payload (chanmodes by class, `prefix` + `prefix_order`, `chantypes`, `list_modes_queryable`, `maxlist`, the three length caps, `frame_budget_base`) and `live.ts` puts the table on **every window of the network the frame names**, so rank is the network's own: the NAMES dialog and a member's prefix read `ranksOf(window.isupport)` and fall back to the wide `~ & @ % +` until the 005 lands. A frame that is there and wrong is dropped whole, not half-read | the table has one consumer so far — a MODE dialog (`channelModes`, `takesArgument`, `modeOfSigil` are ready) and the banlist mode switcher (`list_modes_queryable`) are the next two | S |
| `join_failed` | user; the window reached `:failed`, with reason + numeric | folded by `live.ts`; the window takes state `failed` | have |
| `joined` | user; the window reached `:joined` | folded by `live.ts`; the window takes state `joined` — the wire is the only author of state (STATE §5.27) | have |
| `keep_nick_changed` | user; the per-network keepnick value (§4n) | dropped | no switch to reflect | S |
| `kicked` | user; `:kicked` with `by` + reason | folded by `live.ts`; the window takes state `kicked`, and the menu offers the way back (`windowMenu.ts`) | have |
| `links_bundle` | requester; `/LINKS` answer | folded as a **row per node** in `$server`: a heading (`la rete vista da qui: N nodi (maschera M)`) then `server → linked_to (hops) description`, a missing field drawn as `—`/blank rather than the word null, and an empty bundle saying so because a restricted network answers silence that would look like a command never sent. `Command::Links` carries the RFC `mask` (a SERVER name) and drops a blank one; `/links [mask]` in `slash.ts` | have; measured live: the verb is accepted on the local Ergo, which answers `LINKS` to operators only, so no bundle was observed here — the shape is off `Wire.links_bundle/2` and the fold is unit-tested (`live_links.rs` records the silence instead of timing out on it) | S, closed |
| `lusers_bundle` | user; `/LUSERS`, also emitted unsolicited at connect (§4) | folded by `live.ts` into three rows — `utenti · invisibili · canali`, `server · operatori`, `locali/globali + client e server locali · connessioni sconosciute` — with an em dash for the optional 253 field; `/lusers [maschera [server]]` | a snapshot that arrives at connect without a `/lusers` has nowhere to land: it needs a `lastVerb` to be drawn | S |
| `members_seeded` | channel; pre-sorted member list on 366 (§9) | folded by `live.ts`; a 366 re-seeds the rail | have |
| `mentions_bundle` | user; away digest, `id`+`dm_with` (§5g), `truncated` (§5j) | folded by `live.ts` into a block in `$server`: the heading, one row per mention, and a closing row when the scan hit its cap (§5b) | have |
| `message` | channel; a scrollback row, `dm_with` from v36 (§5h) | folded by `live.ts::applyLive`: appends `privmsg`/`action` and every system kind (join/part/quit/kick/mode/nick_change/topic), maintains members and topic | both relays subscribe what is drawn — boot channels, DMs via `open`, and `$server` (`tazzina-serve/src/main.rs` 655, `src-tauri/src/lib.rs` 579) — so the only rows lost are those for a window nobody holds | have |
| `server_event` | channel `$server`; the server's own text — the connect-time MOTD, one row per line, `sender` = the server's host and the line in `body` (§3). Rows with no body are connection markers | read as the server's own text: `boot.ts::rowToMessage` keeps `body` and draws a **system line** (no bubble, no invented sentence), `readableRow` drops the marker with nothing to say, and the network's window asks `history` for its newest page when it opens because `/boot` has no `$server` key | have: the MOTD is readable, «carica i precedenti» pages back |
| `names_reply` | requester; `/NAMES` answer | dropped; tazzina's `/names` re-prints the list it already holds (§5b) — the wire verb is never sent | the true NAMES answer never reaches the app | S |
| `network_attached` | user; a binding joined the session (§4e) | dropped | a network attached elsewhere never appears | S |
| `network_detached` | user; a binding left the session (§4e) | dropped | a detached network keeps its rows and windows until reload | S |
| `no_such_nick` | user; 401 from something sent to `nick` (§4j) | dropped | a message to a nick that is not there is not reported | S |
| `notify_list` | user; the subject's watch list, `{networks: {"<id>": [{network_id, nick, added_at}]}}` | folded by `live.ts` into `watch.ts`, keyed by network id; drawn on the settings screen's watchlist page and the member menu | have |
| `own_nick_changed` | user; our own nick changed, by `network_id`: `{kind, network_id, nick}` (measured, `tests/live_nick.rs`) | **have**: `live.ts::applyEvent` hands it up as `Applied.ownNick` (it touches no window — the nick is the app's), and `App.tsx` keeps it in `ownNick` state plus a ref: the ref decides «is this row mine» in every callback bound once per session, the state redraws the chip. The socket effect no longer depends on `stage`, so a rename does not reconnect; `ownNick.test.ts` pins the fold and the three drop cases | have |
| `peer_away` | user; a peer's away text | folded by `live.ts` into one system row in the peer's conversation, or in `$server` when there is none (§5b) | have |
| `presence_changed` | user; `{network_id, nick, presence, initial, source}` — a watched nick came or went | folded into `watch.ts`; the dot on the member row and the sidebar row turns online/offline | have, for watched nicks |
| `presence_error` | user; `ERR_MONLISTFULL`, `ERR_TOOMANYWATCH` | dropped; a refused watch is already answered on the REST call | the push adds nothing the 4xx did not | S |
| `presence_snapshot` | user; cold-join presence `{network_id, nicks: {nick: state}}` | folded into `watch.ts` as the full map for that network | have, for watched nicks |
| `query_windows_list` | user; the full DM window list (§5f), keyed by network id | `live.ts` draws every window the list carries (resolving the id through `/boot`'s `networkId`) and never one twice | a DM the list no longer carries is still drawn: a close asked for **here** marks the window `closed`, one asked for from another client is not reconciled | S |
| `quit_part_reason_changed` | user; `null` is a meaning (§4d) | dropped | no setting to display | S |
| `read_cursor_set` | channel; `last_read_message_id` + badge count, also emitted after a 201 send (§5a); a DM needs its query window or answers 422 (§5l) | folded by `live.ts`; the per-window counters move live — never backwards, never twice (STATE §5.26) | a cursor moved on another device lowers this side's counters too | have |
| `recover_progress` | user; ghost-recovery progress | dropped | no recovery UI | S |
| `recover_result` | user; `succeeded`/`failed` + reason | dropped | as above | S |
| `server_reply` | requester; MOTD and other server text — the drain for the `info`/`version`/`motd`/`admin` query verbs (§2's table) | folded: `{network, source, lines}` becomes a block in `$server` — a heading naming the source (`SORGENTE: risposta del server`) and one row per line, blank lines kept, the whole burst in one frame | have |
| `server_settings_changed` | user; operator-owned settings (§8b, §8e) | dropped | nothing operator-owned is rendered | S |
| `session_identity_changed` | user; the NickServ verdict, gate on `identified` (§4) | classified, dropped | identity is never shown, so `+r` misreadings cannot happen and cannot be fixed either | S |
| `supported_umodes_changed` | user; the ircd's umode letters | classified: news about what the network *would* accept, deliberately draws nothing (§5b) | have |
| `topic_changed` | channel; the channel topic changed | folded by `live.ts`, with the header fed by the `:topic` row too — the event is what survives a part+join (STATE §5.28) | have |
| `umode_changed` | user; our own modes | folded by `live.ts` into a `$server` row naming the set (§5b) | have |
| `web_session_severed` | user; the flood ladder severed this bearer (§6) | folded by `live.ts`; the session returns to the door (STATE §7.5) | have |
| `who_reply` | requester; `/WHO` answer | folded by `live.ts` into one row per member — `nick (modi) · user@host · server · (realname) · canale` — plus `nessuno corrisponde` for an empty roster; `/who [canale｜maschera]` | the roster is a set of rows, not the dismissable table cic draws: no sorting, no column widths | S |
| `whois_avatar_ready` | user; a peer avatar finished caching, with its route | folded into `Applied.peerAvatar` (`live.ts`): the route is fetched once (`App.tsx::loadPeerAvatar`) and every whois card of that nick on that network is patched with it, so the photo appears without a second `/whois` | nothing — a route fetched twice is a Map hit, and a `404` is forgotten so a later cache can answer | closed |
| `whois_bundle` | requester; `/WHOIS` answer | folded by `live.ts` into a `WhoisCard` in the thread where the question was asked; the card's host is what `banhost`/`kickban` feed on (§4, §5b) | have |
| `whowas_bundle` | requester; `/WHOWAS` answer | folded by `live.ts` into one row: `nick!user@host · (realname) · uscito <when>`, or `nessun ricordo su questo server` when `not_found` | a history of several entries is not asked for: the verb answers with the last one only | S |
| `window_counts` | channel; unread + mention counts for the window | folded by `live.ts`; the sidebar counters move without a reload | `severity` collapses to one boolean (§1's `me` row) | have |
| `window_invite_declined` | user; drop the `:invited` banner | dropped | an invite refused from another client leaves this side's `invited` window standing (§1's residue) | S |
| `window_invited` | user; an inbound INVITE opened a not-joined window (§9, §4h) | folded by `live.ts`; the window opens in state `invited` with a row naming the inviter — `/join` accepts, `/decline` refuses (§1's invites row) | have |
| `window_pending` | user; a join is in flight | folded by `live.ts`; the window takes state `pending` | have |

Note on `event.rs::HANDLED` (2026-11-30): `read_cursor` was fixed — the list now spells
`read_cursor_set`, with a comment saying why. `nick_change` is still there, and it is
still not an event kind in §9 (it is a `message.kind`, §9a), so that one entry matches
nothing the server sends as an *event*; the classifier is permissive either way, so an
unknown kind is data, never an error.

## 3. Order of work

Five gaps to close first, because a human typing in the app meets them today. Each is
one line of acceptance.

1. **Window state on the user topic, and a way to join.** `joined`, `join_failed`,
   `kicked`, `window_pending`, `window_invited` are dropped and `POST /channels` is never
   called, so the window set is whatever `/boot` said. *Accept: `/join #nuovo` draws the
   window on `window_pending`, fills it on `joined`, and a `kicked` on yourself closes it.*
2. **Subscribe to what is drawn.** Both shells join the user topic plus `boot.channels`
   only (`tazzina-serve/src/main.rs::relay`, `src-tauri/src/lib.rs::relay`), while
   `boot.ts` creates DM windows from `heads` — so a DM window exists and never speaks.
   *Accept: a DM window from `/boot` receives its next message live, and so does `$server`.*
3. **Refusals reach the thread.** `App.tsx::onVerb` throws the reply away and
   `web_session_severed` is dropped, so a refused verb and a severed bearer both look like
   nothing happening. *Accept: a verb the server refuses (`forbidden`), a `429
   rate_limited`, and a `web_session_severed` each leave one visible row; the last returns
   to the door.*
4. **Counters that move without a reload.** `/me` is read once per session and
   `window_counts` / `read_cursor_set` are dropped, so the badge is a boot snapshot.
   *Accept: a message arriving in a background window raises its counter and the badge, and
   a cursor moved on another device lowers them, with no reload.*
5. **A member list the socket keeps honest.** Seeded once at session start: `members_seeded`
   is dropped, and the rename branch tests `row.kind === 'nick'` while `wire.rs` spells it
   `nick_change`. *Accept: a peer's rename updates their row, and a 366 re-seeds the list.*

**Status, same day.** All five are closed (STATE.md §7 items 1–5): window state on the user topic
plus `/join`–`/part`, subscribing to what is drawn (and an `open` control line for a window learned
after connect), refused verbs and `web_session_severed` reaching the UI, live
`window_counts`/`read_cursor_set`, and `members_seeded`. The payload shapes came from grappa's
`lib/grappa/session/wire.ex` and `channels_controller.ex`, and a capture on the local bouncer
confirmed them before any code was written. Closed earlier: paging back and read state
(`App.tsx::onRead`).

## 4. The reference client's nick menu

Read for this section on 2026-11-28, from `vjt/grappa-irc` at `main`:
`cicchetto/src/UserContextMenu.tsx` (the item list), `cicchetto/src/lib/opsMenu.ts` (the
three ban rows), `cicchetto/src/lib/menuPosition.ts` (the placement arithmetic) and
`cicchetto/src/lib/socket.ts` (the pushes each row sends). No shape is quoted from memory.

The shape to copy is not the list, it is the rule around it: **one fixed list, every row
always drawn, and a row your rank cannot reach is disabled — never hidden.** Op, deop and
the rest therefore sit in the same place on every nick, and a plain member learns what a
channel oper can do by opening the menu.

| Row | cicchetto | tazzina today |
| --- | --- | --- |
| Op, Deop | `pushChannelOp`/`Deop`, gated on own `@` | same, gated on your own prefix being `~`, `&` or `@` |
| Halfop, Dehalfop | not on the menu (upstream has no such verb; `MODE +h` is grappa's spelling) | present, shipped in `command.rs::Grant` |
| Voice, Devoice | `pushChannelVoice`/`Devoice`, own `@` gates them | same, and a half-op may use them |
| Kick | bare `KICK`, empty reason — a menu has nowhere to type one | same |
| Ban nick | `buildBanMask("nick")` → `nick!*@*` | `nick!*@*`, the same mask |
| Ban host | `resolveUserhost` then `*!*@host`; a cache miss is `not_cached`, surfaced as "run /whois first" | **done, from the other door**: the host comes from the WHOIS answer already on screen, and the row is grey (with the reason in its title) until that answer exists |
| Kickban | resolves the host at click time, bans in the subject's ban type, then kicks | **done**: `ban` then `kick`, in that order, from the same WHOIS host |
| WHOIS | `pushWhois(network_id, nick, null)`, always enabled; the reply paints a `WhoisCard` | **done**: `Command::Whois` (`{network_id, nick, server: null, source: "user"}`), `whois_bundle` folded by `live.ts`, answered as a `WhoisCard` in the thread where the question was asked |
| CTCP ▸ VERSION, TIME, PING, CLIENTINFO, USERINFO, SOURCE | `sendCtcpQuery` per verb, in a submenu | **measured, refused by this build**: `POST …/messages` answers `400 bad_request` for `{"ctcp_target":"VERSION"}` and `400 invalid_line` when a body comes too, whatever the target (a channel or a nick). Until grappa accepts the field there is nothing to send, so the menu has no row rather than a row that fails. The sibling field `notice_target` does work, and is implemented (`/notice`). And the measurement above covers the **REST door only**: the socket, read at `a19c888`, has no CTCP verb either: it carries the bare RFC queries `info` and `version` (§2's table), whose answers drain through `server_reply` — now folded into `$server` — and NOTHING CTCP-shaped. That socket measurement is what `tests/live_server_reply.rs` now holds: the two doors answer, a CTCP query has no door at all |
| Notifications ▸ mention | notifies when a mention arrives in a channel you are not reading | **done**: decided in `notify.ts` (word-boundary mention, muted and own rows ignored, only while the app is hidden), raised by the desktop's `notify` command |
| Tray | icon with «show» and «quit», close-to-tray | **done**: closing hides, the menu is the way back, and a desktop without a tray keeps a working close button |
| Encrypted query | opens the encrypted window; disabled on your own nick | out of scope until STATE §7 item 8 |
| Query | opens the DM window, canonicalises the nick case-insensitively, focuses it | **done**: the row, `/query` and `/msg` draw the window named after the peer (§5l), subscribe its topic, focus it, and push `open_query_window` so the server holds the row — the window then comes back from `query_windows_list` on every client. Seen both ways: two windows opened by cicchetto appeared here at join, and one opened here appeared in cicchetto |

Two consequences for the client, both now implemented:

- `ui/src/menu.ts` is the placement seam: prefer below-right of the press point, flip at the
  far edge, clamp when a flip would underflow, pin a menu taller than the viewport and let
  the stylesheet scroll it. Pure, so `ui/src/menu.test.ts` covers the arithmetic without a
  layout engine.
- `ui/src/members.ts::actionsFor` returns the fixed row list with `enabled` per row, and
  `ui/src/components/ProfileRail.tsx` opens it on `contextmenu` at the pointer, with the
  row's own corner for Enter and Space.

## 5. What cicchetto has, and what we do about it

The question this section answers, in the words it was asked in: *if cicchetto has a feature, do
we have to have it too?* No — not as a rule, and not as a score. cicchetto is the reference
client, so it is a **source of decisions**, never a checklist. Three questions decide a row, and a
"no" anywhere means no row in this client and a reason in the last column:

1. **Would a reader meet its absence as a wall?** Not "would it be nice": is there a thing a hand
   reaches for and does not find.
2. **Is it the client's job at all?** `NON-GOALS.md` refuses things at the server; this build
   refuses things it measured (`PARITY` §4, CTCP: `400`, so no row rather than a row that fails);
   and admin is unreachable by design (`403 client_token_scope`, §0).
3. **Can the acquisition be verified?** A claim that cannot be reproduced with a command in
   `STATE.md` §9 is not ready to be a row here.

Two facts about the reference client shape the whole table. It is **also the server's admin
console** — ten files under `cicchetto/src/admin/` — and it is **a PWA**, so a good part of its
surface exists because a browser needs it. Neither transfers, and neither is laziness on our side.

### 5a. Writing, and reading a thread

| feature | cicchetto (where) | tazzina today | verdict |
|---|---|---|---|
| Tab completion of nicks and commands | `lib/tabCompletion.ts`, `SubjectAutocomplete.tsx` | **done**: `complete.ts` finishes the word under the caret — nicks from `window.members`, channels from the windows the session knows, commands from `slash.ts::COMMANDS` — addresses a nick at the head of the line (`nick: `), stays out of the way of punctuation, and leaves Tab alone when it has no answer | done, S |
| A command menu over the composer | `CommandMenu.tsx` | `slash.ts` + a `/help` row in the thread | have, in another shape |
| Quote a row into the composer | `lib/addQuote.ts`, `lib/replyQuote.ts` | the reply half is done, and it fills the composer (`quote.ts`): `<nick> what they said << `, body cut at 100 code points with `...` past them because the nick is not what overflows, a second reply appends instead of repeating the marker, and a system row has nothing to quote. The old reply *bar* is gone — the protocol has no reply field, so the line the reader sends is the whole quote, read before pressing enter | have, for reply; `!addquote` (the archive verb) waits for the bot that understands it |
| Draft recalled with the up arrow | `lib/compose.ts` | done: up and down walk the lines that window already sent (`drafts.ts`, fifty per window, no immediate duplicate), only from the edge of the draft so a multi-line message keeps its own arrows, and stepping down past the newest gives the unsent draft back | the history lives for the session, not across a reload |
| Actions on a message row (copy, select) | `MessageContextMenu.tsx`, `lib/messageMenu.ts` (`copyMessageRow`, `selectMessageText`) | done: right-clicking a row opens `MessageMenu.tsx` with two rows — «Copia la riga» (`messageMenu.ts::rowText`: `nick: body`, the attachment's name when there are no words, the sentence alone for a system row) and «Seleziona il testo», which selects the row's own contents so a partial copy is one drag away. One menu per thread, not per row; the global `contextmenu` block in `main.tsx` stays, and the row asks for its own menu instead of fighting it | copying several rows at once (`rowsText` exists and is tested) has no gesture yet: the drag that would need it is the native selection, which already copies |
| mIRC formatting codes | `MircText.tsx`, `lib/mircFormat.ts`, plus a strip-formatting setting (`lib/stripFormatting.ts`) | done, both halves: `mirc.ts` parses the whole control set — `\x02` bold, `\x1d` italic, `\x1f` underline, `\x1e` strike, `\x11` monospace, `\x16` reverse, `\x0f` reset, `\x03[fg[,bg]]` over the 99-colour palette with `99` = default, `\x04[rrggbb[,rrggbb]]` hex with a partial one refused, and `\x01` left as text — resolves colours to `#rrggbb` so the renderer never learns the palette, and `RichText.tsx` draws each run with its attributes while the markup parser works on the surviving text. Settings ▸ Aspetto ▸ «Codici di formattazione» chooses *as the sender chose* or *togli la formattazione*, which keeps the run boundaries and drops every attribute (one parser, not a second stripper). Copy and quote take `mircPlainText`, so the control bytes never reach the clipboard or the reader's own line | the strip switch is per device, like every other display choice, and colour 99 inside a themed client paints the sender's default rather than this theme's — reading the theme as CSS variables would be a second palette to keep in step |
| Thread search | — | `Ctrl/⌘+F`, `search.ts` | ours, and it is not in this table's source |

### 5b. Windows, channels and people

| feature | cicchetto (where) | tazzina today | verdict |
|---|---|---|---|
| Channel directory, featured list, join from it | `DirectoryPane.tsx` (`GET /directory`, `/featured`) | done: the globe button in the sidebar opens `DirectoryDialog.tsx` — `GET …/directory` paged by `next_cursor` plus `GET …/featured`, per-network tabs, search, and a join button per row that uses the same `POST …/channels` door as `/join`; a row already open as a window reads «Aperto» and is disabled | have |
| WHOIS as a card in the thread | `WhoisCard.tsx` | done: `Command::Whois` → `whois_bundle` folded by `live.ts` → a card in the thread where the question was asked (`components/WhoisCard.tsx`), §4 | have |
| WHOWAS | `WhowasCard.tsx` | done: `Command::Whowas` → `whowas_bundle` folded by `live.ts` → one row where the question was asked (`/whowas <nick>`) | have |
| Ban list window | `BanlistModal.tsx` | done: `Command::Banlist` → `banlist_bundle` → one row per mask, `#canale · maschera (da chi)`, and a row that says `elenco vuoto`; `/banlist [lettera]` | have |
| WHO / LUSERS / USERS | `WhoModal.tsx`, `LusersCard.tsx` | done, both as rows where the question was asked: `Command::Who` → `who_reply` → one row per member (`/who [canale｜maschera]`, the field keeps the wire's `channel` even for a mask), and `Command::Lusers` → `lusers_bundle` → three rows covering all twelve integers (`/lusers [maschera [server]]`); `crates/tazzina-core/tests/live_{who,lusers}.rs` prove the two shapes against a local grappa | have for WHO and LUSERS; USERS has no verb upstream |
| NAMES and MODE dialogs | `NamesModal.tsx`, `ModeModal.tsx` | both done. NAMES: the head menu's «Chi c'è» opens `NamesDialog.tsx`, the roster grouped by the **network's own** prefix order (`ranksOf(window.isupport)`), with a search that reads a leading sigil as a rank. MODE: the head menu's «Modi del canale» opens `ModeDialog.tsx`, whose switches are the letters that network actually has (`isupport.ts`), whose positions are the server's own snapshot (`channel_modes_changed`), and whose line is computed from the difference only (`mode.ts`): `+` additions in table order then `-` removals, values only where the class takes one, `-l` never carrying the limit it drops, and an untouched switch never travelling. Nothing to change means the button is disabled rather than sending an empty `MODE`. `crates/tazzina-core/tests/live_mode.rs` proves `+m` sets and `-m` clears against the local grappa; `mode.test.ts` the line itself | have |
| Ignore list as settings | `IgnoresSettings.tsx` | done: settings ▸ Ignora — per-network masks over `GET/POST /networks/:slug/ignores` and `DELETE /ignores/:mask?text_pattern=`, the **pair** drawn as one row (`mask · testo`), add form with the optional text, refusals with the server's token (`invalid_mask`, `list_full`). Nothing broadcasts a change, so the page reads its own answer; `crates/tazzina-core/tests/live_ignores.rs` proves the round-trip against a local grappa, including the same mask with two patterns being two rules and an idempotent `not_ignored` | have |
| Watchlist (notify on a nick) | `WatchlistsSettings.tsx`, `notify_list` | done: settings ▸ Watchlist (add input, per-network lists, presence dot, remove), «Guarda»/«Smetti di guardare» in the member menu, live `notify_list`/`presence_*`; proven in the browser: adding «ax» drew the row offline, ax joining the ircd turned the dot online, unwatch removed the row | have |
| Keyword highlights | `WatchlistsSettings.tsx` (the highlight section beside the notify lists), `lib/highlightList.ts` | done: settings ▸ Watchlist ▸ «Parole in evidenza» — the `watchlist` push on the user topic (`{action: "list"｜"add"｜"del", pattern}`) answers `{patterns}`, the whole list, on the caller's own `ref`; there is no broadcast, so the rows drawn are always the last answer and a refusal is shown with the server's token (`crates/tazzina-core/src/watchlist.rs`, `highlights.ts`, `components/HighlightList.tsx`) | have |
| Mentions digest window | `MentionsWindow.tsx`, `mentions_bundle` | done, as a **block in `$server`**: the heading names the away window and the count, one row per mention (`canale · mittente: testo`), and a closing row when the server's scan hit its cap. The bundle is one flat list and each row names its own window, so grouping is the client's job; muted conversations are dropped upstream (`§5k`), and a null body reads «(senza testo)» rather than as an empty line | have |
| Archive pane | `ArchiveModal.tsx`, `archive_changed` | done: a dialog off the sidebar (`ArchiveDialog.tsx`) over `GET …/archive` and `DELETE …/archive/:target`, per network, with the kind and `last_activity` (milliseconds, as a row's `server_time`) and a × that purges. A purge is a 204 with no body, so the row leaves because the list was read again. `archive_changed` is still classified and dropped: the pane re-reads on open, which is the same answer with one request more | have, minus the live refresh |
| Umode dialog | `UmodeModal.tsx`, `lib/umodes.ts` | done, as a **verb and a row** rather than a dialog: `/umode +i` sends `umode` `{network_id, modes}` (the server turns it into `MODE own_nick +i`), and both `umode_changed` and `supported_umodes_changed` are classified — the first lands in `$server` as a row naming the set, the second is news about what the network *would* accept and deliberately draws nothing. The event names the network by id, so `/boot`'s id → slug pairs place it | have, no dialog |
| Peer-away banner | `PeerAwayBanner.tsx` | done, as a **row**: `peer_away` (user topic, `{network, peer, message}`, one per bare 301) lands as one system row in that peer's conversation, or in `$server` when there is none. Not a banner on purpose: `§9a` makes the absence of a "back" row the signal, so a banner could never be cleared honestly | done, in another shape |
| The `$server` peek card | `ServerPeekPanel.tsx` (issue 2625), `ServerReplyModal.tsx`, `lib/serverPeek.ts` | done, in a row rather than a modal: the four query verbs (`/info`, `/version`, `/motd [server]`, `/admin [server]`) each land their whole `server_reply` burst in `$server` — a heading naming the source, then the server's own lines in wire order, blank ones included because INFO art and MOTDs are made of them. The tables worth peeking at (`umode_changed`, `motd`, `info`) therefore all arrive in the same window, and a modal would be a second place to read the same fact. `crates/tazzina-core/tests/live_server_reply.rs` proves the two bare doors against the local grappa | have, no modal |
| Jump to the next active window | `NextActiveButton.tsx`, `lib/activeWindows.ts` | `Alt+↑`/`Alt+↓` walk the whole list (`listNav.ts`) | have, in another shape |
| Closing a window by hand | `lib/windowClose.ts` | done: channels offer `/part` (marks `left`), conversations offer «Chiudi la conversazione» → `/close` → `close_query_window {network_id, target_nick}` and the window goes `closed` with its scrollback kept; a closed window's menu offers `/query` to reopen it, which asks `open_query_window` again. `crates/tazzina-core/tests/live_query.rs` proves the server's own list loses the row | a message arriving in a closed conversation redraws it live, which is the client's choice, not the server's |
| Read cursor advanced on focus-leave and browser blur | `README`, "read state is server-owned" | written per row while the window is read and visible (STATE §5.26) | **keep ours** — same server cursor, and ours is the one with the bug already paid for |
| Menu rows disabled by rank | `UserContextMenu.tsx` | every row live, with the reason in its title (`f0fcb99`) | **keep ours** — a belief goes stale, and a grey row costs the channel |

### 5c. Media, account, shell

| feature | cicchetto (where) | tazzina today | verdict |
|---|---|---|---|
| Upload a file and share the link | `DropUploadZone.tsx`, `lib/uploadOrchestrator.ts` (`POST /api/uploads`) | done: paperclip and paste upload via `POST /api/uploads` (10 MiB cap, 413 `file_too_large` surfaces as a row) and post the returned link through the ordinary send path | have |
| Media opened by click, never in the scrollback | `MediaViewerModal.tsx` (README principle 7) | done: an `/uploads/<slug>` link in any body draws the attachment card, which is an external link (`target="_blank"`) — never an embed in the thread | have |
| Client-side video transcode before upload | `lib/videoTranscode.ts` | nothing | **never** — the wire stays text, and a transcode pipeline is a media app |
| Read-aloud and dictation | `AudioDock.tsx`, `AudioMiniPlayer.tsx` (README principle 9) | nothing | **never, by us** — a desktop already has a screen reader and dictation; per-app voice is a second, worse one |
| Themes from the server | `ThemeGallery.tsx`, `lib/themesApi.ts` | six local palettes, one persisted id (STATE §4.9) | **never** — the palette is the contract between skins, and it is not a server's to send |
| Avatar upload and profile edit | `PUT /networks/:network_id/avatar` (multipart `file`, image MIMEs only), `DELETE …/avatar`, `GET …/peer_avatar/:slug`; `PATCH …/profile` is the CTCP profile (§1) | the label half: settings ▸ Connessione ▸ «Rete e identità» ▸ Avatar — a file picker whose bytes travel base64 (the two shells share one shape), the MIME checked against the server’s own image allowlist (`avatar.ts`) **before** sending, the stored URL drawn from the credential the write answers, and a «Togli l’avatar» that sends the DELETE. Profile editing was already done (per-network identity + the five USERINFO fields). Measured: a metadata-free image is refused `422 metadata_strip_failed` — grappa wipes tags with `exiftool -all=` and copies back only `Orientation`/`ICC_Profile`, so «nothing to keep» is exiftool exit 1; a phone photo always carries one, and `tests/live_avatar.rs` builds a 1×1 PNG with a real `eXIf` Orientation to prove the round trip | peer avatars: done too. `whois_bundle` carries `avatar_url` when the server already cached one, and `whois_avatar_ready` patches a card that was drawn too early; both name the same path, which carries the network **id** rather than a slug, so it is passed through as it arrived and never rebuilt. The bytes go through the shells as base64 — an `<img src>` cannot send a bearer — and land in state as a data URL keyed by that route, so a card with one draws the photo and a card without draws the monogram as before. Measured: an uncached peer is a `404 not_found`, and the route is `401 unauthorized` without a bearer (`tests/live_avatar.rs`) — that absence is what most peers give, because the cache is filled only when somebody answers a CTCP AVATAR | closed |
| Perform, aliases, vhost | `PerformSettings.tsx`, `AliasSettings.tsx`, `VhostSettingsPage.tsx` | all three are done. Perform: settings ▸ Connessione ▸ «Comandi all'ingresso» — `GET/PUT /networks/:slug/perform`, the list as ONE newline-separated string (`""` clears it), the oper password write-only with leave-blank-to-keep (an empty box keeps it, its own button sends `""`), and the note that it applies at the next connect; `crates/tazzina-core/tests/live_perform.rs` proves the round-trip against a local grappa. Vhost: «Indirizzo di uscita» — `GET/PUT /me/settings/vhost` as one view for the whole identity (`{available: [{address, in_pool, granted, name}], selection}`, where `name` is the reverse-DNS label the server resolves and never persists), a checkbox per allowed address with «concesso»/«fuori pool», and the order of the picks kept because it is the order the server tries; a `403 forbidden_vhost` is shown in the server's own words. `crates/tazzina-core/tests/live_vhost.rs` reads, writes and restores. Aliases: «Alias dei comandi» — `GET/PUT /me/settings/aliases` edits the whole map at once (an empty map clears every alias, which is why the body is wrapped under an `aliases` key), and the **expansion is the client's**, ported from cicchetto's grammar into `alias.ts`: `$1`…`$9`, `$N-`, `$*`, the rest appended when the template has no placeholder, a depth cap of 5 and a cycle named instead of a hang. The composer expands before the parser, so an alias shadows any built-in of the same name — as it does upstream, where the same map shadows the same table (`tests/live_aliases.rs` proves the server's normalisation, `alias.test.ts` the grammar) | have |
| Per-network identity, CTCP profile, keepnick, park/reconnect | `SettingsDrawer.tsx` — the identity editor (nick + ident + realname, live-applied through `PATCH …/identity`, #476/#478) and the KVIrc-style USERINFO profile beside it; park/reconnect of one network rides `PATCH /networks/:slug` (ruling D, §4n) | done: settings ▸ Connessione ▸ «Rete e identità» (`NetworkPane.tsx`) — `GET /networks` fills the form, because the list row carries identity, profile and `keep_nick` and every write is omit-versus-blank, so a blank form would erase what it never asked; identity and profile each save **only the boxes that changed** (`""` erases), the identity note says a new nick bounces the session while the profile does not, `keep_nick` is a switch (a bool, never a silence), and park takes the QUIT reason typed beside the button or connects again; «Rinomina ora» is the other nick write — `POST …/nick` renames the session in use and reconnects nothing, where «Salva» stores the credential and takes effect at the next connect (§3); each write redraws the credential the server answered. The two secrets sit below the avatar: the services password is a write-only field with its button disabled while it is empty (a blank one is a 400 upstream and never «erase»), and the server password shows only whether one is stored — the read is `{server_pass_set}`, so the screen draws set-ness, offers «Salva» and, when there is one, «Cancella» that sends `""`. `crates/tazzina-core/tests/live_network.rs` proves the read and the idempotent writes, `crates/tazzina-core/tests/live_password.rs` the server password's read, its innocuous clear and the 422 on a value that is not one wire token (it never sets a real one: a stored secret is spent by the next registration and would break every later live test), `network.test.ts` the change sets and `secrets.test.ts` the two payload shapes — an absent `server_pass` is the read, `""` is the erase | have, minus attach/detach (§1) |
| TOTP on the door | `TotpSettings.tsx` | done: `POST /auth/login` answering 202 `two_factor_required` + `challenge_token` turns the door into a code step (`Onboarding.tsx`); `POST /auth/totp/verify` answers with the token. A wrong code is 401 `invalid_two_factor` and burns the challenge, so the door re-asks login for a fresh one before the next try | have |
| Passkeys, registration, recovery | `PasskeySettings.tsx`, `RegistrationWizardModal.tsx`, `RecoverModal.tsx`; the management doors are `/me/passkeys` registration/mode/passwordless + DELETE (335–342), and the **login** doors are `/auth/passkeys/options`/`verify`/`second-factor`/`recover` (280–283) | nothing on either side | split by the perimeter (§0). The management half (335–342) is `:full_session` and answers a per-client token `403 client_token_scope`. The login half (280–283) is reachable on paper and not in practice: WebAuthn pins a credential to an **RP ID** that must be a suffix of the page's own origin, and a client served from `tauri://localhost` or `127.0.0.1:4173` cannot answer a challenge minted for grappa's domain. Only a client served from the same registrable domain could, and that is a deployment choice, not a wire contract | never (management: the scope; login: the RP ID) |
| Delete your own account | `DeleteAccountModal.tsx` — the destructive button stays disabled until the exact account name is typed (#157), over `DELETE /me` (352) | nothing | never from a client: `DELETE /me` sits in the `:full_session` block (324–398) and answers a per-client token `403 client_token_scope` (§0) |
| Share a session (`share_token`) | `ShareSessionModal.tsx`; the visitor's half is `ShareConsume.tsx` + `POST /auth/share/consume` (289) | the **consume** half is done: the door (`Onboarding.tsx`) has a folded «Ho un link di condivisione» — the reader pastes the whole URL, `share.ts::tokenOfLink` takes the token out of the **fragment** (the one part a browser never sends), and the answer is the login envelope, so it enters through the same `enterWith` the password and the TOTP step use. `tests/live_share.rs` measures the refusals a client can reach: a forged token is `401 unauthorized`, a blank one `400 bad_request` | split by the perimeter (§0): **minting** is `POST /me/share-token` (371), in the `:full_session` block, so a client cannot mint one at all — it needs a browser session on the server. That half is never, by the scope |
| Receive a DCC offer | (server side, `NON-GOALS.md` since #2089) | both halves. The arrival: a transferred file lands as a `privmsg` with a `/dcc_files/<slug>` link and draws a card like an upload (`upload.ts`). The consent: the offer draws as a strip above the thread, in the window its payload names (`DccBanner.tsx`, `dcc.ts`), carrying who is offering and what — «{from} ti offre {file}» — with «Accetta»/«Rifiuta», and a cold read per network (`GET …/dcc_offers`) for the offers that were already held when the socket opened | one gap left, and it is the automatic answer: `GET/PUT /dcc-auto-accept` (§4c) is unwired, so every offer is a question and none is ever taken for the user (S) |
| Encrypted queries | `EncryptedChatPane.tsx`, `lib/e2e/*` (vodozemac in wasm); the pairing half is `AddDeviceOffer.tsx`/`AddDevicePanel.tsx`/`PairJoin.tsx`/`PairResults.tsx` | nothing | the one **L** that changes what the product is (STATE §7.8). The perimeter splits it too (§0): the `/e2e/pairings` relay (378–383) is `:full_session`, so a client cannot pair a device, while the encrypted **upload** door (`POST /api/uploads/encrypted`, §4k) rides the uploads scope and can be reached |
| Admin console | `admin/*` (ten files) | nothing | **never** — `/admin/*` answers `403 client_token_scope` to a per-client token; a third-party client cannot reach it by design |
| Service worker, install splash, CRT splash, matrix rain, swipe recall, touch gestures, viewport hacks | `service-worker.ts`, `InstallSplash.tsx`, `CrtSplash.tsx`, `MatrixRain.tsx`, `lib/swipeRecall.ts`, `lib/touchGesture.ts`, `lib/viewportHeight.ts` | nothing | **never** — a native window is not installed, has no thumb, and needs no splash |
| A mention while the window is closed | README principle 8: browser push, or nothing | the tray plus a native notification | have, by another door |

### 5d. What this changes now

Tab completion, WHOWAS, the ban list, the channel directory, WHO and LUSERS are done. What is left
at the top lives in the table above — `§3` still owns the order of everything else, and a row here
is a verdict, not a schedule.

The point of the table is that the next "cicchetto does it" gets a link: `take it` with an effort,
`later` with a reason it can wait, or `never` with the sentence that settles it. A feature is not
adopted because the reference client has it; it is adopted because a reader reaches for it, the
server serves it, and a command can prove it.

