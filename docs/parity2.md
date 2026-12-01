# PARITY 2 — every route, every verb, every event

The second parity audit, re-derived from source. Written 2026-12-01.

- grappa (server): `vjt/grappa-irc` at `a19c888` — the router, the wire modules and
  `CLIENT_PROTOCOL.md` read directly, never quoted from memory.
- tazzina (client): this repository at `099da95` — audited via `git show`, because the
  tree was being edited while the audit ran (the session committed `a785af0` and
  `19d6929` mid-audit; every row below is pinned to the hash it was read at).
- `docs/PARITY.md` at the same `099da95`, re-read whole.
- Re-read **the same day, at tazzina `f73a214`**, with grappa re-cloned at the same
  `a19c888`: four rows below had moved (§6.6 and three of §7), and the router's 204 route
  lines still partition as 148 client + 51 admin + 5 test. Every correction names the line
  it rests on at the hash it was read at; the verdicts above are otherwise untouched.

What this adds over PARITY.md: **every item individually** — PARITY aggregates routes into
feature areas; this lists each of the 148 client routes, 33 socket verbs and 68 push events
with its own row and its own evidence. And it audits PARITY.md itself: §6 names what that
document no longer says true. PARITY.md remains the living matrix; this file is the dated
cross-check. Verdicts here are **code verdicts** — a row says `have` when the `rest.rs`
method or the `live.ts` fold exists at the cited line; the live tests named in PARITY's
rows and `docs/STATE.md` remain the runtime proof.

## 1. The routes — 148 client, 51 admin, 5 test

The 51 admin routes (2 loopback, `router.ex:142-143`; 49 operator console, `router.ex:159-256`)
are dropped: `:admin` gates on peer address or `is_admin`, a third-party client has no
business there. The 5 test routes (`router.ex:266-271`, `871-876`) are compile-gated
`Mix.env() in [:dev,:test]` and absent from prod. Everything a client can reach is below.

