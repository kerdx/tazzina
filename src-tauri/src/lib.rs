//! The Tauri shell.
//!
//! Three commands and no state machine: the wire lives in `tazzina-core`, and
//! the webview only ever sees finished JSON. grappa sends no CORS headers, so
//! the network must not happen in the webview — this is the whole reason the
//! app is not a web page in a frame.

use std::net::ToSocketAddrs;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::Serialize;
use serde_json::{json, Value};
use tauri::ipc::Channel;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::Manager;
use tauri::State;
// The plugin's builder is the path on the platforms where the daemon takes
// the name and icon from the app itself; Linux sets both explicitly.
#[cfg(not(all(unix, not(target_os = "macos"))))]
use tauri_plugin_notification::NotificationExt;
use tazzina_core::rest::Rest;
use tazzina_core::{command, event, phoenix::Frame, userhost, watchlist, ws};
// The doors themselves — everything between the arguments and the answer — are
// written once in `tazzina-doors`, because the dev shell answers the same ones
// over HTTP and the two copies drifted while they were apart. IPC has no
// statuses, so the refusal's sentence is the whole of it here.
fn client(server: &str) -> Result<Rest, String> {
    tazzina_doors::client(server).map_err(|refusal| refusal.message)
}
use tokio::sync::mpsc;
use url::Url;

#[derive(Serialize)]
pub struct Probe {
    server: String,
    version: String,
    protocol: u32,
    floor: u32,
    push: Option<String>,
}

#[derive(Serialize)]
pub struct LoginReply {
    token: String,
    subject: Value,
}

/// Every command carries `rename_all = "snake_case"` on purpose.
///
/// Tauri's default is camelCase, while the dev shell (`crates/tazzina-serve`)
/// and every wire struct use snake_case: without the attribute `read_cursor`
/// wanted `messageId` and the webview sent `message_id`, so the desktop cursor
/// never moved and nothing said so. One rule, one shape for both transports.
///
/// Build the identity, protocol floor and push capability — the first call of
/// any client, and the one that tells the user they typed the right address.
#[tauri::command(rename_all = "snake_case")]
async fn probe(server: String) -> Result<Value, String> {
    tazzina_doors::probe(&server)
        .await
        .map_err(|refusal| refusal.message)
}

/// A per-client token (sent as the password, per the contract) or nick and
/// password, where a blank password is a guest. The door — every step of it,
/// including the two 202 shapes — is `tazzina_doors::login`; what is left here
/// is the IPC argument list, which is the only part this transport owns.
#[tauri::command(rename_all = "snake_case")]
async fn login(
    server: String,
    identifier: String,
    password: String,
    incognito: Option<bool>,
) -> Result<Value, String> {
    tazzina_doors::login(&server, &identifier, &password, incognito.unwrap_or(false))
        .await
        .map_err(|refusal| refusal.message)
}

/// `POST /auth/passkeys/options` — the WebAuthn options for a passwordless
/// account. Passed through untouched: they are the browser's
/// `PublicKeyCredentialRequestOptions`, base64url and all.
#[tauri::command(rename_all = "snake_case")]
async fn passkey_options(server: String, identifier: String) -> Result<Value, String> {
    tazzina_doors::passkey_options(&server, &identifier)
        .await
        .map_err(|refusal| refusal.message)
}

/// `POST /auth/passkeys/verify` — passwordless login. The assertion is carried
/// as the browser produced it; this side does not look inside it.
#[tauri::command(rename_all = "snake_case")]
async fn passkey_verify(server: String, assertion: Value) -> Result<Value, String> {
    tazzina_doors::passkey_verify(&server, assertion)
        .await
        .map_err(|refusal| refusal.message)
}

/// `POST /auth/passkeys/second-factor` — the passkey half of a two-step login.
#[tauri::command(rename_all = "snake_case")]
async fn passkey_second_factor(server: String, assertion: Value) -> Result<Value, String> {
    tazzina_doors::passkey_second_factor(&server, assertion)
        .await
        .map_err(|refusal| refusal.message)
}

/// `POST /auth/passkeys/recover` — a lost authenticator, replaced by a recovery
/// code. The code is spent by use.
#[tauri::command(rename_all = "snake_case")]
async fn passkey_recover(
    server: String,
    identifier: String,
    recovery_code: String,
) -> Result<Value, String> {
    tazzina_doors::passkey_recover(&server, &identifier, &recovery_code)
        .await
        .map_err(|refusal| refusal.message)
}

/// `POST /auth/totp/verify` — the second factor against a challenge from
/// `login`. A wrong code is a 401 and burns the challenge; the door starts a
/// fresh login for a new one.
#[tauri::command(rename_all = "snake_case")]
async fn totp_verify(
    server: String,
    challenge_token: String,
    code: String,
) -> Result<Value, String> {
    tazzina_doors::totp_verify(&server, &challenge_token, &code)
        .await
        .map_err(|refusal| refusal.message)
}

/// `POST /auth/share/consume` — a share link redeemed for a session.
///
/// The answer is the **login** envelope, so it is shaped by the same
/// `login_json` as the other two entrances: no second factor is asked, because
/// the link was minted by a session that had already cleared one. The token
/// arrives already extracted from the URL's fragment (`share.ts::tokenOfLink`):
/// the fragment is the one part of a URL a browser never sends.
#[tauri::command(rename_all = "snake_case")]
async fn share_consume(server: String, token: String) -> Result<Value, String> {
    tazzina_doors::share_consume(&server, &token)
        .await
        .map_err(|refusal| refusal.message)
}

/// `POST /session/networks` — attach an additional network to this subject.
///
/// The server answers **204 with no body**; the ack here says the request was
/// accepted and nothing more. What makes it real is the next `/boot`, which is
/// what the app re-reads when this succeeds. The slug must be on the operator's
/// self-serve allowlist: `403 network_not_visitor_enabled` and `409
/// already_attached` are ordinary answers, and they travel with the server's own
/// words.
#[tauri::command(rename_all = "snake_case")]
async fn session_attach(server: String, token: String, network: String) -> Result<Value, String> {
    tazzina_doors::session_attach(&server, &token, &network)
        .await
        .map_err(|refusal| refusal.message)
}

/// Networks, channels and the newest page of each, in one request — the cold
/// boot that must not fan out per channel.
#[tauri::command(rename_all = "snake_case")]
async fn boot(server: String, token: String) -> Result<Value, String> {
    tazzina_doors::boot(&server, &token)
        .await
        .map_err(|refusal| refusal.message)
}

/// `POST …/messages`. The echo comes back here *and* on the channel topic; the
/// socket is the authority on what the channel shows.
#[tauri::command(rename_all = "snake_case")]
async fn send(
    server: String,
    token: String,
    network: String,
    channel: String,
    body: String,
    nick: Option<String>,
) -> Result<Value, String> {
    tazzina_doors::send(&server, &token, &network, &channel, &body, nick.as_deref())
        .await
        .map_err(|refusal| refusal.message)
}

/// `POST …/messages` with `notice_target`: a NOTICE, drawn like any other row.
#[tauri::command(rename_all = "snake_case")]
async fn notice(
    server: String,
    token: String,
    network: String,
    channel: String,
    target: String,
    body: String,
    nick: Option<String>,
) -> Result<Value, String> {
    tazzina_doors::notice(&server, &token, &network, &channel, &target, &body, nick.as_deref())
        .await
        .map_err(|refusal| refusal.message)
}

/// `GET …/members`: `{members: [{nick, modes: ["@"]}]}`, seeded into the list the
/// socket then keeps honest.
#[tauri::command(rename_all = "snake_case")]
async fn members(
    server: String,
    token: String,
    network: String,
    channel: String,
) -> Result<Value, String> {
    tazzina_doors::members(&server, &token, &network, &channel)
        .await
        .map_err(|refusal| refusal.message)
}

/// `GET …/directory?limit=&cursor=` — the cached LIST scan of one network.
#[tauri::command(rename_all = "snake_case")]
async fn directory(
    server: String,
    token: String,
    network: String,
    limit: Option<u32>,
    cursor: Option<String>,
) -> Result<Value, String> {
    tazzina_doors::directory(&server, &token, &network, limit, cursor.as_deref())
        .await
        .map_err(|refusal| refusal.message)
}

/// `GET /api/server-settings` — the operator's block, read-only: the auto-away
/// default, the upload caps, the host aliases.
#[tauri::command(rename_all = "snake_case")]
async fn server_settings(server: String, token: String) -> Result<Value, String> {
    tazzina_doors::server_settings(&server, &token)
        .await
        .map_err(|refusal| refusal.message)
}

/// `POST …/directory/refresh` — ask for a fresh LIST scan. `202` means asked:
/// the scan is a background job and the `directory_*` pushes are its report.
#[tauri::command(rename_all = "snake_case")]
async fn directory_refresh(server: String, token: String, network: String) -> Result<Value, String> {
    tazzina_doors::directory_refresh(&server, &token, &network)
        .await
        .map_err(|refusal| refusal.message)
}

/// `GET …/featured` — the channels the server recommends on one network.
#[tauri::command(rename_all = "snake_case")]
async fn featured(server: String, token: String, network: String) -> Result<Value, String> {
    tazzina_doors::featured(&server, &token, &network)
        .await
        .map_err(|refusal| refusal.message)
}

/// `POST /networks/:slug/channels` — the join door. `202` means "asked", not
/// "in": the window appears on the user topic.
#[tauri::command(rename_all = "snake_case")]
async fn join(
    server: String,
    token: String,
    network: String,
    channel: String,
    key: Option<String>,
) -> Result<Value, String> {
    tazzina_doors::join(&server, &token, &network, &channel, key.as_deref())
        .await
        .map_err(|refusal| refusal.message)
}