| METHOD path | grappa | tazzina | verdict |
|---|---|---|---|
| **public, no pipeline (3)** | | | |
| GET /healthz · /service-worker.js · /*path | router.ex:136, 893-894 | — | dropped: probe and the reference SPA's own bundle |
| **/auth (7)** | | | |
| POST /auth/login | router.ex:278 | `login_step` rest.rs:1112 | have |
| POST /auth/totp/verify | router.ex:279 | `totp_verify` rest.rs:1125 | have |
| POST /auth/passkeys/options | router.ex:280 | `passkey_options` rest.rs:1146 | have |
| POST /auth/passkeys/verify | router.ex:281 | `passkey_verify` rest.rs:1168 | have |
| POST /auth/passkeys/second-factor | router.ex:282 | `passkey_second_factor` rest.rs:1175 | have |
| POST /auth/passkeys/recover | router.ex:283 | `passkey_recover` rest.rs:1187 | have |
| POST /auth/share/consume | router.ex:289 | `share_consume` rest.rs:1218 | have |
| **/push, /api (2)** | | | |
| GET /push/vapid-public-key | router.ex:301 | `vapid_public_key` rest.rs:1641 | have |
| GET /api/config | router.ex:315 | `config` rest.rs:1088 | have |
| **full-session scope (24)** | | | |
| GET /me/totp | router.ex:331 | `me_totp` rest.rs:2078 | have |
| POST /me/totp/enrollment · /confirm · DELETE | router.ex:332-334 | `totp_enroll`/`totp_confirm`/`totp_disable` rest.rs:2090-2123 | have |
| GET /me/passkeys · registration/options · registration · mode/options · mode · passwordless/recovery · passwordless/options · DELETE /me/passkeys/:id | router.ex:335-342 | — | missing: passkey management, by choice (PARITY §5c) |
| DELETE /me | router.ex:351 | — | missing: self-service wipe, by choice (PARITY §5c) |
| GET/POST /me/client-tokens · DELETE /me/client-tokens/:handle | router.ex:356-358 | `client_tokens`/`client_token_create`/`client_token_delete` rest.rs:2131-2151 | have |
| POST /me/share-token | router.ex:371 | `share_token_mint` rest.rs:2160 | have |
| POST /e2e/pairings · /offer · /:id/join · /:id/messages · GET /:id/messages · DELETE /:id | router.ex:378-383 | — | missing: the pairing relay (§7) |
| DELETE /session/networks/:slug | router.ex:398 | — | missing: park is this shell's answer (PARITY §1) |
| **main authenticated scope (49)** | | | |
| DELETE /auth/logout | router.ex:404 | `logout` rest.rs:1233 | have |
| POST /session/networks | router.ex:418 | `session_attach` rest.rs:1325 | have |
| GET /me | router.ex:420 | `me`/`me_state` rest.rs:1239-1246 | have |
| GET /boot | router.ex:437 | `boot` rest.rs:1301 | have |
| GET/PUT /me/settings/notification-prefs | router.ex:445-446 | `setting`/`setting_set` rest.rs:2510-2519 | have |
| GET/PUT /me/settings/upload-ttl-seconds | router.ex:453-454 | `upload_ttl`/`upload_ttl_set` rest.rs:2276-2286 | have |
| GET/PUT /me/settings/show-peer-profiles | router.ex:460-461 | `peer_profiles`/`peer_profiles_set` rest.rs:2301-2307 | have |
| GET/PUT /me/settings/upload-confirm-enabled | router.ex:467-469 | `upload_confirm`/`upload_confirm_set` rest.rs:2322-2330 | have |
| GET/PUT /me/settings/ban-mask-form | router.ex:476-477 | `setting`/`setting_set` rest.rs:2510-2519 | have |
| GET/PUT /me/settings/auto-away-debounce-seconds | router.ex:484, 488 | `setting`/`setting_set` rest.rs:2510-2519 | have |
| GET/PUT /me/settings/quit-part-reason | router.ex:497-498 | `setting`/`setting_set` rest.rs:2510-2519 | have |
| GET/PUT /me/settings/auto-away-reason | router.ex:504-505 | `setting`/`setting_set` rest.rs:2510-2519 | have |
| GET/PUT /me/settings/away-nick-suffix | router.ex:511-512 | `setting`/`setting_set` rest.rs:2510-2519 | have |
| GET/PUT /me/settings/vhost | router.ex:518-519 | `vhost`/`vhost_set` rest.rs:2743-2753 | have |
| GET/PUT /me/settings/aliases | router.ex:527-528 | `aliases`/`aliases_save` rest.rs:2570-2580 | have |
| GET /me/settings/command-counts | router.ex:534 | — | missing: read side (the POST is `have`, rest.rs:2531) |
| POST /me/settings/command-counts | router.ex:535 | `command_count` rest.rs:2531 | have |
| GET/PUT /me/settings/display-prefs | router.ex:543-544 | `display_prefs`/`display_prefs_set` rest.rs:2542-2556 | have |
| GET /themes · /me/themes · POST /themes | router.ex:553-555 | `themes`/`my_themes`/`theme_create` rest.rs:2341-2414 | have |
| GET /themes/backgrounds | router.ex:559 | `theme_backgrounds` rest.rs:2480 | have |
| GET /themes/unpublished · /themes/:id | router.ex:565-566 | — | missing: the lists suffice this client |
| PATCH/DELETE /themes/:id · publish · unpublish · copy | router.ex:567-571 | `theme_update`/`theme_delete`/`theme_publish`/`theme_unpublish`/`theme_copy` rest.rs:2372-2426 | have |
| GET/PUT /me/theme | router.ex:573-574 | `me_theme`/`me_theme_set` rest.rs:2350-2490 | have |
| GET /networks | router.ex:576 | `networks` rest.rs:2598 | have |
| GET/POST /push/subscriptions · PATCH/DELETE /push/subscriptions/:id | router.ex:583-588 | `push_devices`/`push_subscription_add`/`push_device_rename`/`push_device_remove` rest.rs:1650-1709 | have |
| GET /api/server-settings | router.ex:592 | `server_settings` rest.rs:2068 | have |
| **upload scope (3)** | | | |
| POST /api/uploads | router.ex:603 | `upload_b64` rest.rs:1385 | have |
| POST /api/uploads/encrypted | router.ex:607 | `upload_encrypted_b64` rest.rs:1416 | have |
| POST /themes/background | router.ex:614 | `theme_background_url`/`theme_background_b64` rest.rs:2449-2459 | have |
| **public slugs (2)** | | | |
| GET /uploads/:slug · /dcc_files/:slug | router.ex:658-659 | — (viewer by path prefix, `upload.ts`; no bearer on the wire) | have, limit: viewer only, not `rest.rs` |
| **/networks/:network_id (57)** | | | |
| PATCH /networks/:id · /identity · /profile · /keep_nick | router.ex:665-686 | `network_state`/`network_identity`/`network_profile`/`network_keep_nick` rest.rs:2609-2661 | have |
| PUT /networks/:id/avatar · DELETE | router.ex:690, 852 | `avatar_put`/`avatar_delete` rest.rs:1442-1463 | have |
| GET /networks/:id/peer_avatar/:slug | router.ex:698 | `peer_avatar` rest.rs:1482 (route from the wire) | have |
| POST /networks/:id/e2e/messages | router.ex:728 | `e2e_send` rest.rs:1911 | have, limit: CLI only, no webview door |
| POST /networks/:id/e2e/devices | router.ex:729 | `e2e_device_add` rest.rs:1730 | have, limit: CLI only, no webview door |
| GET /networks/:id/e2e/devices | router.ex:730 | `e2e_devices` rest.rs:1719 | have |
| DELETE /networks/:id/e2e/devices/:did | router.ex:731 | `e2e_device_remove` rest.rs:1740 | have, limit: CLI only |
| GET · POST …/devices/:did/inbox · /ack | router.ex:732-733 | `e2e_inbox`/`e2e_inbox_ack` rest.rs:1784-1809 | have, limit: CLI only |
| GET · POST …/devices/:did/keys · claim · copies | router.ex:734-737 | `e2e_keys_read`/`e2e_keys_upload`/`e2e_claim`/`e2e_copies` rest.rs:1830-1886 | have, limit: CLI only |
| PUT · GET …/e2e/list · DELETE …/e2e/keys | router.ex:738-740 | `e2e_list_put`/`e2e_list`/`e2e_keys_drop` rest.rs:1751-1774 | have, limit: CLI only |
| GET · POST …/e2e/requests · accept · refuse · DELETE | router.ex:744-748 | `e2e_requests` … `e2e_request_dismiss` rest.rs:1928-2007 | have |
| GET · POST · DELETE …/dcc_offers(/:offer_id) | router.ex:750-752 | `dcc_offers`/`dcc_accept`/`dcc_refuse` rest.rs:1571-1600 | have |
| GET · PUT …/perform | router.ex:758-759 | `perform`/`perform_save` rest.rs:2762-2774 | have |
| PUT …/password | router.ex:766 | `password_set` rest.rs:2681 | have |
| GET · PUT …/server_pass | router.ex:774-775 | `server_pass`/`server_pass_set` rest.rs:2695-2707 | have — **but the desktop IPC binding is broken (§6.6)** |
| GET …/channels | router.ex:777 | — (the tree read rides `/boot`) | have, limit: via /boot |
| POST · DELETE …/channels(/:channel_id) | router.ex:778-779 | `join_channel`/`part_channel` rest.rs:2029-2184 | have |
| POST …/channels/:channel_id/topic | router.ex:780 | — (WS `topic_set`, command.rs:117) | have, limit: via WS |
| DELETE …/invites/:channel_id | router.ex:788 | `invite_decline` rest.rs:2207 | have |
| GET …/directory · /directory/refresh · /featured | router.ex:790-794 | `directory`/`directory_refresh`/`featured` rest.rs:2042-2175 | have |
| GET …/messages · POST …/messages | router.ex:796-797 | `history` rest.rs:1258; `send_message`/`send_notice` rest.rs:1334-1363 | have, limit: no CTCP/statusmsg senders (§7) |
| GET …/messages/count | router.ex:804 | `message_count` rest.rs:1281 | have |
| POST …/read-cursor | router.ex:806 | `read_cursor` rest.rs:2817 | have |
| GET …/members | router.ex:808 | `members` rest.rs:1547 | have |
| GET · DELETE …/archive(/:target) | router.ex:810-811 | `archive`/`archive_purge` rest.rs:2251-2260 | have |
| POST …/nick | router.ex:813 | `nick_set` rest.rs:2732 | have |
| GET · POST · DELETE …/notify(/:nick) | router.ex:818-821 | `notify_list`/`notify_add`/`notify_remove`/`notify_clear` rest.rs:2219-2243 | have |
| GET · POST · DELETE …/ignores(/:mask) | router.ex:827-829 | `ignores`/`ignore_add`/`ignore_remove` rest.rs:2781-2806 | have |
| GET · PUT …/dcc-auto-accept | router.ex:841-842 | `dcc_auto_accept`/`dcc_auto_accept_set` rest.rs:1615-1628 | have |

Totals: **110 have, 16 have-limit, 19 missing, 3 dropped** — and, the other way, **zero stale
client code**: all 116 async `rest.rs` methods build paths grappa still serves at `a19c888`
(`peer_avatar` takes its route from the wire, `rest.rs:1482`).

## 2. The socket verbs — 33, plus the fallback

Every `do_handle_in/3` clause of `grappa_channel.ex`, against who sends it today. All 33 are
`have`; two carry a limit that matters (§6.1).

| verb | grappa (clause, payload) | tazzina sender | verdict |
|---|---|---|---|
| client_closing | 744; payload ignored | pagehide line, both shells (command.rs:227); CLI `closing` | have |
| visibility | 769 {visible}; 776 malformed → invalid_payload | visibilitychange line (command.rs:223); CLI | have |
| away | 798 set / 823 unset {action, network, reason} | `/away`, `/back` (command.rs:212) | have |
| op · deop · voice · devoice | 856 · 870 · 884 · 898 {network_id, channel, nicks} | slash + member menu (command.rs:86) | have |
| kick | 912 {…, nick, reason} | `/kick`, member menu (command.rs:92) | have |
| ban · unban | 929 · 943 {…, mask} | `/ban`, `/unban`, menus, banlist row removal (command.rs:98-103) | have |
| invite | 967 {…, channel, nick} | CLI only: `from_json` refuses it (command.rs:572-575) while slash.ts:138-149 and the window menu still offer it | have, limit: **webview dead end (§6.1)** |
| banlist | 999 {…, channel, mode?} | `/banlist`, bare `/ban` (command.rs:137) | have |
| resolve_userhost | 1025 {…, nick} → {user,host} \| not_cached | `userhost_ask` door both shells (userhost.rs:25) | have |
| whois · whowas | 1070/1086 · 1107 | `/whois`, `/whowas`, member menu (command.rs:130-133) | have |
| lusers · info · version | 1129 · 1151 · 1164 | `/lusers`, `/info`, `/version` (command.rs:163-185) | have |
| motd · admin | 1184 · 1209 {network_id, target?} | `/motd`, `/admin` (command.rs:190-198) | have |
| links | 1233 {network_id, mask?} | `/links` (command.rs:206) | have |
| recover | 1257 {network_id} | `/recover` (command.rs:233) | have |
| who · names | 1278 · 1306 | `/who`, `/names` + dialogs (command.rs:152-158) | have |
| umode · mode | 1320 · 1336 | `/umode`, `/mode` + dialogs (command.rs:109-172) | have |
| topic_set · topic_clear | 1367 · 1378 | `/topic` (command.rs:117) | have |
| oper | 1409 {…, name, password} | settings ▸ Operatore, CLI; composer `/oper` answered locally on purpose (slash.ts:345) | have |
| raw | 1429 {network_id, line} | CLI only; `from_json` refuses it (command.rs:572-575) | have, limit: CLI only |
| open_query_window · close_query_window | 1452 · 1478 | `/query`, `/msg`, `/close`, window menu (command.rs:146-176) | have |
| watchlist | 1536 list / 1543 add / 1550 del | HighlightList + `watchlist_push` door (watchlist.rs:20) | have |
| *(catch-all)* | 1563 → unknown_event | mirrored: unknown spellings get `ERROR_TOKENS` sentences (command.rs:748) | have |