/// Out of a channel and back in: the PART has to answer before the JOIN is
/// asked, or the JOIN races the ircd and does nothing.
#[tauri::command(rename_all = "snake_case")]
async fn rejoin(
    server: String,
    token: String,
    network: String,
    channel: String,
    key: Option<String>,
) -> Result<Value, String> {
    tazzina_doors::rejoin(&server, &token, &network, &channel, key.as_deref())
        .await
        .map_err(|refusal| refusal.message)
}

/// `DELETE /networks/:slug/channels/:id` — the PART, and off the autojoin list.
#[tauri::command(rename_all = "snake_case")]
async fn part(
    server: String,
    token: String,
    network: String,
    channel: String,
    reason: Option<String>,
) -> Result<Value, String> {
    tazzina_doors::part(&server, &token, &network, &channel, reason.as_deref())
        .await
        .map_err(|refusal| refusal.message)
}

/// `DELETE …/invites/:channel` — refusing an invitation.
#[tauri::command(rename_all = "snake_case")]
async fn invite_decline(
    server: String,
    token: String,
    network: String,
    channel: String,
) -> Result<Value, String> {
    tazzina_doors::invite_decline(&server, &token, &network, &channel)
        .await
        .map_err(|refusal| refusal.message)
}

/// `POST /api/uploads` — the file travels as base64 in JSON so the webview and
/// the dev shell send one shape. 201 `{url, slug, expires_at}`; a 413/415 is
/// an Err the door can print.
#[tauri::command(rename_all = "snake_case")]
async fn upload(
    server: String,
    token: String,
    filename: String,
    mime: Option<String>,
    data_b64: String,
    expire: Option<u64>,
) -> Result<Value, String> {
    tazzina_doors::upload(&server, &token, &filename, mime.as_deref(), &data_b64, expire)
        .await
        .map_err(|refusal| refusal.message)
}

/// `POST /api/uploads/encrypted` — the same base64 shape as `upload`, for
/// ciphertext the server never decrypts: no MIME is sent (the stored type is the
/// marker), and the answer's `url` carries no extension.
#[tauri::command(rename_all = "snake_case")]
async fn upload_encrypted(
    server: String,
    token: String,
    filename: String,
    data_b64: String,
    expire: Option<u64>,
) -> Result<Value, String> {
    tazzina_doors::upload_encrypted(&server, &token, &filename, &data_b64, expire)
        .await
        .map_err(|refusal| refusal.message)
}

/// `GET …/archive` — what a network keeps and no longer shows.
#[tauri::command(rename_all = "snake_case")]
async fn archive(server: String, token: String, network: String) -> Result<Value, String> {
    tazzina_doors::archive(&server, &token, &network)
        .await
        .map_err(|refusal| refusal.message)
}

/// `DELETE …/archive/:target` — purge one target's scrollback (204, no body).
#[tauri::command(rename_all = "snake_case")]
async fn archive_purge(
    server: String,
    token: String,
    network: String,
    target: String,
) -> Result<Value, String> {
    tazzina_doors::archive_purge(&server, &token, &network, &target)
        .await
        .map_err(|refusal| refusal.message)
}

/// `GET /networks/:slug/ignores` — the mask rules of one network.
#[tauri::command(rename_all = "snake_case")]
async fn ignores(server: String, token: String, network: String) -> Result<Value, String> {
    tazzina_doors::ignores(&server, &token, &network)
        .await
        .map_err(|refusal| refusal.message)
}

/// `POST /networks/:slug/ignores {mask, text_pattern}` and the `DELETE` beside
/// it: one command for the pair, because the pair is the entry.
#[tauri::command(rename_all = "snake_case")]
async fn ignore_set(
    server: String,
    token: String,
    network: String,
    mask: String,
    text_pattern: Option<String>,
    watching: bool,
) -> Result<Value, String> {
    tazzina_doors::ignore_set(&server, &token, &network, &mask, text_pattern.as_deref(), watching)
        .await
        .map_err(|refusal| refusal.message)
}

/// `PUT /networks/:slug/avatar` (multipart `file`) and the `DELETE` beside it —
/// the credential's own avatar, answered as the stored credential. Bytes travel
/// base64 so the two shells share one shape; `mime` is required on a PUT because
/// grappa accepts only an image there.
#[tauri::command(rename_all = "snake_case")]
async fn avatar(
    server: String,
    token: String,
    network: String,
    data: Option<String>,
    mime: Option<String>,
    filename: Option<String>,
) -> Result<Value, String> {
    tazzina_doors::avatar(&server, &token, &network, data.as_deref(), mime.as_deref(), filename.as_deref())
        .await
        .map_err(|refusal| refusal.message)
}

/// `GET /networks` — the rows the settings screen opens on: identity, profile,
/// keepnick and connection state of every network this subject holds.
#[tauri::command(rename_all = "snake_case")]
async fn networks(server: String, token: String) -> Result<Value, String> {
    tazzina_doors::networks(&server, &token)
        .await
        .map_err(|refusal| refusal.message)
}

/// One door for the network's settings writes — park/connect, identity, profile,
/// keepnick — because they are one family and every answer is the credential the
/// server saved. `kind` says which body is meant.
#[tauri::command(rename_all = "snake_case")]
#[allow(clippy::too_many_arguments)]
async fn network(
    server: String,
    token: String,
    network: String,
    kind: String,
    connection_state: Option<String>,
    reason: Option<String>,
    nick: Option<String>,
    ident: Option<String>,
    realname: Option<String>,
    age: Option<String>,
    gender: Option<String>,
    location: Option<String>,
    languages: Option<String>,
    custom: Option<String>,
    keep_nick: Option<bool>,
    password: Option<String>,
) -> Result<Value, String> {
    tazzina_doors::network(&server, &token, &network, &kind, connection_state.as_deref(), reason.as_deref(), nick.as_deref(), ident.as_deref(), realname.as_deref(), age.as_deref(), gender.as_deref(), location.as_deref(), languages.as_deref(), custom.as_deref(), keep_nick, password.as_deref())
        .await
        .map_err(|refusal| refusal.message)
}

/// `POST /networks/:slug/nick` — rename the **session**, not the credential.
///
/// The answer is `{ok: true}` and not a credential, so this is not on the
/// `network` door: the ircd decides, and the confirmation arrives later as the
/// `nick_change` event. `PATCH …/identity` is the other nick write — it stores a
/// nick and reconnects; this one changes the nick in use and reconnects nothing.
#[tauri::command(rename_all = "snake_case")]
async fn nick(
    server: String,
    token: String,
    network: String,
    nick: String,
) -> Result<Value, String> {
    tazzina_doors::nick(&server, &token, &network, &nick)
        .await
        .map_err(|refusal| refusal.message)
}

/// `GET /networks/:slug/server_pass` and the `PUT` beside it: the registration
/// secret, as the wire reports it — **set-ness only**, never the value.
///
/// Absent `server_pass` is the read; `""` clears it; a value sets it. It is not
/// on the `network` door because that door answers a credential and this one
/// answers a boolean.
#[tauri::command(rename_all = "snake_case")]
async fn server_pass(
    server: String,
    token: String,
    network: String,
    server_pass: Option<String>,
) -> Result<Value, String> {
    let rest = client(&server)?.with_token(token);
    let reply = match server_pass {
        Some(secret) => rest.server_pass_set(&network, &secret).await,
        None => rest.server_pass(&network).await,
    }
    .map_err(|error| error.detail())?;
    serde_json::to_value(reply).map_err(|error| error.to_string())
}

/// `GET /me/settings/aliases`, and the `PUT` beside it when `aliases` is set:
/// the identity's command aliases. `Some({})` is «cancellali tutti» — the body is
/// wrapped under an `aliases` key precisely so an empty map is a request.
#[tauri::command(rename_all = "snake_case")]
async fn aliases(
    server: String,
    token: String,
    aliases: Option<std::collections::BTreeMap<String, String>>,
) -> Result<Value, String> {
    tazzina_doors::aliases(&server, &token, aliases)
        .await
        .map_err(|refusal| refusal.message)
}

/// The per-identity switches of `/me/settings/*` a client can act on: the upload
/// TTL, the pre-upload confirm, the peer-profile opt-in, and the display map.
///
/// One command with a `kind`, like the network's own writes. The read/write split
/// follows the body: for the two booleans an absent key **reads** and a present
/// one writes; for the TTL an absent key reads, `null` clears back to the host's
/// default and a number pins it — so that field is a raw `Value` here and not an
/// `Option<u32>`, because «absent» and «null» are different requests.
#[allow(clippy::too_many_arguments)]
#[tauri::command(rename_all = "snake_case")]
async fn prefs(
    server: String,
    token: String,
    kind: String,
    upload_ttl_seconds: Option<Value>,
    // Whether the caller named the field at all: absent reads, `null` clears, and this
    // boundary cannot tell them apart in one `Option` (Tauri reads command arguments as
    // plain serde types, so a `null` arrives as the same `None` a missing key does).
    ttl_set: Option<bool>,
    show_peer_profiles: Option<bool>,
    upload_confirm_enabled: Option<bool>,
    display_prefs: Option<tazzina_core::rest::DisplayPrefs>,
    setting: Option<String>,
    value: Option<Value>,
    verb: Option<String>,
) -> Result<Value, String> {
    let upload_ttl_seconds = match ttl_set.unwrap_or(false) {
        true => Some(upload_ttl_seconds),
        false => None,
    };
    tazzina_doors::prefs(&server, &token, &kind, upload_ttl_seconds, show_peer_profiles, upload_confirm_enabled, display_prefs, setting.as_deref(), value, verb.as_deref())
        .await
        .map_err(|refusal| refusal.message)
}

/// The consent table of an encrypted chat (`CLIENT_PROTOCOL.md` §4i): the table,
/// the asking, and the three ways to answer or drop one.
///
/// One command with a `kind`. A refuse and a dismissal may go bodiless, and that is
/// a real choice rather than a shortcut: grappa then answers from `*` for the user,
/// which is the only answer an account with no device can give.
#[allow(clippy::too_many_arguments)]
#[tauri::command(rename_all = "snake_case")]
async fn e2e_requests(
    server: String,
    token: String,
    network: String,
    kind: String,
    id: Option<i64>,
    target: Option<String>,
    from: Option<String>,
    payload: Option<String>,
) -> Result<Value, String> {
    tazzina_doors::e2e_requests(&server, &token, &network, &kind, id, target.as_deref(), from.as_deref(), payload.as_deref())
        .await
        .map_err(|refusal| refusal.message)
}

/// `GET /themes`, `GET /me/theme`, `PUT /me/theme` — the gallery and the pick —
/// plus the author's half (`create`/`update`) and the two background doors, which
/// is why the argument list is long: they are one family behind one `kind`.
#[allow(clippy::too_many_arguments)]
#[tauri::command(rename_all = "snake_case")]
async fn theme(
    server: String,
    token: String,
    kind: String,
    light: Option<i64>,
    dark: Option<i64>,
    id: Option<i64>,
    // The author's half: a whole payload and a name for `create`/`update`, a URL
    // or base64 bytes for the two background doors. Every other kind ignores them,
    // so the door stays one command with a `kind` rather than five that differ in
    // one argument each.
    name: Option<String>,
    payload: Option<Value>,
    url: Option<String>,
    filename: Option<String>,
    mime: Option<String>,
    data_b64: Option<String>,
) -> Result<Value, String> {
    tazzina_doors::theme(&server, &token, &kind, light, dark, id, name.as_deref(), payload, url.as_deref(), filename.as_deref(), mime.as_deref(), data_b64.as_deref())
        .await
        .map_err(|refusal| refusal.message)
}

/// `GET /me/settings/vhost`, and the `PUT` beside it when `selection` is set:
/// what this identity may bind, and what it chose. Not per network — a vhost is
/// a property of the subject, and `Some([])` is «nessuno», a real choice.
#[tauri::command(rename_all = "snake_case")]
async fn vhost(
    server: String,
    token: String,
    selection: Option<Vec<String>>,
) -> Result<Value, String> {
    tazzina_doors::vhost(&server, &token, selection)
        .await
        .map_err(|refusal| refusal.message)
}

/// `GET /networks/:slug/perform`, and the `PUT` beside it when `save` is set:
/// the lines grappa runs server-side at 001, plus whether an oper password is
/// stored. `oper_pass` is leave-blank-to-keep, so `None` is «non toccarlo» and
/// `Some("")` is «cancellalo» — the two must not collapse into one.
#[tauri::command(rename_all = "snake_case")]
async fn perform(
    server: String,
    token: String,
    network: String,
    perform_list: Option<String>,
    oper_pass: Option<String>,
    save: Option<bool>,
) -> Result<Value, String> {
    tazzina_doors::perform(&server, &token, &network, perform_list.as_deref(), oper_pass.as_deref(), save)
        .await
        .map_err(|refusal| refusal.message)
}

/// `GET /networks/:slug/notify` — the watch list and the presence the server
/// already knows; live updates ride the user topic.
#[tauri::command(rename_all = "snake_case")]
async fn notify_list(server: String, token: String, network: String) -> Result<Value, String> {
    tazzina_doors::notify_list(&server, &token, &network)
        .await
        .map_err(|refusal| refusal.message)
}

/// `POST /networks/:slug/notify {"nicks": […]}`.
#[tauri::command(rename_all = "snake_case")]
async fn notify_add(
    server: String,
    token: String,
    network: String,
    nicks: Vec<String>,
) -> Result<Value, String> {
    tazzina_doors::notify_add(&server, &token, &network, nicks)
        .await
        .map_err(|refusal| refusal.message)
}

/// `GET …/dcc_offers`, and the two answers beside it: accept (`202`, admitted and
/// started, never arrived) and refuse (`200`, and nothing is sent to the peer).
///
/// One command with a `kind`, because the three are one subject — an offer the
/// session is holding. The list is the **cold path** and not optional: an offer is
/// announced once, PubSub does not replay, so a client that was reloading loses
/// the banner while the hold keeps running.
#[tauri::command(rename_all = "snake_case")]
async fn dcc(
    server: String,
    token: String,
    network: String,
    kind: String,
    offer_id: Option<String>,
) -> Result<Value, String> {
    tazzina_doors::dcc(&server, &token, &network, &kind, offer_id.as_deref())
        .await
        .map_err(|refusal| refusal.message)
}

/// The E2E identity surface (`docs/E2E_PROTOCOL.md` §3): the devices grappa holds
/// for this account on one network, their registration, the signed list, the inbox
/// and the drop.
///
/// One command with a `kind`, because the seven are one subject — one identity per
/// network. Nothing here seals or opens a message: the Olm half is vodozemac and
/// belongs to the client's own engine, not to a REST door.
#[tauri::command(rename_all = "snake_case")]
#[allow(clippy::too_many_arguments)]
async fn e2e(
    server: String,
    token: String,
    network: String,
    kind: String,
    did: Option<String>,
    block: Option<Value>,
    list: Option<Value>,
    message: Option<Value>,
    ids: Option<Vec<i64>>,
    after: Option<i64>,
) -> Result<Value, String> {
    tazzina_doors::e2e(&server, &token, &network, &kind, did.as_deref(), block, list, message, ids, after)
        .await
        .map_err(|refusal| refusal.message)
}



/// The installation's preferences, on the disk instead of in `localStorage`.
///
/// `read` answers the whole document; `merge` applies a patch (`null` deletes a key) and
/// answers the document after it; `replace` is the migration path and nothing else. The
/// values stay **text** end to end: a width written as `"04"` must not come back as `4`.
#[tauri::command(rename_all = "snake_case")]
async fn local_prefs(kind: String, entries: Option<Value>) -> Result<Value, String> {
    tazzina_doors::local_prefs(&kind, entries)
        .await
        .map_err(|refusal| refusal.message)
}

/// What the composer builds before a line leaves: a MODE line, a reply, an alias
/// expansion, a DCC fold, a user-mode line. Seven kinds, one subject.
#[tauri::command(rename_all = "snake_case")]
async fn compose(kind: String, args: Option<Value>) -> Result<Value, String> {
    tazzina_doors::compose(&kind, args.unwrap_or(Value::Null))
        .await
        .map_err(|refusal| refusal.message)
}

/// One typed line, classified by the crate that owns the vocabulary: `parse`
/// for Enter, `commands` for Tab. Nothing here can fail — a line the parser does
/// not understand is a notice, not a refusal.
#[tauri::command(rename_all = "snake_case")]
async fn slash(kind: String, args: Option<Value>) -> Result<Value, String> {
    tazzina_doors::slash(&kind, args.unwrap_or(Value::Null))
        .await
        .map_err(|refusal| refusal.message)
}


/// The E2E **engine** door: what arrived, folded into rows a screen can draw.
///
/// The crypto is `tazzina_core::e2e_engine`, not this shell: the frames come from the
/// UI's own socket, the engine opens them, and this side does the three things that
/// need a token — ack the rows that were read, post the `nack`s the others owe, and
/// write the ratchet back to the disk it came from.
#[tauri::command(rename_all = "snake_case")]
async fn e2e_engine(
    server: String,
    token: String,
    network: String,
    account: Option<String>,
    frames: Vec<Value>,
) -> Result<Value, String> {
    tazzina_doors::e2e_engine(&server, &token, &network, account.as_deref(), frames)
        .await
        .map_err(|refusal| refusal.message)
}

/// The push surface a client token can reach: the VAPID key, the device roster,
/// the inline rename and the forget.
///
/// `vapid` needs no token (`/push/vapid-public-key` is unauthenticated by design),
/// the other three do. Registering a subscription is **not** here: it needs a real
/// endpoint and a P-256 keypair, which only a browser's `PushManager.subscribe`
/// produces.
#[tauri::command(rename_all = "snake_case")]
#[allow(clippy::too_many_arguments)]
async fn push(
    server: String,
    token: Option<String>,
    kind: String,
    id: Option<String>,
    // The label, and whether the caller named it at all: the wire gives the field
    // two meanings (absent leaves the stored name alone, `null` clears it) and this
    // boundary cannot carry both in an `Option` — Tauri reads command arguments as
    // plain serde types, so a `null` arrives as the same `None` a missing key does.
    label: Option<String>,
    label_set: Option<bool>,
    endpoint: Option<String>,
    p256dh: Option<String>,
    auth: Option<String>,
    provider: Option<String>,
    supersedes: Option<String>,
) -> Result<Value, String> {
    tazzina_doors::push(
        &server,
        token.as_deref(),
        &kind,
        id.as_deref(),
        // `None` is «the caller did not name it», which is the one answer that must
        // not become `{"label": null}` downstream.
        match label_set.unwrap_or(false) {
            true => Some(label.as_deref()),
            false => None,
        },
        endpoint.as_deref(),
        p256dh.as_deref(),
        auth.as_deref(),
        provider.as_deref(),
        supersedes.as_deref(),
    )
        .await
        .map_err(|refusal| refusal.message)
}

/// `GET`/`PUT …/dcc-auto-accept` — the per-network opt-in of §4c.
///
/// `status` reads it, `apply` writes it and answers the stored value: the write is
/// a replacement, so a client that drew its own body would show a position the
/// server never took. `enabled: true` is «peers I already talk to on this
/// network», not «accept everything» — the server decides who qualifies.
#[tauri::command(rename_all = "snake_case")]
async fn dcc_auto_accept(
    server: String,
    token: String,
    network: String,
    kind: String,
    enabled: Option<bool>,
) -> Result<Value, String> {
    tazzina_doors::dcc_auto_accept(&server, &token, &network, &kind, enabled)
        .await
        .map_err(|refusal| refusal.message)
}