## 3. The push events — 68 kinds, one per row

grappa emits exactly 68 client `event` kinds (verified against both `wire.ex` sources and
`CLIENT_PROTOCOL.md` §9). tazzina folds 65; the 3 missing are the pairing family. One
architecture note: the Rust core classifies only 36 kinds (`event.rs::HANDLED`) — the
other 29 travel as `Other` and are interpreted by `live.ts`, which is where the event
vocabulary actually lives.

| kind | grappa (wire.ex) | tazzina fold | verdict |
|---|---|---|---|
| archive_changed · archive_purged | scrollback/wire.ex:257, 282 | live.ts:639 | have |
| auto_away_debounce_changed · auto_away_reason_changed · away_nick_suffix_changed | user_settings/wire.ex:41, 101, 124 | live.ts:770-773 | have |
| away_confirmed | session/wire.ex:669 | live.ts:970 | have |
| banlist_bundle | session/wire.ex:960 | live.ts:783 | have |
| bundle_hash | cic/wire.ex:57 | live.ts:817 | have |
| channel_created · channel_modes_changed | session/wire.ex:353, 346 | live.ts:1095, 1068 | have |
| channels_changed · network_attached · network_detached | session/wire.ex:1125; networks/wire.ex:347, 325 | live.ts:631 | have |
| connection_progress · connection_state_changed | session/wire.ex:1064; networks/wire.ex:389 | live.ts:620, 591 | have |
| dcc_offer · dcc_offer_resolved | session/wire.ex:527, 542 | live.ts:685 | have |
| directory_complete · directory_failed · directory_progress | session/wire.ex:1028, 1042, 1015 | live.ts:835-837 | have |
| e2e_incoming · e2e_incoming_lost | session/wire.ex:630, 643 | live.ts:1002 | have |
| e2e_message | session/wire.ex:574 | live.ts:995 (the engine opens it; the thread is drawn) | have |
| e2e_pairing_closed · _message · _offered | e2e_pairing/wire.ex:74, 54, 66 | — | **missing** |
| e2e_request · e2e_request_gone | e2e_requests/wire.ex:73, 78 | live.ts:860 | have |
| e2e_send_dropped | session/wire.ex:616 | live.ts:1013 | have |
| invite_ack | session/wire.ex:869 | live.ts:848 | have |
| isupport_changed | session/wire.ex:184 | live.ts:662 | have |
| joined · join_failed · kicked · window_pending · window_invited · window_invite_declined | session/wire.ex:484, 651, 660, 491, 498, 513 | live.ts:1372-1376, 1337 | have |
| keep_nick_changed | networks/wire.ex:360 | live.ts:654 | have |
| links_bundle · lusers_bundle | session/wire.ex:1000, 885 | live.ts:1113, 758 | have |
| members_seeded · names_reply | session/wire.ex:360, 375 | live.ts:1396, 730 | have |
| mentions_bundle | session/wire.ex:1878 | live.ts:910 | have |
| message | scrollback/wire.ex:192 | live.ts:390 (row kinds 480-552) | have |
| no_such_nick | session/wire.ex:851 | live.ts:828 | have |
| notify_list · presence_changed · presence_error · presence_snapshot | notify/wire.ex:64; session/wire.ex:277, 293, 307 | live.ts:679, 807 | have |
| own_nick_changed | session/wire.ex:159 | live.ts:693 | have |
| peer_away | session/wire.ex:835 | live.ts:878 | have |
| query_windows_list | query_windows/wire.ex:73 | live.ts:1248 | have |
| quit_part_reason_changed | user_settings/wire.ex:74 | live.ts:772 | have |
| read_cursor_set | read_cursor/wire.ex:49 | live.ts:1411 | have |
| recover_progress · recover_result | session/wire.ex:1095, 1112 | live.ts:1042 | have |
| server_reply | session/wire.ex:452 | live.ts:1169 | have |
| server_settings_changed | server_settings/wire.ex:107 | live.ts:825 | have |
| session_identity_changed | session/wire.ex:244 | live.ts:797 | have |
| supported_umodes_changed · umode_changed | session/wire.ex:263, 214 | live.ts:1205 | have |
| topic_changed | session/wire.ex:328 | live.ts:1421 | have |
| web_session_severed | rate_limit/wire.ex:26 | live.ts:588 | have |
| who_reply · whois_avatar_ready · whois_bundle · whowas_bundle | session/wire.ex:407, 1996, 734, 916 | live.ts:745, 711, 704, 723 | have |
| window_counts | window_counts/wire.ex:28 | live.ts:1402 | have |