/// `DELETE /networks/:slug/notify/:nick`, or the bare path to clear the list.
#[tauri::command(rename_all = "snake_case")]
async fn notify_remove(
    server: String,
    token: String,
    network: String,
    nick: Option<String>,
) -> Result<Value, String> {
    tazzina_doors::notify_remove(&server, &token, &network, nick.as_deref())
        .await
        .map_err(|refusal| refusal.message)
}

/// `GET /me`: the badge, the per-window counters and the read cursors.
#[tauri::command(rename_all = "snake_case")]
async fn me(server: String, token: String) -> Result<Value, String> {
    tazzina_doors::me(&server, &token)
        .await
        .map_err(|refusal| refusal.message)
}

/// One page of scrollback, newest first. At most one cursor, like the server.
#[tauri::command(rename_all = "snake_case")]
#[allow(clippy::too_many_arguments)]
async fn history(
    server: String,
    token: String,
    network: String,
    channel: String,
    before: Option<i64>,
    after: Option<i64>,
    around: Option<i64>,
    before_time: Option<i64>,
    after_time: Option<i64>,
    around_time: Option<i64>,
    limit: Option<u32>,
    nick: Option<String>,
) -> Result<Value, String> {
    tazzina_doors::history(&server, &token, &network, &channel, before, after, around, before_time, after_time, around_time, limit, nick.as_deref())
        .await
        .map_err(|refusal| refusal.message)
}

/// A page of one window, from the session's own rows when it still holds them.
///
/// The archive is the truth and the room is a cache of it: a reader paging back asks for the
/// rows **before** an anchor, and the answer comes from memory while the session has them,
/// and is fetched — then kept — when it does not. `count` is the page's, so the caller can
/// tell a full page from the end of the scrollback.
#[tauri::command(rename_all = "snake_case")]
#[allow(clippy::too_many_arguments)]
async fn room_page(
    server: String,
    token: String,
    network: String,
    channel: String,
    before: Option<String>,
    limit: Option<u32>,
    nick: Option<String>,
    rooms: State<'_, Rooms>,
) -> Result<Value, String> {
    let window = format!("{network}/{channel}");
    let limit = limit.unwrap_or(50).max(1) as usize;

    if let Some(room) = rooms.current() {
        let held = {
            let live = room.lock().expect("the room lock was poisoned");
            live.page_of(&window, before.as_deref(), limit)
        };
        // A full page means the session had it; a short one means the cache ran out and
        // the archive has to be asked, even if a few rows came back.
        if held.len() == limit {
            // The cache keeps the fold's rows, which carry no resolved runs: dressing them
            // here is what keeps a page from drawing raw mIRC codes.
            let count = held.len();
            return Ok(json!({ "messages": tazzina_doors::room::cached(held), "count": count }));
        }
    }

    let anchor = before.as_deref().and_then(|id| id.parse::<i64>().ok());
    let answer = tazzina_doors::history(
        &server,
        &token,
        &network,
        &channel,
        anchor,
        None,
        None,
        None,
        None,
        None,
        Some(limit as u32),
        nick.as_deref(),
    )
    .await
    .map_err(|refusal| refusal.message)?;

    // Kept where the ceiling counts it: a reader paging back through a long scrollback
    // must not grow the process, and the next page from the same window is then free.
    let mut answer = answer;
    if let Ok(messages) = serde_json::from_value::<Vec<tazzina_core::window::Message>>(
        answer["messages"].clone(),
    ) {
        if let Some(room) = rooms.current() {
            let mut live = room.lock().expect("the room lock was poisoned");
            // What the ceiling let go travels with the page: the webview draws from its
            // own array and can only drop a row this session names.
            let forgotten = live.keep(messages);
            if !forgotten.is_empty() {
                answer["trimmed"] = json!(forgotten);
            }
        }
    }
    Ok(answer)
}

/// `DELETE /auth/logout` — revoke the session and close the socket.
///
/// 204 with no body, so the command answers `{ok: true}` of its own making
/// rather than decoding nothing. The upstream IRC link stays up for a registered
/// subject: that is «Esci», not «quit».
#[tauri::command(rename_all = "snake_case")]
async fn logout(server: String, token: String) -> Result<Value, String> {
    tazzina_doors::logout(&server, &token)
        .await
        .map_err(|refusal| refusal.message)
}

/// `GET …/peer_avatar/:slug` — a peer's cached avatar, bytes and all.
///
/// The route comes from the wire (`avatar_url`), so it is passed through
/// untouched: it names the network **id**, a spelling this shell does not
/// otherwise use and must not invent.
#[tauri::command(rename_all = "snake_case")]
async fn peer_avatar(server: String, token: String, route: String) -> Result<Value, String> {
    tazzina_doors::peer_avatar(&server, &token, &route)
        .await
        .map_err(|refusal| refusal.message)
}

/// `GET …/messages/count` (§5e): the gap probe, with or without a cap.
#[tauri::command(rename_all = "snake_case")]
async fn message_count(
    server: String,
    token: String,
    network: String,
    channel: String,
    after: i64,
    cap: Option<u32>,
) -> Result<Value, String> {
    tazzina_doors::message_count(&server, &token, &network, &channel, after, cap)
        .await
        .map_err(|refusal| refusal.message)
}

/// `POST …/read-cursor`.
#[tauri::command(rename_all = "snake_case")]
async fn read_cursor(
    server: String,
    token: String,
    network: String,
    channel: String,
    message_id: i64,
) -> Result<Value, String> {
    tazzina_doors::read_cursor(&server, &token, &network, &channel, message_id)
        .await
        .map_err(|refusal| refusal.message)
}

/// The session's socket, as seen by the webview: one at a time, because one
/// webview is one account.
/// What the webview can ask the socket to do: push a verb, or subscribe to a
/// window it just learned about.
enum Outgoing {
    Verb(command::Command),
    Open { network: String, window: String },
    /// A window that went away: the topic it lived on is no longer wanted.
    Leave { network: String, window: String },
    /// A `watchlist` push that answers. The `ref` is the webview's own: the
    /// reply is the only frame that matches it, so it may not be the relay's
    /// next number — `hi-…` against `7` keeps the two apart.
    Watchlist {
        reference: String,
        action: watchlist::Action,
    },
    /// `resolve_userhost`: the one ask whose answer is what was asked for — the
    /// `user`/`host` of a nick, out of the server's own cache. Same caller-chosen
    /// `ref` as the watchlist, for the same reason: the reply is the frame that
    /// matches it, and two asks in flight must not be confused.
    Userhost { reference: String, ask: userhost::Ask },
}

/// The one session the window holds: the channel a verb travels on, and whether
/// a socket is up right now.
#[derive(Clone)]
struct Session {
    commands: mpsc::Sender<Outgoing>,
    /// A verb that waited for a re-dial and fired a minute later is a verb the
    /// reader believes already happened. While no socket is up, a command answers
    /// like one that never opened.
    connected: Arc<AtomicBool>,
}

#[derive(Default)]
struct Live(Mutex<Option<Session>>);

/// Did the tray icon make it onto this desktop?
///
/// Hiding the window on close is only safe when there is an icon to bring it
/// back: on a session without a tray (a bare Wayland compositor, a remote
/// shell) the close button has to keep closing, or the window becomes
/// unreachable.
static TRAY_READY: AtomicBool = AtomicBool::new(false);

/// The two tray rows, in the app's two languages.
///
/// The tray is built in Rust and the language is chosen in the webview, so the
/// rows are re-spelled when the reader switches: a menu that stays in one
/// language while the window changes is a menu that looks bolted on.
fn tray_labels(locale: &str) -> (&'static str, &'static str) {
    if locale.starts_with("en") {
        ("Show tazzina", "Quit")
    } else {
        ("Mostra tazzina", "Esci")
    }
}

/// The session's rows, shared between the socket task and the commands.
///
/// The relay owns the socket, so it is the only place a frame is read — and the rows a
/// reader scrolls back to are a question about *those* rows. One lock, held for the length
/// of one fold and no longer: nothing awaits while it is held, and a command that needs the
/// room takes the `Arc` and lets it go.
#[derive(Clone, Default)]
struct Rooms(Arc<Mutex<Option<Arc<Mutex<tazzina_core::live::Live>>>>>);

impl Rooms {
    /// The session's room, when a socket is open. Cloned out so the caller holds no lock
    /// while it awaits.
    fn current(&self) -> Option<Arc<Mutex<tazzina_core::live::Live>>> {
        self.0
            .lock()
            .expect("the room lock was poisoned")
            .as_ref()
            .cloned()
    }
}

/// The tray's own rows, kept so `set_locale` can re-spell them.
#[derive(Default)]
struct TrayRows(Mutex<Option<(MenuItem<tauri::Wry>, MenuItem<tauri::Wry>)>>);

/// Open the socket and stream its frames to the webview through a
/// `tauri::ipc::Channel`, one JSON line per frame — the same line shape the dev
/// shell's relay produces, so the UI's reducer has one input, not two.
#[tauri::command(rename_all = "snake_case")]
async fn socket_start(
    server: String,
    token: String,
    user: String,
    on_line: Channel<String>,
    live: State<'_, Live>,
    rooms: State<'_, Rooms>,
) -> Result<(), String> {
    let rest = client(&server)?.with_token(token.clone());
    let boot = rest.boot().await.map_err(|error| error.detail())?;
    let base = Url::parse(server.trim()).map_err(|error| format!("indirizzo non valido: {error}"))?;

    // The first dial belongs to this command: on the door a refused socket has to
    // fail loudly, not be retried behind the reader's back. From here on the
    // supervisor owns the connection.
    let (upstream, frames) = ws::connect(&ws::Connect {
        base: &base,
        token: &token,
        client_proto: None,
    })
    .await
    .map_err(|error| format!("socket rifiutato: {error}"))?;

    let (tx, rx) = mpsc::channel::<Outgoing>(32);
    let connected = Arc::new(AtomicBool::new(true));
    *live.0.lock().expect("the session lock was poisoned") = Some(Session {
        commands: tx,
        connected: Arc::clone(&connected),
    });

    // The room is this session's, and the supervisor writes into it: a page the reader
    // scrolls back to is answered from here when the rows are still held.
    let room = Arc::new(Mutex::new(tazzina_core::live::Live::new(&user)));
    *rooms.0.lock().expect("the room lock was poisoned") = Some(Arc::clone(&room));

    // The task owns the socket: a command pushes into `rx`, the socket's frames
    // come out of `frames`, and neither side blocks the other.
    tauri::async_runtime::spawn(supervise(
        base,
        token,
        user,
        boot,
        (upstream, frames),
        connected,
        rx,
        on_line,
        room,
    ));
    Ok(())
}