## 4. Wire shapes

`crates/tazzina-core/src/wire.rs` takes its field names and enums from grappa's generated
`cicchetto/src/lib/wireTypes.ts` (310 declarations). This audit verified the **route and
event** surfaces against grappa's source, but did **not** diff `wire.rs`'s structs against
those 310 declarations field by field — that check is named here so the next audit runs it:
`git show a19c888:cicchetto/src/lib/wireTypes.ts` against `wire.rs`, one struct at a time.

## 5. The family

- **cicchetto** — the reference client: an irssi-shaped installable PWA (SolidJS + TS +
  Vite, phoenix.js), pure REST + Phoenix Channels, never parses IRC (its `README.md:14`).
  Its surface is enormous and largely admin-shaped: 168 REST call sites over 125 unique
  paths, 32 WS push verbs, 100 handled wire event kinds (61 user-topic, 11 channel-topic,
  28 admin), 73 numbered UI features. PARITY §5 compares the client-facing half feature by
  feature; the three things a desktop most easily forgets are the PWA self-replacement
  layer (`bundleRefreshNotice.ts`, `staleResume.ts`), the OS **share target**
  (`shareTarget.ts` — inbound OS integration), and **visibility as a wire concern**
  (`socket.ts:974,998` — push suppression and auto-away follow real visibility).