/// One frame as the line the reducer reads: the reply-or-frame word, the topic
/// it rode, and the payload untouched.
fn frame_line(frame: Frame) -> String {
    let kind = if frame.reply().is_some() { "reply" } else { "frame" };
    json!({
        "type": kind,
        "topic": frame.topic,
        "event": frame.event,
        "payload": frame.payload,
        "ref": frame.reference,
    })
    .to_string()
}

/// One frame as the lines the reducer reads.
///
/// A reply is passed as it came — it answers a `ref` the caller is waiting on — but a
/// channel subscription's `window_counts` snapshot is folded here, beside it: the
/// counters are the session's, and the webview used to derive them for itself. Two
/// lines, because the reply is also the refusal a caller may have to print.
///
/// Everything else is folded here and the webview receives the **answer**: a frame and
/// its fold both travelling would double every count.
fn folded_lines(live: &mut tazzina_core::live::Live, frame: Frame) -> Vec<String> {
    if frame.reply().is_some() {
        let mut lines = Vec::with_capacity(2);
        if let Some(snapshot) = live.reply(&frame.topic, &frame.payload) {
            let snapshot = tazzina_doors::dress(json!(snapshot));
            lines.push(
                json!({
                    "type": "applied",
                    "topic": frame.topic,
                    "event": frame.event,
                    "applied": snapshot,
                })
                .to_string(),
            );
        }
        lines.push(frame_line(frame));
        return lines;
    }
    let applied = live.apply(&frame.topic, &frame.payload);
    // The rows a frame folds travel already resolved: the runs and the plain text
    // are computed here, so the webview draws attributes instead of parsing codes.
    let applied = tazzina_doors::dress(json!(applied));
    vec![
        json!({
            "type": "applied",
            "topic": frame.topic,
            "event": frame.event,
            "applied": applied,
        })
        .to_string(),
    ]
}

/// The most frames one channel crossing carries. A bound, so one wakeup hands
/// the webview a bounded string and a long replay arrives as a few crossings
/// instead of one of any size.
const BATCH_LIMIT: usize = 128;

/// Many lines as one message: `[line,line,…]` is what the socket on the other
/// side unfolds, so the webview wakes once per crossing instead of once per
/// frame. A lone line keeps the shape it has always had — the array is a
/// batch, not a new envelope every frame now travels in.
fn batch_payload(lines: &mut Vec<String>) -> String {
    if lines.len() == 1 {
        lines.pop().expect("one line is one line")
    } else {
        format!("[{}]", lines.join(","))
    }
}

#[allow(clippy::too_many_arguments)]
async fn relay(
    user: &str,
    boot: &tazzina_core::wire::Boot,
    first: bool,
    mut upstream: ws::Sink,
    mut frames: ws::Stream,
    commands: &mut mpsc::Receiver<Outgoing>,
    on_line: &Channel<String>,
    room: &Arc<Mutex<tazzina_core::live::Live>>,
) -> Ended {
    let mut next_ref = 1usize;
    // What is drawn, and what the relay must therefore subscribe: the join list comes
    // from `core::live`, so the desktop shell and the dev relay cannot drift apart on
    // which windows a connection needs. The room is shared, so the lock is taken here and
    // let go before the first await.
    let joins = {
        let mut live = room.lock().expect("the room lock was poisoned");
        live.set_networks(
            boot.networks
                .iter()
                .map(|network| (network.id, network.slug.clone()))
                .collect(),
        );
        // And what each network calls this session: a bouncer's account can be on two
        // connections under two nicks, and `own` is a question per network.
        live.set_nicks(
            boot.networks
                .iter()
                .map(|network| (network.slug.clone(), network.nick.clone()))
                .collect(),
        );
        if first {
            // The ceiling counts the thread the reader has, and its first page came from
            // `/boot`: a cap computed on the socket's rows alone would forget a row the
            // shell is drawing.
            live.seed(boot);
            live.hello(&tazzina_core::live::windows_of(boot))
        } else {
            // A reconnect is not a new session, and it is not the same session either:
            // the fresh `/boot` is the only place a channel added while the socket was
            // down announces itself. `hello` is not the answer here (it skips every topic
            // it already holds, which is all of them), so the windows of this boot are
            // asked for first and `reconnect` then owes every topic the session holds —
            // the new ones included.
            live.set_windows(tazzina_core::window::Window::of_boot(boot));
            for (network, window) in tazzina_core::live::windows_of(boot) {
                live.subscribe(&network, &window);
            }
            live.reconnect()
        }
    };
    let _ = user;
    for topic in joins {
        if ws::send(
            &mut upstream,
            &Frame::join(topic, json!({})).with_ref(next_ref.to_string()),
        )
        .await
        .is_err()
        {
            let _ = on_line.send(json!({"type": "error", "message": "socket chiuso in apertura"}).to_string());
            return Ended::Socket;
        }
        next_ref += 1;
    }
    let _ = on_line.send(json!({"type": "ready"}).to_string());

    let mut heartbeat = tokio::time::interval(Duration::from_secs(25));
    heartbeat.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);

    loop {
        tokio::select! {
            _ = heartbeat.tick() => {
                if ws::send(&mut upstream, &Frame::heartbeat()).await.is_err() {
                    return Ended::Socket;
                }
            }
            frame = ws::next_frame(&mut frames) => {
                let Some(Ok(frame)) = frame else { return Ended::Socket };
                let mut lines = {
                    let mut live = room.lock().expect("the room lock was poisoned");
                    folded_lines(&mut live, frame)
                };
                // One crossing per wakeup, not one per frame: a replay can
                // hold hundreds of rows that all arrived while the reader was
                // not looking, and each of them used to cost the webview a
                // wake and a `JSON.parse`. Only frames already sitting in the
                // socket's buffer are taken — the zero timeout never waits, so
                // a lone row still travels alone and nothing gains latency.
                while lines.len() < BATCH_LIMIT {
                    match tokio::time::timeout(Duration::ZERO, ws::next_frame(&mut frames)).await {
                        Ok(Some(Ok(frame))) => {
                            let mut live = room.lock().expect("the room lock was poisoned");
                            lines.extend(folded_lines(&mut live, frame));
                        }
                        Ok(_) => {
                            // The socket ended or broke with lines unsent: say
                            // them, then end the run as the lone frame did.
                            if on_line.send(batch_payload(&mut lines)).is_err() {
                                return Ended::Session;
                            }
                            return Ended::Socket;
                        }
                        Err(_) => break,
                    }
                }
                if on_line.send(batch_payload(&mut lines)).is_err() {
                    return Ended::Session;
                }
            }
            command = commands.recv() => {
                let Some(command) = command else { return Ended::Session };
                let frame = match command {
                    Outgoing::Verb(verb) => {
                        let reference = next_ref.to_string();
                        next_ref += 1;
                        verb.frame(event::user_topic(user), reference)
                    }
                    Outgoing::Open { network, window } => {
                        // The session's bookkeeping, then the join **the reader asked
                        // for** — the same one the browser shell writes on every
                        // `open` line. It used to join only what the session had not
                        // seen, so an `open` on a window already subscribed sent
                        // nothing at all, where the server answers a second
                        // `phx_join` by re-sending `members_seeded` (§3): the two
                        // transports disagreed about what opening a window means,
                        // and a roster that had drifted stayed wrong for the rest of
                        // the session. `Live::hello` is the other rule and keeps it:
                        // a reconnect joins what is new, not what is held.
                        let asked = event::channel_topic(user, &network, &window);
                        let owed = {
                            let mut live = room.lock().expect("the room lock was poisoned");
                            live.subscribe(&network, &window);
                            let mut owed = live.drain_topics();
                            // First open of a network owes its `$server` too; a
                            // window already held owes the join that refreshes it.
                            if !owed.contains(&asked) {
                                owed.push(asked);
                            }
                            owed
                        };
                        let mut sent = None;
                        for topic in owed {
                            let reference = next_ref.to_string();
                            next_ref += 1;
                            let frame = Frame::join(topic, json!({})).with_ref(reference);
                            if sent.is_none() {
                                sent = Some(frame);
                            } else if ws::send(&mut upstream, &frame).await.is_err() {
                                return Ended::Socket;
                            }
                        }
                        match sent {
                            Some(frame) => frame,
                            None => continue,
                        }
                    }
                    Outgoing::Leave { network, window } => {
                        // The counterpart of `open`, and the one the relay never had:
                        // a session kept every topic it ever asked for, so a `/part`
                        // left the socket joined to a channel the reader had left and
                        // the server kept feeding a window nobody draws.
                        let topic = {
                            let mut live = room.lock().expect("the room lock was poisoned");
                            live.forget(&network, &window)
                        };
                        let Some(topic) = topic else { continue };
                        let reference = next_ref.to_string();
                        next_ref += 1;
                        Frame::leave(topic).with_ref(reference)
                    }
                    // The caller's ref, not the relay's: the answer has to come
                    // back to the caller that is waiting for it.
                    Outgoing::Watchlist { reference, action } => {
                        action.frame(&event::user_topic(user), reference)
                    }
                    Outgoing::Userhost { reference, ask } => {
                        ask.frame(&event::user_topic(user), reference)
                    }
                };
                if ws::send(&mut upstream, &frame).await.is_err() {
                    return Ended::Socket;
                }
            }
        }
    }
    // Every arm above returns: a run of `relay` ends either with the socket or
    // with the session, and the supervisor is the one that decides what next.
}

/// The ladder between two dials: 500 ms, doubling, capped at 15 s.
///
/// `ui/src/socket.ts` climbs the same ladder in front of the dev shell's relay,
/// because the two transports are one product: a socket that comes back in half
/// a second on one screen and in a minute on the other reads as a bug.
fn backoff(attempt: u32) -> Duration {
    let step = 500u64.saturating_mul(1 << attempt.min(5));
    Duration::from_millis(step.min(15_000))
}

/// What ended one `relay` run.
enum Ended {
    /// The window is gone: `socket_stop` dropped the sender, or the channel the
    /// frames travel on did. There is nothing left to dial for.
    Session,
    /// The socket died under a live session, so there is something to dial for.
    Socket,
}

/// Keep the socket up for as long as the window is there.
///
/// When it dies this task waits, asks `/boot` again and re-dials with the same
/// token, then re-joins every topic the new answer names. `/boot` is asked again
/// because a channel joined while the socket was down is not in the first answer
/// — and because re-joining a channel the account has left would subscribe to a
/// window that no longer exists.
///
/// The webview is told `reopened` instead: it is the only side that can ask what
/// it missed, and a reconnect is not a cold boot — the room on screen stays.
#[allow(clippy::too_many_arguments)]
async fn supervise(
    base: Url,
    token: String,
    user: String,
    mut boot: tazzina_core::wire::Boot,
    first: (ws::Sink, ws::Stream),
    connected: Arc<AtomicBool>,
    mut commands: mpsc::Receiver<Outgoing>,
    on_line: Channel<String>,
    room: Arc<Mutex<tazzina_core::live::Live>>,
) {
    let mut socket = Some(first);
    let mut attempt = 0u32;
    let mut opened = false;

    loop {
        if let Some((upstream, frames)) = socket.take() {
            // The first open is the door's own session; every later one is a
            // socket that came back, and the only line that says so.
            let was_open = opened;
            if opened && on_line.send(json!({ "type": "reopened" }).to_string()).is_err() {
                return;
            }
            opened = true;
            connected.store(true, Ordering::Relaxed);
            let ended = relay(
                &user,
                &boot,
                !was_open,
                upstream,
                frames,
                &mut commands,
                &on_line,
                &room,
            )
            .await;
            connected.store(false, Ordering::Relaxed);
            // The webview's `send` must not pretend a verb was sent while the
            // ladder sleeps: this is the mirror of the browser socket's
            // `onclose`, and it is what keeps `false` meaning the same thing
            // on both transports.
            if on_line.send(json!({ "type": "closed" }).to_string()).is_err() {
                return;
            }
            if matches!(ended, Ended::Session) {
                return;
            }
        }

        tokio::time::sleep(backoff(attempt)).await;
        attempt = attempt.saturating_add(1);

        let Ok(rest) = client(base.as_str()) else {
            continue;
        };
        let Ok(fresh) = rest.with_token(token.clone()).boot().await else {
            continue;
        };
        boot = fresh;

        if let Ok((sink, frames)) = ws::connect(&ws::Connect {
            base: &base,
            token: &token,
            client_proto: None,
        })
        .await
        {
            socket = Some((sink, frames));
            attempt = 0;
        }
    }
}

/// Ask the socket to subscribe to a window that was not in `/boot` (a join, an
/// invite). Without it a freshly joined channel never carries a message: the
/// relay only joined the topics it knew at connect time.
#[tauri::command(rename_all = "snake_case")]
async fn open(network: String, window: String, live: State<'_, Live>) -> Result<(), String> {
    let session = live.0.lock().expect("the session lock was poisoned").clone();
    let Some(session) = session else {
        return Err("nessun socket aperto".into());
    };
    if !session.connected.load(Ordering::Relaxed) {
        return Err("il socket si è chiuso".into());
    }
    session
        .commands
        .send(Outgoing::Open { network, window })
        .await
        .map_err(|_| "il socket si è chiuso".to_string())
}

/// The keys this account trusts, and the three ways to change that (`e2e_trust`).
///
/// A pin lives beside the session, not on the server, so this is `tazzina-doors`'
/// door over the store: `read`, `repin`, `verify`, `forget`. `repin` is the way out
/// of an alarm — it trusts the key the alarm carried, and says (in the answer's
/// `verified: false`) that trusting is not verifying.
#[tauri::command(rename_all = "snake_case")]
async fn e2e_trust(
    server: String,
    token: String,
    network: String,
    // The account nick: the pins live per profile, and `e2e_engine` keys that profile by
    // the same three values. A `None` here read a directory nothing else wrote.
    account: Option<String>,
    peer: Option<String>,
    master: Option<String>,
    action: String,
) -> Result<Value, String> {
    tazzina_doors::e2e_trust(
        &server,
        &token,
        &network,
        account.as_deref(),
        peer.as_deref(),
        master.as_deref(),
        &action,
    )
    .await
    .map_err(|refusal| refusal.message)
}

/// Stop subscribing to a window that is gone (`/part`, a closed conversation).
///
/// The mirror of [`open`], and the reason the relay can forget a topic at all: a
/// session that only ever subscribed kept feeding windows the reader had left.
#[tauri::command(rename_all = "snake_case")]
async fn leave(network: String, window: String, live: State<'_, Live>) -> Result<(), String> {
    let session = live.0.lock().expect("the session lock was poisoned").clone();
    let Some(session) = session else {
        return Err("nessun socket aperto".into());
    };
    if !session.connected.load(Ordering::Relaxed) {
        return Err("il socket si è chiuso".into());
    }
    session
        .commands
        .send(Outgoing::Leave { network, window })
        .await
        .map_err(|_| "il socket si è chiuso".to_string())
}

/// One verb on the open socket. The effect arrives as a row on the channel
/// topic, never in the answer here.
#[tauri::command(rename_all = "snake_case")]
async fn verb(value: Value, live: State<'_, Live>) -> Result<(), String> {
    let Some(command) = command::from_json(&value) else {
        return Err("verbo non valido".into());
    };
    let sender = live
        .0
        .lock()
        .expect("the session lock was poisoned")
        .clone();
    let Some(session) = sender else {
        return Err("nessun socket aperto".into());
    };
    if !session.connected.load(Ordering::Relaxed) {
        return Err("il socket si è chiuso".into());
    }
    session
        .commands
        .send(Outgoing::Verb(command))
        .await
        .map_err(|_| "il socket si è chiuso".to_string())
}

/// One `watchlist` push on the open socket. The answer is not returned here: it
/// arrives as a `reply` line on the channel, and the `ref` the webview chose is
/// what ties it to the question.
#[tauri::command(rename_all = "snake_case")]
async fn watchlist_push(
    action: String,
    pattern: Option<String>,
    reference: String,
    live: State<'_, Live>,
) -> Result<(), String> {
    let control = json!({ "action": action, "pattern": pattern });
    let Some(action) = watchlist::Action::from_json(&control) else {
        return Err("watchlist non valida".into());
    };
    let sender = live
        .0
        .lock()
        .expect("the session lock was poisoned")
        .clone();
    let Some(session) = sender else {
        return Err("nessun socket aperto".into());
    };
    if !session.connected.load(Ordering::Relaxed) {
        return Err("il socket si è chiuso".into());
    }
    session
        .commands
        .send(Outgoing::Watchlist { reference, action })
        .await
        .map_err(|_| "il socket si è chiuso".to_string())
}

/// The account's own credential surfaces, one door.
///
/// Every kind here answers a per-client token `403 client_token_scope` and a
/// session bearer the truth (measured 2026-12-01), so the UI says that once and
/// this side only carries the request. Nothing is stored, and the two secrets the
/// server shows once — a minted token, a recovery-code list — travel back to the
/// webview and no further.
#[tauri::command(rename_all = "snake_case")]
async fn credentials(
    server: String,
    token: String,
    kind: String,
    args: Option<Value>,
) -> Result<Value, String> {
    tazzina_doors::credentials(&server, &token, &kind, args)
        .await
        .map_err(|refusal| refusal.message)
}

/// One `resolve_userhost` ask on the open socket.
///
/// The answer is not returned here: it arrives as a `reply` line carrying the
/// `ref` the webview chose, which is what ties it to the question. `not_cached`
/// is an answer too — the refusal a ban-mask builder shows rather than guessing.
#[tauri::command(rename_all = "snake_case")]
async fn userhost_ask(
    network_id: i64,
    nick: String,
    reference: String,
    live: State<'_, Live>,
) -> Result<(), String> {
    let control = json!({ "network_id": network_id, "nick": nick });
    let Some(ask) = userhost::Ask::from_json(&control) else {
        return Err("nick non valido".into());
    };
    let sender = live
        .0
        .lock()
        .expect("the session lock was poisoned")
        .clone();
    let Some(session) = sender else {
        return Err("nessun socket aperto".into());
    };
    if !session.connected.load(Ordering::Relaxed) {
        return Err("il socket si è chiuso".into());
    }
    session
        .commands
        .send(Outgoing::Userhost { reference, ask })
        .await
        .map_err(|_| "il socket si è chiuso".to_string())
}