- **shottino** — the terminal client: standalone ncurses/C11 for Linux+FreeBSD over the
  same JSON API, deliberately rule-breaking (inline images, voice/STT, an LLM bot, WHIP
  calls) and able to run as an `--ircd` bridge for irssi/weechat (`frontends/shottino/README.md:3-43`).
- **bicchierino** — external, referenced as an IRCv3 bridge consumer (`docs/design_notes/2026-10.md:734`); not in this tree.
- **Resentin** — external, referenced as a third-party push client (`lib/grappa/push.ex:186`); not in this tree.
- **Cordiale** — **a network name, not a client** (`docs/design_notes/2026-10.md:4653`:
  «Lucy on Azzurra (and Sythos on Cordiale)»). tazzina's README used to call it a desktop
  client; that was a mistake, corrected in the commit that added this file.

## 6. What PARITY.md no longer says true

Each row was verified in the code before it earned its place here.

1. **The invites row says the composer sends `/invite`; it cannot.** PARITY.md:94 and :110
   claim `/invite` works «from both shells», while PARITY's own note at :147-149 says
   `from_json` refuses it. The truth: `command.rs:572-575` has no `invite` arm, so the
   webview's `/invite` — offered by `slash.ts:138-149` **and by the window menu's
   «Invita qualcuno…»** — is answered «verb non valido» (`lib.rs:1863`, `serve/main.rs:2278`).
   Only the CLI sends it (`command.rs:122`). A menu that offers a verb both shells refuse
   is a bug, not a perimeter.
2. **The e2e row says the fold and the consent table are missing; they are built.**
   PARITY.md:91 lists «the live socket path (events → engine fold)» and «the consent
   requests» as gaps. `live.ts:995` folds `e2e_message` into the engine, `live.ts:860`
   folds the request frames, `rest.rs:1928-2007` carries the five request calls, and the
   UI draws decrypted lines in encrypted-marked windows (`App.tsx:858` sets `e2e: true`).
   PARITY's own §2 and §5c say the same — the §1 row simply predates the work.
3. **`server_event` is listed as a push event; grappa emits no such event kind.** The 68
   verified kinds do not include it: the server's own text rides `message` rows with inner
   kind `server_event` (`scrollback/wire.ex:192`; `wire.rs:210`). PARITY.md:196's row
   describes the row kind, not an event.
4. **The core classifier holds a phantom kind.** `event.rs:123` lists `nick_change` among
   the handled events; grappa never emits a `nick_change` event — it is a `message` row
   kind (`wire.rs:206`, applied at `live.ts:519`), and the own-nick event is
   `own_nick_changed`. A permissive classifier makes it harmless; the entry matches
   nothing the server sends as an event.
5. **The CTCP refusal is stale: the door is open now.** PARITY.md:290 says «measured,
   refused … until grappa accepts the field there is nothing to send». At `a19c888`
   grappa accepts it: `messages_controller.ex:355-373` routes a POST carrying
   `ctcp_target` through `Session.send_ctcp` — the URL `channel_id` is the source window
   the echo renders in, `ctcp_target` the wire recipient, and the verb rides the body.
   tazzina's `rest.rs` has no CTCP sender, so the feature went from impossible to
   unimplemented without anyone noticing. (`statusmsg_target`, the same controller's third
   variant, `messages_controller.ex:23-24`, is unimplemented here too.)
6. **The desktop `server_pass` write is broken at the IPC seam.** `lib.rs:618` declares
   `server_pass` as a bare `#[tauri::command]` (no `rename_all = "snake_case"`), so Tauri
   binds the JS key `serverPass` — while `api.ts:1085` sends `server_pass`. The
   `Option<String>` arrives `None` and **every attempt to store the password silently
   becomes the read**. The browser shell is unaffected (its door parses the body). The
   guard test meant to catch this (`lib.rs:2304-2319`) asserts 29 commands while the file
   has 62, names two bare ones, and never runs (the shell is excluded from the root
   workspace) — it fails both its own assertions today.

   **Fixed in `f73a214`, the same day.** Both commands now carry
   `rename_all = "snake_case"`, the guard counts 62 — the number `generate_handler!`
   registers — and `cargo test` in `src-tauri` runs it and passes. `networks` was the
   quieter half: its arguments are single words, so only `server_pass` lost data, and it
   lost it in the one direction that says nothing (a write read as the read).

## 7. What remains — the gaps, consolidated

- **Pairing (the L gap):** 6 relay routes (router.ex:378-383) with no caller. The three
  event kinds (`e2e_pairing_*`) **are** folded — `state.rs:846` carries them, down to the
  `closed`/`expired`/`replaced` reason kept as the server spelled it — so what is missing
  is the sending half alone. Everything around them — the engine, the sessions, the trust
  rules, the consent table — is built.
- **The e2e key/inbox machinery has one door, not eleven:** `e2e` (`lib.rs:1064`,
  registered in the handler list) multiplexes twelve kinds — `devices`, `register`,
  `remove`, `list`, `list_put`, `inbox`, `ack`, `send`, `drop`, `read`, `merge`, `replace`
  — beside `e2e_requests` and `e2e_engine`. The `rest.rs` methods are still the ones at
  `rest.rs:1719-1911`; what changed since this audit is only that a webview reaches them.
- **CTCP queries and statusmsg:** `POST …/messages` accepts three target variants
  (`notice_target` — have; `ctcp_target`, `statusmsg_target` — missing senders,
  `messages_controller.ex:15-24`); cicchetto's nick menu ships the CTCP family.
- **Missing by choice, kept visible rather than hidden:** passkey management (8 routes,
  needs a WebAuthn registration ceremony), `DELETE /me` (self-service wipe),
  `DELETE /session/networks/:slug` (park is this shell's answer), the `command-counts`
  read (the write is there), `GET /themes/:id` and `/themes/unpublished` (lists suffice).
- **One bug left, and it is not a gap:** the invite dead end (§6.1) still stands at
  `f73a214` — `command.rs::from_json` has 24 arms and none of them is `invite`, so the
  window menu's «Invita qualcuno…» and a typed `/invite` are both answered «verbo non
  valido» while grappa does serve the verb (`grappa_channel.ex:964`, payload
  `{network_id, channel, nick}` — exactly the one `Command::Invite` builds at
  `command.rs:379`). One arm, one commit. The `server_pass` half of this bullet is fixed
  (§6.6).

## 8. Method

Sources at fixed revisions: grappa `vjt/grappa-irc` @ `a19c888` (clone and read `router.ex`,
`grappa_channel.ex`, the `wire.ex` family, `messages_controller.ex`), tazzina @ `099da95`
(`git show` for every file, because the tree was live). Every row above cites `file:line` in
one of those two trees, so each claim is re-checkable at those hashes with no tooling
beyond git and grep. The three working inventories behind the cross (server surface, client
surface, sibling surfaces) were produced by subagents with the same read-only rules; their
summaries are folded into the sections above and the /tmp working copies are transient.
Route lines were verified one-to-one against `router.ex`; event kinds against both the
emitting `wire.ex` module and `CLIENT_PROTOCOL.md` §9. Live behaviour remains the province
of `docs/STATE.md` §9's harness: this audit reads source, not sockets.