/// A desktop notification, asked for by the webview.
///
/// The decision — is this a mention, is the window hidden, is the channel muted
/// — lives in the UI, where the rule is testable; this side only raises the
/// notification. A refused notification (no daemon, permission denied) is not an
/// error the reader can act on, so it stays quiet.
#[tauri::command(rename_all = "snake_case")]
fn notify(app: tauri::AppHandle, title: String, body: String) -> Result<(), String> {
    push_notification(&app, &title, &body);
    Ok(())
}

/// The app's icon for a notification: bundled as a resource in an installed
/// app, next to the manifest in a debug build.
fn notification_icon(app: &tauri::AppHandle) -> Option<String> {
    if let Ok(dir) = app.path().resource_dir() {
        let bundled = dir.join("icons").join("icon.png");
        if bundled.is_file() {
            return Some(bundled.display().to_string());
        }
    }
    let dev = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("icons/icon.png");
    if dev.is_file() {
        return Some(dev.display().to_string());
    }
    None
}

/// Linux and the BSDs: the daemon shows the executable's name and a generic
/// icon unless the notification says its own `app_name` and icon, so here the
/// notification is built directly instead of through the plugin.
#[cfg(all(unix, not(target_os = "macos")))]
fn push_notification(app: &tauri::AppHandle, title: &str, body: &str) {
    let mut notification = notify_rust::Notification::new();
    notification.appname("tazzina").summary(title).body(body);
    if let Some(icon) = notification_icon(app) {
        notification.icon(&icon);
    }
    // A refused notification (no daemon, no bus) is not an error the reader
    // can act on: it stays quiet.
    let _ = notification.show();
}

#[cfg(not(all(unix, not(target_os = "macos"))))]
fn push_notification(app: &tauri::AppHandle, title: &str, body: &str) {
    let _ = app
        .notification()
        .builder()
        .title(title)
        .body(body)
        .show();
}

/// Re-spell the tray in the language the reader chose.
///
/// An unknown language falls back to Italian, which is where the app starts.
#[tauri::command(rename_all = "snake_case")]
fn set_locale(locale: String, rows: State<'_, TrayRows>) -> Result<(), String> {
    let (show, quit) = tray_labels(&locale);
    let guard = rows.0.lock().expect("the tray lock was poisoned");
    if let Some((show_item, quit_item)) = guard.as_ref() {
        show_item.set_text(show).map_err(|error| error.to_string())?;
        quit_item.set_text(quit).map_err(|error| error.to_string())?;
    }
    Ok(())
}

#[tauri::command(rename_all = "snake_case")]
fn socket_stop(live: State<'_, Live>) {
    // Dropping the sender ends the relay task: `commands.recv()` answers `None`.
    *live.0.lock().expect("the session lock was poisoned") = None;
}

/// The address a click on a link may open, or why it is not a link.
///
/// The UI filters too (`links.ts`), and this is the same gate on the side that
/// touches the system: the webview's word is not a permission. `javascript:` and
/// `data:` are the two ways an anchor is not a link; `file:` would open the disk
/// from a chat window.
fn browser_url(raw: &str) -> Result<String, String> {
    let parsed = Url::parse(raw).map_err(|problem| format!("not a link: {problem}"))?;
    let scheme = parsed.scheme();
    if !matches!(scheme, "http" | "https") || parsed.host_str().unwrap_or_default().is_empty() {
        return Err(format!("«{scheme}» is not opened from the chat"));
    }
    Ok(raw.to_string())
}

/// Hand the address to the system's own browser: this process has no window to
/// show a web page in, and the reader asked for theirs.
#[cfg(target_os = "macos")]
fn open_in_browser(url: &str) -> std::io::Result<()> {
    std::process::Command::new("open").arg(url).spawn().map(|_| ())
}

#[cfg(target_os = "windows")]
fn open_in_browser(url: &str) -> std::io::Result<()> {
    std::process::Command::new("cmd")
        .args(["/C", "start", "", url])
        .spawn()
        .map(|_| ())
}

#[cfg(all(unix, not(target_os = "macos")))]
fn open_in_browser(url: &str) -> std::io::Result<()> {
    std::process::Command::new("xdg-open")
        .arg(url)
        .spawn()
        .map(|_| ())
}

/// A link in the thread, opened where links belong.
#[tauri::command(rename_all = "snake_case")]
async fn open_url(url: String) -> Result<(), String> {
    let target = browser_url(&url)?;
    open_in_browser(&target).map_err(|problem| problem.to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(target_os = "linux")]
    silence_black_window();

    tauri::Builder::default()
        .plugin(tauri_plugin_notification::init())
        .manage(Live::default())
        .manage(Rooms::default())
        .manage(TrayRows::default())
        .setup(|app| {
            // A debug build's window is the dev server, not the binary: with nothing
            // listening there the window can only show WebKit's own "connection
            // refused", which names neither the missing process nor the cure.
            if tauri::is_dev() {
                let dev_url = app.config().build.dev_url.clone();
                dev_server_check(app.handle(), dev_url.as_ref());
            }
            // The tray is the difference between a window and an app: closing it
            // hides it, and the icon is the way back.
            let (show_text, quit_text) = tray_labels("it");
            let show = MenuItem::with_id(app, "show", show_text, true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", quit_text, true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show, &quit])?;
            let mut tray = TrayIconBuilder::with_id("main")
                .tooltip("tazzina")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show" => {
                        if let Some(window) = app.get_webview_window("main") {
                            let _ = window.show();
                            let _ = window.set_focus();
                        }
                    }
                    "quit" => app.exit(0),
                    _ => {}
                });
            if let Some(icon) = app.default_window_icon() {
                tray = tray.icon(icon.clone());
            }
            if let Some(rows) = app.try_state::<TrayRows>() {
                *rows.0.lock().expect("the tray lock was poisoned") =
                    Some((show.clone(), quit.clone()));
            }
            match tray.build(app) {
                Ok(_) => TRAY_READY.store(true, Ordering::Relaxed),
                // No tray on this desktop: the app still runs, and the window
                // keeps its own close button.
                Err(problem) => eprintln!("tazzina: nessuna icona nel vassoio: {problem}"),
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            // Close asks to hide — but only when the tray has a way back.
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if TRAY_READY.load(Ordering::Relaxed) {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        // The window is born hidden (`tauri.conf.json`) and shows itself when
        // the webview has actually drawn a page: a window that appears before
        // its content does is a white rectangle the reader cannot act on, and
        // the first thing this app ever draws is the door.
        .on_page_load(|webview, payload| {
            if matches!(payload.event(), tauri::webview::PageLoadEvent::Finished) {
                let _ = webview.window().show();
            }
        })
        .invoke_handler(tauri::generate_handler![
            probe,
            login,
            totp_verify,
            passkey_options,
            passkey_verify,
            passkey_second_factor,
            passkey_recover,
            share_consume,
            session_attach,
            boot,
            send,
            notice,
            notify,
            set_locale,
            members,
            directory,
            directory_refresh,
            server_settings,
            featured,
            me,
            history,
            room_page,
            message_count,
            peer_avatar,
            logout,
            join,
            part,
            rejoin,
            invite_decline,
            upload,
            upload_encrypted,
            theme,
            e2e_requests,
            e2e_engine,
            local_prefs,
            slash,
            compose,
            notify_list,
            notify_add,
            notify_remove,
            ignores,
            archive,
            archive_purge,
            ignore_set,
            perform,
            vhost,
            aliases,
            prefs,
            dcc,
            dcc_auto_accept,
            push,
            e2e,
            e2e_trust,
            network,
            networks,
            avatar,
            server_pass,
            nick,
            open,
            leave,
            read_cursor,
            socket_start,
            verb,
            watchlist_push,
            userhost_ask,
            credentials,
            open_url,
            socket_stop
        ])
        .run(tauri::generate_context!())
        .expect("tazzina: the shell failed to start");
}

/// What to put in `WEBKIT_DISABLE_DMABUF_RENDERER`, given what is already there.
///
/// `None` means "leave the environment alone": a value the user set — `0`
/// included — is a decision, and the escape hatch has to stay escapable.
#[cfg(target_os = "linux")]
fn no_dmabuf(current: Option<&str>) -> Option<&'static str> {
    if current.is_some() {
        None
    } else {
        Some("1")
    }
}

/// WebKitGTK has drawn through DMABUF since 2.42, and on several Linux drivers
/// the window stays black while the page itself runs perfectly: the DOM is
/// there, `localStorage` is written, nothing is painted. Seen on this machine
/// (Intel + NVIDIA Optimus, Wayland, WebKitGTK 2.52) as a black window with the
/// app alive behind it.
///
/// WebKit's own switch is the cure, and it must be in the environment before
/// the webview exists — which is why it is set here, at the top of `run()`, and
/// not by whatever launches the binary. Zero-copy rendering is what is given
/// up; a window nobody can use is the worse trade.
#[cfg(target_os = "linux")]
fn silence_black_window() {
    let current = std::env::var("WEBKIT_DISABLE_DMABUF_RENDERER").ok();
    if let Some(value) = no_dmabuf(current.as_deref()) {
        std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", value);
    }
}

/// Say it out loud, and on the page, when the dev server the window loads is not there.
///
/// Tauri's rule, not this app's: a build without the `custom-protocol` feature —
/// every `cargo build`/`cargo run` here, release included — takes the webview's
/// URL from `devUrl`, and the assets embedded in the binary are never served. So
/// `cargo run` alone opens a window that can only show WebKit's "connection
/// refused", with no hint that a second process is what it wanted.
///
/// The sentence went to stderr alone until a reader reported exactly that page:
/// whoever starts the app from a launcher never sees a terminal. So it is served
/// as a page too, from a port the system picks — never the dev port, which has to
/// stay free for the server the reader is about to start — and the window is
/// pointed at it.
fn dev_server_check(app: &tauri::AppHandle, dev_url: Option<&Url>) {
    let Some(url) = dev_url else { return };
    if dev_server_answers(url) {
        return;
    }
    eprintln!("{}", dev_server_hint(url));
    let Some(window) = app.get_webview_window("main") else { return };
    let Ok(listener) = std::net::TcpListener::bind(("127.0.0.1", 0)) else { return };
    let Ok(address) = listener.local_addr() else { return };
    let page = dev_server_page(url);
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(mut stream) = stream else { continue };
            // The request line is all this needs: one page, for every path. A
            // request it cannot read is a request to close.
            let mut head = [0u8; 1024];
            let _ = std::io::Read::read(&mut stream, &mut head);
            let answer = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\n\
                 Content-Length: {}\r\nConnection: close\r\n\r\n{page}",
                page.len()
            );
            let _ = std::io::Write::write_all(&mut stream, answer.as_bytes());
        }
    });
    if let Ok(placeholder) = Url::parse(&format!("http://{address}/")) {
        let _ = window.navigate(placeholder);
    }
}

/// The sentence itself: what is unreachable, why the window is empty, and the
/// two ways to give it something to draw.
fn dev_server_hint(url: &Url) -> String {
    format!(
        "tazzina: niente in ascolto su {url} — la build di debug carica \
         l'interfaccia da lì, non dal binario: avvia `npm --prefix ui run dev`, \
         oppure `cargo tauri dev`, che lo avvia da sé"
    )
}

/// The same sentence, as the one page a window with no dev server can read.
///
/// The words are `dev_server_hint`'s, quoted rather than retyped, so the terminal
/// and the window cannot drift apart. The styling is the app's own shape in the
/// webview's system colours — this page is drawn before any token file is loaded,
/// and a placeholder that hardcodes a palette would be the one screen in the app
/// that ignores the theme.
fn dev_server_page(url: &Url) -> String {
    let hint = dev_server_hint(url);
    let retry = format!("{url}");
    // The hint is one line of prose with two commands in backticks: the page keeps
    // the prose and renders the commands as code, because a monospace run inside a
    // sentence is what a terminal shows and a browser here should not lie about.
    let body = hint
        .split('`')
        .enumerate()
        .map(|(at, part)| if at % 2 == 1 { format!("<code>{part}</code>") } else { part.to_string() })
        .collect::<String>();
    format!(
        "<!doctype html><html lang=\"it\"><meta charset=\"utf-8\">\
         <title>tazzina</title>\
         <style>\
         :root {{ color-scheme: dark; }}\
         html, body {{ margin: 0; height: 100%; }}\
         body {{ display: grid; place-content: center; gap: 1.1rem; padding: 2rem;\
         font: 15px/1.6 system-ui, sans-serif; background: Canvas; color: CanvasText; }}\
         p {{ margin: 0; max-width: 46rem; }}\
         code {{ font-family: ui-monospace, monospace; padding: .15em .4em;\
         border-radius: .3em; background: color-mix(in srgb, CanvasText 9%, Canvas); }}\
         a {{ color: inherit; font-weight: 600; }}\
         .dim {{ opacity: .72; font-size: .92em; }}\
         </style>\
         <p>{body}</p>\
         <p class=\"dim\">Avviato il server, questa finestra lo carica: premi \
         <a href=\"{retry}\">riprova</a> oppure ricarica con Ctrl+R.</p>\
         </html>"
    )
}

/// Whether something accepts a connection where the dev server should be.
///
/// Every address the name resolves to is tried: `localhost` is both `127.0.0.1`
/// and `::1`, and Vite binds the one it feels like. A refusal is an answer; so is
/// a name that does not resolve at all.
fn dev_server_answers(url: &Url) -> bool {
    let (Some(host), Some(port)) = (url.host_str(), url.port_or_known_default()) else {
        return false;
    };
    let Ok(addrs) = (host, port).to_socket_addrs() else {
        return false;
    };
    addrs.into_iter().any(|addr| {
        std::net::TcpStream::connect_timeout(&addr, Duration::from_millis(300)).is_ok()
    })
}

#[cfg(test)]
mod dev_server_tests {
    use super::{dev_server_answers, dev_server_hint, dev_server_page};
    use url::Url;

    /// The sentence is the whole point of the check: it has to name the address
    /// the window could not reach and both ways to give it one.
    #[test]
    fn the_hint_names_the_address_and_both_cures() {
        let url = Url::parse("http://localhost:5173").unwrap();
        let hint = dev_server_hint(&url);
        assert!(hint.contains("http://localhost:5173/"), "{hint}");
        assert!(hint.contains("npm --prefix ui run dev"), "{hint}");
        assert!(hint.contains("cargo tauri dev"), "{hint}");
    }

    /// The page a reader sees when they started the app from a launcher: the same
    /// sentence the terminal gets, the commands as code, and a way back in.
    #[test]
    fn the_page_says_the_same_thing_as_the_hint() {
        let url = Url::parse("http://localhost:5173").unwrap();
        let page = dev_server_page(&url);
        assert!(page.contains("niente in ascolto su http://localhost:5173/"), "{page}");
        assert!(page.contains("<code>npm --prefix ui run dev</code>"), "{page}");
        assert!(page.contains("<code>cargo tauri dev</code>"), "{page}");
        assert!(
            page.contains("href=\"http://localhost:5173/\""),
            "the way back in is the address itself: {page}"
        );
        // No colour is hardcoded: the page is drawn before `tokens.css` exists, and
        // the one screen that ignores the theme would be this one.
        assert!(!page.contains('#'), "a raw colour in the placeholder: {page}");
    }

    /// A closed port is the case that produced this check; a port nothing can
    /// bind is the same answer.
    #[test]
    fn a_closed_port_does_not_answer() {
        let url = Url::parse("http://127.0.0.1:1").unwrap();
        assert!(!dev_server_answers(&url));
    }
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use super::{browser_url, no_dmabuf, tray_labels};

    /// The one boundary no other test can see.
    ///
    /// Tauri reads a command's arguments from the payload keys and its default
    /// is camelCase; a forgotten attribute is not a compile error, it is a
    /// runtime "invalid args" the UI swallows. Reading this file is the only
    /// way to check it without a webview, so the check lives here.
    #[test]
    fn every_command_reads_snake_case_arguments() {
        let source = include_str!("lib.rs");
        let commands: Vec<&str> = source
            .lines()
            .map(str::trim_start)
            .filter(|line| line.starts_with("#[tauri::command"))
            .collect();
        for line in &commands {
            assert_eq!(
                *line, "#[tauri::command(rename_all = \"snake_case\")]",
                "a command without the snake_case rule reads camelCase keys"
            );
        }
        assert_eq!(commands.len(), 68, "the handler list changed size");
    }

    /// The other side of the same gate as `links.ts`: a message is somebody
    /// else's text, and this is the function that decides whether it becomes an
    /// instruction on the reader's machine.
    #[test]
    fn only_web_addresses_reach_the_browser() {
        assert_eq!(
            browser_url("https://x.test/a"),
            Ok("https://x.test/a".to_string())
        );
        assert_eq!(
            browser_url("http://127.0.0.1:4000/uploads/a.png"),
            Ok("http://127.0.0.1:4000/uploads/a.png".to_string())
        );
        for raw in [
            "javascript:alert(1)",
            "data:text/html,<b>x</b>",
            "file:///etc/passwd",
            "ftp://x.test/a",
            "http://",
            "/uploads/a.png",
        ] {
            assert!(browser_url(raw).is_err(), "{raw} should not be opened");
        }
    }

    #[test]
    fn the_tray_speaks_the_apps_language() {
        assert_eq!(tray_labels("it"), ("Mostra tazzina", "Esci"));
        assert_eq!(tray_labels("en"), ("Show tazzina", "Quit"));
        // An unknown language is Italian: that is where the app starts.
        assert_eq!(tray_labels("fr"), ("Mostra tazzina", "Esci"));
    }

    #[test]
    fn dmabuf_is_disabled_only_when_nobody_said_otherwise() {
        assert_eq!(no_dmabuf(None), Some("1"));
        // `0` is a choice, and so is any other value: the environment wins.
        assert_eq!(no_dmabuf(Some("0")), None);
        assert_eq!(no_dmabuf(Some("1")), None);
    }
}

#[cfg(test)]
mod dialing {
    use super::backoff;
    use std::time::Duration;

    /// Half a second, doubling, and then it stops: a session that has been down
    /// for an hour must not wait an hour to be noticed.
    #[test]
    fn the_ladder_doubles_and_stops_at_fifteen_seconds() {
        assert_eq!(backoff(0), Duration::from_millis(500));
        assert_eq!(backoff(1), Duration::from_millis(1_000));
        assert_eq!(backoff(2), Duration::from_millis(2_000));
        assert_eq!(backoff(3), Duration::from_millis(4_000));
        assert_eq!(backoff(4), Duration::from_millis(8_000));
        assert_eq!(backoff(5), Duration::from_millis(15_000));
        assert_eq!(backoff(31), Duration::from_millis(15_000));
        assert_eq!(backoff(u32::MAX), Duration::from_millis(15_000));
    }
}

#[cfg(test)]
mod batches {
    use super::batch_payload;

    /// One crossing carries what the socket's buffer held. A lone line keeps
    /// its own shape — every existing reader of the channel is a reader of one
    /// line — and a batch is an array of those same lines, not a new envelope.
    #[test]
    fn a_lone_line_keeps_the_shape_it_always_had() {
        let mut lines = vec!["{\"type\":\"frame\",\"event\":\"a\"}".to_string()];
        assert_eq!(
            batch_payload(&mut lines),
            "{\"type\":\"frame\",\"event\":\"a\"}"
        );
    }

    #[test]
    fn many_lines_become_one_array_in_one_crossing() {
        let mut lines = vec!["{\"a\":1}".to_string(), "{\"b\":2}".to_string()];
        assert_eq!(batch_payload(&mut lines), "[{\"a\":1},{\"b\":2}]");
    }
}
