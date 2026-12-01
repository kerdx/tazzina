//! The Tauri shell.
//!
//! Three commands and no state machine: the wire lives in `tazzina-core`, and
//! the webview only ever sees finished JSON. grappa sends no CORS headers, so
//! the network must not happen in the webview — this is the whole reason the
//! app is not a web page in a frame.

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
use tazzina_core::rest::{Cursor, Login, LoginStep, Rest};
use tazzina_core::wire::Subject;
use tazzina_core::{command, event, phoenix::Frame, userhost, watchlist, ws};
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
async fn probe(server: String) -> Result<Probe, String> {
    let rest = client(&server)?;
    let config = rest.config().await.map_err(|error| error.detail())?;
    Ok(Probe {
        server: config.server,
        version: config.version,
        protocol: config.protocol_version,
        floor: config.min_protocol_version,
        push: config.push_content_encoding,
    })
}

/// The login reply as the webview reads it. The subject is re-spelled, not
/// serialised from the enum: the `unknown` fallback has no JSON form worth
/// inventing.
fn login_json(reply: &Login) -> Value {
    let subject = match &reply.subject {
        Some(Subject::User { id, name }) => serde_json::json!({"kind": "user", "id": id, "name": name}),
        Some(Subject::Visitor { id, registered, incognito }) => serde_json::json!({
            "kind": "visitor",
            "id": id,
            "registered": registered,
            "incognito": incognito,
        }),
        _ => Value::Null,
    };
    serde_json::json!({ "token": reply.token, "subject": subject })
}

/// A per-client token (sent as the password, per the contract) or nick and
/// password. The reply's token is the bearer for every later call; a TOTP
/// account gets `{"challenge_token": …}` instead, and answers it with
/// `totp_verify`.
#[tauri::command(rename_all = "snake_case")]
async fn login(
    server: String,
    identifier: String,
    password: String,
    incognito: Option<bool>,
) -> Result<Value, String> {
    let rest = client(&server)?;
    match rest
        .login_step_with(&identifier, &password, incognito.unwrap_or(false))
        .await
        .map_err(|error| error.detail())?
    {
        LoginStep::Done(reply) => Ok(login_json(&reply)),
        LoginStep::Totp { challenge_token } => {
            Ok(serde_json::json!({ "challenge_token": challenge_token }))
        }
        // A passkey account answers the same 202 with the WebAuthn options in
        // place of a challenge token: the webview hands them to
        // `navigator.credentials.get` and comes back through `passkey_second_factor`.
        LoginStep::Passkey { options } => {
            Ok(serde_json::json!({ "passkey_options": options }))
        }
    }
}

/// `POST /auth/passkeys/options` — the WebAuthn options for a passwordless
/// account. Passed through untouched: they are the browser's
/// `PublicKeyCredentialRequestOptions`, base64url and all.
#[tauri::command(rename_all = "snake_case")]
async fn passkey_options(server: String, identifier: String) -> Result<Value, String> {
    let rest = client(&server)?;
    let options = rest
        .passkey_options(&identifier)
        .await
        .map_err(|error| error.detail())?;
    Ok(serde_json::json!({ "options": options }))
}

/// `POST /auth/passkeys/verify` — passwordless login. The assertion is carried
/// as the browser produced it; this side does not look inside it.
#[tauri::command(rename_all = "snake_case")]
async fn passkey_verify(server: String, assertion: Value) -> Result<LoginReply, String> {
    let rest = client(&server)?;
    let reply = rest
        .passkey_verify(assertion)
        .await
        .map_err(|error| error.detail())?;
    let value = login_json(&reply);
    Ok(LoginReply {
        token: value["token"].as_str().unwrap_or_default().to_string(),
        subject: value["subject"].clone(),
    })
}

/// `POST /auth/passkeys/second-factor` — the passkey half of a two-step login.
#[tauri::command(rename_all = "snake_case")]
async fn passkey_second_factor(server: String, assertion: Value) -> Result<LoginReply, String> {
    let rest = client(&server)?;
    let reply = rest
        .passkey_second_factor(assertion)
        .await
        .map_err(|error| error.detail())?;
    let value = login_json(&reply);
    Ok(LoginReply {
        token: value["token"].as_str().unwrap_or_default().to_string(),
        subject: value["subject"].clone(),
    })
}

/// `POST /auth/passkeys/recover` — a lost authenticator, replaced by a recovery
/// code. The code is spent by use.
#[tauri::command(rename_all = "snake_case")]
async fn passkey_recover(
    server: String,
    identifier: String,
    recovery_code: String,
) -> Result<LoginReply, String> {
    let rest = client(&server)?;
    let reply = rest
        .passkey_recover(&identifier, &recovery_code)
        .await
        .map_err(|error| error.detail())?;
    let value = login_json(&reply);
    Ok(LoginReply {
        token: value["token"].as_str().unwrap_or_default().to_string(),
        subject: value["subject"].clone(),
    })
}

/// `POST /auth/totp/verify` — the second factor against a challenge from
/// `login`. A wrong code is a 401 and burns the challenge; the door starts a
/// fresh login for a new one.
#[tauri::command(rename_all = "snake_case")]
async fn totp_verify(
    server: String,
    challenge_token: String,
    code: String,
) -> Result<LoginReply, String> {
    let rest = client(&server)?;
    let reply = rest
        .totp_verify(&challenge_token, &code)
        .await
        .map_err(|error| error.detail())?;
    let value = login_json(&reply);
    Ok(LoginReply {
        token: value["token"].as_str().unwrap_or_default().to_string(),
        subject: value["subject"].clone(),
    })
}

/// `POST /auth/share/consume` — a share link redeemed for a session.
///
/// The answer is the **login** envelope, so it is shaped by the same
/// `login_json` as the other two entrances: no second factor is asked, because
/// the link was minted by a session that had already cleared one. The token
/// arrives already extracted from the URL's fragment (`share.ts::tokenOfLink`):
/// the fragment is the one part of a URL a browser never sends.
#[tauri::command(rename_all = "snake_case")]
async fn share_consume(server: String, token: String) -> Result<LoginReply, String> {
    let rest = client(&server)?;
    let reply = rest
        .share_consume(&token)
        .await
        .map_err(|error| error.detail())?;
    let value = login_json(&reply);
    Ok(LoginReply {
        token: value["token"].as_str().unwrap_or_default().to_string(),
        subject: value["subject"].clone(),
    })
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
    let rest = client(&server)?.with_token(token);
    rest.session_attach(&network)
        .await
        .map_err(|error| error.detail())?;
    Ok(serde_json::json!({ "ok": true }))
}

/// Networks, channels and the newest page of each, in one request — the cold
/// boot that must not fan out per channel.
#[tauri::command(rename_all = "snake_case")]
async fn boot(server: String, token: String) -> Result<tazzina_core::wire::Boot, String> {
    let rest = client(&server)?.with_token(token);
    rest.boot().await.map_err(|error| error.detail())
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
) -> Result<Value, String> {
    let rest = client(&server)?.with_token(token);
    let row = rest
        .send_message(&network, &channel, &body)
        .await
        .map_err(|error| error.detail())?;
    // Wrapped in `row`, exactly as the dev shell's `/dev/send` answers: the UI
    // reads one shape for both transports, and a bare row here was read as "the
    // server sent nothing", which turned every message into a warning line.
    Ok(json!({ "row": row }))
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
) -> Result<Value, String> {
    let rest = client(&server)?.with_token(token);
    let row = rest
        .send_notice(&network, &channel, &target, &body)
        .await
        .map_err(|error| error.detail())?;
    Ok(json!({ "row": row }))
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
    let rest = client(&server)?.with_token(token);
    rest.members(&network, &channel)
        .await
        .map_err(|error| error.detail())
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
    let rest = client(&server)?.with_token(token);
    let reply = rest
        .directory(&network, limit, cursor.as_deref())
        .await
        .map_err(|error| error.detail())?;
    serde_json::to_value(reply).map_err(|error| error.to_string())
}

/// `GET /api/server-settings` — the operator's block, read-only: the auto-away
/// default, the upload caps, the host aliases.
#[tauri::command(rename_all = "snake_case")]
async fn server_settings(server: String, token: String) -> Result<Value, String> {
    let rest = client(&server)?.with_token(token);
    rest.server_settings().await.map_err(|error| error.detail())
}

/// `POST …/directory/refresh` — ask for a fresh LIST scan. `202` means asked:
/// the scan is a background job and the `directory_*` pushes are its report.
#[tauri::command(rename_all = "snake_case")]
async fn directory_refresh(server: String, token: String, network: String) -> Result<Value, String> {
    let rest = client(&server)?.with_token(token);
    rest.directory_refresh(&network)
        .await
        .map_err(|error| error.detail())
}

/// `GET …/featured` — the channels the server recommends on one network.
#[tauri::command(rename_all = "snake_case")]
async fn featured(server: String, token: String, network: String) -> Result<Value, String> {
    let rest = client(&server)?.with_token(token);
    let reply = rest
        .featured(&network)
        .await
        .map_err(|error| error.detail())?;
    serde_json::to_value(reply).map_err(|error| error.to_string())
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
    let rest = client(&server)?.with_token(token);
    rest.join_channel(&network, &channel, key.as_deref())
        .await
        .map_err(|error| error.detail())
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
    let rest = client(&server)?.with_token(token);
    rest.part_channel(&network, &channel, reason.as_deref())
        .await
        .map_err(|error| error.detail())
}

/// `DELETE …/invites/:channel` — refusing an invitation.
#[tauri::command(rename_all = "snake_case")]
async fn invite_decline(
    server: String,
    token: String,
    network: String,
    channel: String,
) -> Result<Value, String> {
    let rest = client(&server)?.with_token(token);
    rest.invite_decline(&network, &channel)
        .await
        .map_err(|error| error.detail())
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
    let rest = client(&server)?.with_token(token);
    let reply = rest
        .upload_b64(&filename, mime.as_deref(), &data_b64, expire)
        .await
        .map_err(|error| error.detail())?;
    serde_json::to_value(reply).map_err(|error| error.to_string())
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
    let rest = client(&server)?.with_token(token);
    let reply = rest
        .upload_encrypted_b64(&filename, &data_b64, expire)
        .await
        .map_err(|error| error.detail())?;
    serde_json::to_value(reply).map_err(|error| error.to_string())
}

/// `GET …/archive` — what a network keeps and no longer shows.
#[tauri::command(rename_all = "snake_case")]
async fn archive(server: String, token: String, network: String) -> Result<Value, String> {
    let rest = client(&server)?.with_token(token);
    let reply = rest.archive(&network).await.map_err(|error| error.detail())?;
    serde_json::to_value(reply).map_err(|error| error.to_string())
}

/// `DELETE …/archive/:target` — purge one target's scrollback (204, no body).
#[tauri::command(rename_all = "snake_case")]
async fn archive_purge(
    server: String,
    token: String,
    network: String,
    target: String,
) -> Result<(), String> {
    let rest = client(&server)?.with_token(token);
    rest.archive_purge(&network, &target)
        .await
        .map_err(|error| error.detail())
}

/// `GET /networks/:slug/ignores` — the mask rules of one network.
#[tauri::command(rename_all = "snake_case")]
async fn ignores(server: String, token: String, network: String) -> Result<Value, String> {
    let rest = client(&server)?.with_token(token);
    let reply = rest
        .ignores(&network)
        .await
        .map_err(|error| error.detail())?;
    serde_json::to_value(reply).map_err(|error| error.to_string())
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
    let rest = client(&server)?.with_token(token);
    let pattern = text_pattern.as_deref();
    if watching {
        rest.ignore_remove(&network, &mask, pattern)
            .await
            .map_err(|error| error.detail())
    } else {
        rest.ignore_add(&network, &mask, pattern)
            .await
            .map_err(|error| error.detail())
    }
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
    let rest = client(&server)?.with_token(token);
    let reply = match (data, mime) {
        (Some(data), Some(mime)) => {
            let filename = filename.unwrap_or_else(|| "avatar".to_string());
            rest.avatar_put(&network, &filename, &mime, &data).await
        }
        (None, None) => rest.avatar_delete(&network).await,
        _ => {
            return Err(
                "an avatar PUT needs both `data` and `mime`, a DELETE needs neither".to_string(),
            )
        }
    }
    .map_err(|error| error.detail())?;
    serde_json::to_value(reply).map_err(|error| error.to_string())
}

/// `GET /networks` — the rows the settings screen opens on: identity, profile,
/// keepnick and connection state of every network this subject holds.
#[tauri::command(rename_all = "snake_case")]
async fn networks(server: String, token: String) -> Result<Value, String> {
    let rest = client(&server)?.with_token(token);
    let rows = rest.networks().await.map_err(|error| error.detail())?;
    serde_json::to_value(rows).map_err(|error| error.to_string())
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
    use tazzina_core::rest::{ConnectionState, IdentityChange, ProfileChange};
    let rest = client(&server)?.with_token(token);
    let reply = match kind.as_str() {
        "state" => {
            let state = match connection_state.as_deref() {
                Some("parked") => ConnectionState::Parked,
                Some("connected") => ConnectionState::Connected,
                _ => return Err("connection_state must be connected or parked".to_string()),
            };
            rest.network_state(&network, state, reason).await
        }
        "identity" => {
            rest.network_identity(&network, IdentityChange { nick, ident, realname })
                .await
        }
        "profile" => {
            rest.network_profile(
                &network,
                ProfileChange {
                    age,
                    gender,
                    location,
                    languages,
                    custom,
                },
            )
            .await
        }
        "keep_nick" => {
            let keep = keep_nick
                .ok_or_else(|| "keep_nick is required: silence is not «off»".to_string())?;
            rest.network_keep_nick(&network, keep).await
        }
        "password" => {
            let password = password
                .filter(|password| !password.is_empty())
                .ok_or_else(|| {
                    "password is required: a blank one is not «clear it»".to_string()
                })?;
            rest.password_set(&network, &password).await
        }
        other => {
            return Err(format!(
                "unknown network write `{other}`: state, identity, profile, keep_nick or password"
            ))
        }
    }
    .map_err(|error| error.detail())?;
    serde_json::to_value(reply).map_err(|error| error.to_string())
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
    let rest = client(&server)?.with_token(token);
    rest.nick_set(&network, &nick)
        .await
        .map_err(|error| error.detail())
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
    let rest = client(&server)?.with_token(token);
    let reply = match aliases {
        Some(aliases) => rest.aliases_save(aliases).await,
        None => rest.aliases().await,
    }
    .map_err(|error| error.detail())?;
    serde_json::to_value(reply).map_err(|error| error.to_string())
}

/// The per-identity switches of `/me/settings/*` a client can act on: the upload
/// TTL, the pre-upload confirm, the peer-profile opt-in, and the display map.
///
/// One command with a `kind`, like the network's own writes. The read/write split
/// follows the body: for the two booleans an absent key **reads** and a present
/// one writes; for the TTL an absent key reads, `null` clears back to the host's
/// default and a number pins it — so that field is a raw `Value` here and not an
/// `Option<u32>`, because «absent» and «null» are different requests.
// One argument per kind's payload, because a command's shape is its JS call: the
// `kind` decides which of them is read, and the others stay absent.
#[allow(clippy::too_many_arguments)]
#[tauri::command(rename_all = "snake_case")]
async fn prefs(
    server: String,
    token: String,
    kind: String,
    upload_ttl_seconds: Option<Value>,
    show_peer_profiles: Option<bool>,
    upload_confirm_enabled: Option<bool>,
    display_prefs: Option<tazzina_core::rest::DisplayPrefs>,
    setting: Option<String>,
    value: Option<Value>,
    verb: Option<String>,
) -> Result<Value, String> {
    let rest = client(&server)?.with_token(token);
    match kind.as_str() {
        "ttl" => {
            let answer = match upload_ttl_seconds {
                None => rest.upload_ttl().await,
                Some(Value::Null) => rest.upload_ttl_set(None).await,
                Some(value) => {
                    let seconds = value
                        .as_u64()
                        .and_then(|count| u32::try_from(count).ok())
                        .ok_or("upload_ttl_seconds is a positive integer or null")?;
                    rest.upload_ttl_set(Some(seconds)).await
                }
            }
            .map_err(|error| error.detail())?;
            serde_json::to_value(answer).map_err(|error| error.to_string())
        }
        "peer_profiles" => {
            let answer = match show_peer_profiles {
                None => rest.peer_profiles().await,
                Some(enabled) => rest.peer_profiles_set(enabled).await,
            }
            .map_err(|error| error.detail())?;
            serde_json::to_value(answer).map_err(|error| error.to_string())
        }
        "upload_confirm" => {
            let answer = match upload_confirm_enabled {
                None => rest.upload_confirm().await,
                Some(enabled) => rest.upload_confirm_set(enabled).await,
            }
            .map_err(|error| error.detail())?;
            serde_json::to_value(answer).map_err(|error| error.to_string())
        }
        "display_prefs" => {
            let answer = match &display_prefs {
                None => rest.display_prefs().await,
                Some(prefs) => rest.display_prefs_set(prefs).await,
            }
            .map_err(|error| error.detail())?;
            serde_json::to_value(answer).map_err(|error| error.to_string())
        }
        // The six per-key doors of `/me/settings/*`, one arm: the shape is the
        // same and only the path/field spelling differs (`rest::Setting` has
        // both, so a shell cannot derive one from the other).
        "setting" => {
            let name = setting.ok_or("a setting needs a `setting` name")?;
            let which = tazzina_core::rest::Setting::from_name(&name).ok_or_else(|| {
                format!(
                    "unknown setting `{name}`: ban_mask_form, auto_away_debounce, auto_away_reason, \
                     away_nick_suffix, quit_part_reason or notification_prefs"
                )
            })?;
            let answer = match value {
                None => rest.setting(which).await,
                Some(value) => rest.setting_set(which, value).await,
            }
            .map_err(|error| error.detail())?;
            Ok(answer)
        }
        // `POST /me/settings/command-counts`: a different verb, a different
        // answer (`{command_counts: {verb: n}}`).
        "command_count" => {
            let verb = verb.ok_or("a command_count needs a `verb`")?;
            rest.command_count(&verb)
                .await
                .map_err(|error| error.detail())
        }
        other => Err(format!(
            "unknown prefs kind `{other}`: ttl, peer_profiles, upload_confirm, display_prefs, setting or command_count"
        )),
    }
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
    let rest = client(&server)?.with_token(token);
    match kind.as_str() {
        "list" => serde_json::to_value(
            rest.e2e_requests(&network)
                .await
                .map_err(|error| error.detail())?,
        )
        .map_err(|error| error.to_string()),
        "ask" => {
            let target = target.ok_or("asking needs a `target`")?;
            let from = from.ok_or("asking needs a `from` device")?;
            let payload = payload.unwrap_or_else(|| "{\"v\":2}".to_string());
            serde_json::to_value(
                rest.e2e_request_ask(&network, &target, &from, &payload)
                    .await
                    .map_err(|error| error.detail())?,
            )
            .map_err(|error| error.to_string())
        }
        "accept" => {
            let wanted = id.ok_or("accepting needs an `id`")?;
            let from = from.ok_or("accepting needs a `from` device")?;
            let payload = payload.unwrap_or_else(|| "{\"v\":2}".to_string());
            rest.e2e_request_accept(&network, wanted, &from, &payload)
                .await
                .map_err(|error| error.detail())
        }
        "refuse" => {
            let wanted = id.ok_or("refusing needs an `id`")?;
            rest.e2e_request_refuse(&network, wanted, from.as_deref(), payload.as_deref())
                .await
                .map_err(|error| error.detail())
        }
        "dismiss" => {
            let wanted = id.ok_or("dismissing needs an `id`")?;
            rest.e2e_request_dismiss(&network, wanted, from.as_deref(), payload.as_deref())
                .await
                .map_err(|error| error.detail())
        }
        other => Err(format!(
            "unknown e2e_requests kind `{other}`: list, ask, accept, refuse or dismiss"
        )),
    }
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
    let rest = client(&server)?.with_token(token);
    match kind.as_str() {
        "list" => serde_json::to_value(rest.themes().await.map_err(|e| e.detail())?)
            .map_err(|error| error.to_string()),
        "active" => serde_json::to_value(rest.me_theme().await.map_err(|e| e.detail())?)
            .map_err(|error| error.to_string()),
        "apply" => {
            let light = light.ok_or("applying a theme needs a `light` id")?;
            serde_json::to_value(
                rest.me_theme_set(light, dark)
                    .await
                    .map_err(|e| e.detail())?,
            )
            .map_err(|error| error.to_string())
        }
        "mine" => {
            let answer = rest.my_themes().await.map_err(|error| error.detail())?;
            serde_json::to_value(answer).map_err(|error| error.to_string())
        }
        "copy" => {
            let wanted = id.ok_or("copying a theme needs an `id`")?;
            let answer = rest
                .theme_copy(wanted)
                .await
                .map_err(|error| error.detail())?;
            serde_json::to_value(answer).map_err(|error| error.to_string())
        }
        "publish" => {
            let wanted = id.ok_or("publishing a theme needs an `id`")?;
            let answer = rest
                .theme_publish(wanted)
                .await
                .map_err(|error| error.detail())?;
            serde_json::to_value(answer).map_err(|error| error.to_string())
        }
        "unpublish" => {
            let wanted = id.ok_or("unpublishing a theme needs an `id`")?;
            let answer = rest
                .theme_unpublish(wanted)
                .await
                .map_err(|error| error.detail())?;
            serde_json::to_value(answer).map_err(|error| error.to_string())
        }
        "delete" => {
            let wanted = id.ok_or("deleting a theme needs an `id`")?;
            let reply = rest
                .theme_delete(wanted)
                .await
                .map_err(|error| error.detail())?;
            serde_json::to_value(reply).map_err(|error| error.to_string())
        }
        "create" => {
            let wanted = name.ok_or("creating a theme needs a `name`")?;
            let tokens = payload.ok_or("creating a theme needs a `payload`")?;
            let answer = rest
                .theme_create(&wanted, tokens)
                .await
                .map_err(|error| error.detail())?;
            serde_json::to_value(answer).map_err(|error| error.to_string())
        }
        "update" => {
            let wanted = id.ok_or("updating a theme needs an `id`")?;
            let renamed = name.ok_or("updating a theme needs a `name`")?;
            let tokens = payload.ok_or("updating a theme needs a `payload`")?;
            let answer = rest
                .theme_update(wanted, &renamed, tokens)
                .await
                .map_err(|error| error.detail())?;
            serde_json::to_value(answer).map_err(|error| error.to_string())
        }
        "backgrounds" => {
            let answer = rest.theme_backgrounds().await.map_err(|error| error.detail())?;
            Ok(answer)
        }
        "background_url" => {
            let address = url.ok_or("re-hosting a background needs a `url`")?;
            let answer = rest
                .theme_background_url(&address)
                .await
                .map_err(|error| error.detail())?;
            serde_json::to_value(answer).map_err(|error| error.to_string())
        }
        "background_file" => {
            let file = filename.ok_or("uploading a background needs a `filename`")?;
            let bytes = data_b64.ok_or("uploading a background needs `data_b64`")?;
            let answer = rest
                .theme_background_b64(&file, mime.as_deref(), &bytes)
                .await
                .map_err(|error| error.detail())?;
            serde_json::to_value(answer).map_err(|error| error.to_string())
        }
        other => Err(format!(
            "unknown theme kind `{other}`: list, active, apply, mine, copy, publish, unpublish, delete, create, update, backgrounds, background_url or background_file"
        )),
    }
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
    let rest = client(&server)?.with_token(token);
    let reply = match selection {
        Some(selection) => rest.vhost_set(selection).await,
        None => rest.vhost().await,
    }
    .map_err(|error| error.detail())?;
    serde_json::to_value(reply).map_err(|error| error.to_string())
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
    let rest = client(&server)?.with_token(token);
    if save != Some(true) {
        let reply = rest
            .perform(&network)
            .await
            .map_err(|error| error.detail())?;
        return serde_json::to_value(reply).map_err(|error| error.to_string());
    }
    let body = serde_json::to_value(tazzina_core::rest::PerformChange {
        perform_list,
        oper_pass,
    })
    .map_err(|error| error.to_string())?;
    let reply = rest
        .perform_save(&network, body)
        .await
        .map_err(|error| error.detail())?;
    serde_json::to_value(reply).map_err(|error| error.to_string())
}

/// `GET /networks/:slug/notify` — the watch list and the presence the server
/// already knows; live updates ride the user topic.
#[tauri::command(rename_all = "snake_case")]
async fn notify_list(server: String, token: String, network: String) -> Result<Value, String> {
    let rest = client(&server)?.with_token(token);
    let reply = rest
        .notify_list(&network)
        .await
        .map_err(|error| error.detail())?;
    serde_json::to_value(reply).map_err(|error| error.to_string())
}

/// `POST /networks/:slug/notify {"nicks": […]}`.
#[tauri::command(rename_all = "snake_case")]
async fn notify_add(
    server: String,
    token: String,
    network: String,
    nicks: Vec<String>,
) -> Result<Value, String> {
    let rest = client(&server)?.with_token(token);
    rest.notify_add(&network, &nicks)
        .await
        .map_err(|error| error.detail())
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
    let rest = client(&server)?.with_token(token);
    match kind.as_str() {
        "list" => {
            let offers = rest
                .dcc_offers(&network)
                .await
                .map_err(|error| error.detail())?;
            serde_json::to_value(offers).map_err(|error| error.to_string())
        }
        "accept" => {
            let handle = offer_id
                .as_deref()
                .ok_or("offer_id is required to accept an offer")?;
            rest.dcc_accept(&network, handle)
                .await
                .map_err(|error| error.detail())
        }
        "refuse" => {
            let handle = offer_id
                .as_deref()
                .ok_or("offer_id is required to refuse an offer")?;
            rest.dcc_refuse(&network, handle)
                .await
                .map_err(|error| error.detail())
        }
        other => Err(format!(
            "unknown dcc kind `{other}`: list, accept or refuse"
        )),
    }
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
    let rest = client(&server)?.with_token(token);
    match kind.as_str() {
        "devices" => {
            let devices = rest
                .e2e_devices(&network)
                .await
                .map_err(|error| error.detail())?;
            serde_json::to_value(devices).map_err(|error| error.to_string())
        }
        "register" => {
            let block = block.ok_or("block is required to register a device")?;
            rest.e2e_device_add(&network, block)
                .await
                .map_err(|error| error.detail())
        }
        "remove" => {
            let handle = did.ok_or("did is required to remove a device")?;
            rest.e2e_device_remove(&network, &handle)
                .await
                .map_err(|error| error.detail())
        }
        "list" => rest
            .e2e_list(&network)
            .await
            .map_err(|error| error.detail()),
        "list_put" => {
            let list = list.ok_or("list is required to put a list")?;
            rest.e2e_list_put(&network, list)
                .await
                .map_err(|error| error.detail())
        }
        "inbox" => {
            let handle = did.ok_or("did is required to read an inbox")?;
            let inbox = rest
                .e2e_inbox(&network, &handle, after)
                .await
                .map_err(|error| error.detail())?;
            serde_json::to_value(inbox).map_err(|error| error.to_string())
        }
        "ack" => {
            let handle = did.ok_or("did is required to ack an inbox")?;
            let ids = ids.ok_or("ids is required to ack an inbox")?;
            rest.e2e_inbox_ack(&network, &handle, &ids)
                .await
                .map_err(|error| error.detail())
        }
        "send" => {
            let message = message.ok_or("message is required to send")?;
            rest.e2e_send(&network, message)
                .await
                .map_err(|error| error.detail())
        }
        "drop" => rest
            .e2e_keys_drop(&network)
            .await
            .map_err(|error| error.detail()),
        other => Err(format!(
            "unknown e2e kind `{other}`: devices, register, remove, list, list_put, inbox, ack, send or drop"
        )),
    }
}



/// The installation's preferences, on the disk instead of in `localStorage`.
///
/// `read` answers the whole document; `merge` applies a patch (`null` deletes a key) and
/// answers the document after it; `replace` is the migration path and nothing else. The
/// values stay **text** end to end: a width written as `"04"` must not come back as `4`.
#[tauri::command(rename_all = "snake_case")]
async fn local_prefs(kind: String, entries: Option<Value>) -> Result<Value, String> {
    let prefs = tazzina_core::prefs::Prefs::config()
        .ok_or("no XDG_CONFIG_HOME and no HOME: nowhere to keep the preferences")?;
    let as_value = |map: std::collections::BTreeMap<String, String>| -> Value {
        Value::Object(
            map.into_iter()
                .map(|(key, value)| (key, Value::String(value)))
                .collect(),
        )
    };
    match kind.as_str() {
        "read" => Ok(as_value(prefs.read().map_err(|error| error.to_string())?)),
        "merge" => {
            let patch = patch_of(entries)?;
            Ok(as_value(
                prefs.merge(&patch).map_err(|error| error.to_string())?,
            ))
        }
        "replace" => {
            let entries = entries
                .and_then(|value| value.as_object().cloned())
                .ok_or("entries are required to replace the preferences")?;
            let mut map = std::collections::BTreeMap::new();
            for (key, value) in entries {
                let text = value
                    .as_str()
                    .ok_or_else(|| format!("preference `{key}` is not text"))?;
                map.insert(key, text.to_string());
            }
            prefs.replace(&map).map_err(|error| error.to_string())?;
            Ok(as_value(map))
        }
        other => Err(format!("unknown prefs kind `{other}`: read, merge or replace")),
    }
}

/// A preferences patch, as the UI holds it: a string sets a key and `null` removes it.
fn patch_of(entries: Option<Value>) -> Result<std::collections::BTreeMap<String, Option<String>>, String> {
    let entries = entries
        .and_then(|value| value.as_object().cloned())
        .ok_or("entries are required to merge the preferences")?;
    let mut patch = std::collections::BTreeMap::new();
    for (key, value) in entries {
        match value {
            Value::Null => {
                patch.insert(key, None);
            }
            Value::String(text) => {
                patch.insert(key, Some(text));
            }
            other => return Err(format!("preference `{key}` is not text: {other}")),
        }
    }
    Ok(patch)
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
    profile: String,
    frames: Vec<Value>,
) -> Result<Value, String> {
    let rest = client(&server)?.with_token(token);
    let (mut engine, store) =
        tazzina_core::e2e_engine::Engine::open(&profile).map_err(|error| error.to_string())?;
    let inbound: Vec<tazzina_core::e2e_engine::Inbound> = frames
        .iter()
        .filter_map(tazzina_core::e2e_engine::Inbound::from_value)
        .collect();
    let pass = engine.pass(&inbound);
    let did = engine.device.did.clone();
    if !pass.acks.is_empty() {
        if let Err(error) = rest.e2e_inbox_ack(&network, &did, &pass.acks).await {
            // A failed ack loses nothing but a second read: the rows are still queued,
            // and the next pass acks them again. Worth saying, not worth failing over.
            eprintln!("ack refused ({:?}): {error}", pass.acks);
        }
    }
    for refusal in &pass.refusals {
        let body = serde_json::json!({
            "target": refusal.target,
            "verb": refusal.verb.as_str(),
            "from": did,
            "to": "*",
            "payload": refusal.payload,
        });
        if let Err(error) = rest.e2e_send(&network, body).await {
            eprintln!("nack refused for {}: {error}", refusal.target);
        }
    }
    engine
        .save(&store, &profile)
        .map_err(|error| error.to_string())?;
    serde_json::to_value(&pass).map_err(|error| error.to_string())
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
    label: Option<String>,
    endpoint: Option<String>,
    p256dh: Option<String>,
    auth: Option<String>,
    provider: Option<String>,
    supersedes: Option<String>,
) -> Result<Value, String> {
    if kind == "vapid" {
        let rest = client(&server)?;
        let key = rest.vapid_public_key().await.map_err(|error| error.detail())?;
        return serde_json::to_value(key).map_err(|error| error.to_string());
    }
    let rest = client(&server)?.with_token(token.unwrap_or_default());
    match kind.as_str() {
        "list" => {
            let roster = rest.push_devices().await.map_err(|error| error.detail())?;
            serde_json::to_value(roster).map_err(|error| error.to_string())
        }
        "register" => {
            let endpoint = endpoint.ok_or("endpoint is required to register a device")?;
            let p256dh = p256dh.ok_or("p256dh is required to register a device")?;
            let auth = auth.ok_or("auth is required to register a device")?;
            let created = rest
                .push_subscription_add(
                    &endpoint,
                    &p256dh,
                    &auth,
                    provider.as_deref(),
                    supersedes.as_deref(),
                )
                .await
                .map_err(|error| error.detail())?;
            serde_json::to_value(created).map_err(|error| error.to_string())
        }
        "rename" => {
            let handle = id.as_deref().ok_or("id is required to rename a device")?;
            rest.push_device_rename(handle, label.as_deref())
                .await
                .map_err(|error| error.detail())
        }
        "remove" => {
            let handle = id.as_deref().ok_or("id is required to forget a device")?;
            rest.push_device_remove(handle)
                .await
                .map_err(|error| error.detail())
        }
        other => Err(format!(
            "unknown push kind `{other}`: vapid, list, register, rename or remove"
        )),
    }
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
    let rest = client(&server)?.with_token(token);
    match kind.as_str() {
        "status" => {
            let state = rest
                .dcc_auto_accept(&network)
                .await
                .map_err(|error| error.detail())?;
            serde_json::to_value(state).map_err(|error| error.to_string())
        }
        "apply" => {
            let wanted = enabled.ok_or("enabled is required to apply the switch")?;
            let state = rest
                .dcc_auto_accept_set(&network, wanted)
                .await
                .map_err(|error| error.detail())?;
            serde_json::to_value(state).map_err(|error| error.to_string())
        }
        other => Err(format!(
            "unknown dcc_auto_accept kind `{other}`: status or apply"
        )),
    }
}

/// `DELETE /networks/:slug/notify/:nick`, or the bare path to clear the list.
#[tauri::command(rename_all = "snake_case")]
async fn notify_remove(
    server: String,
    token: String,
    network: String,
    nick: Option<String>,
) -> Result<Value, String> {
    let rest = client(&server)?.with_token(token);
    match nick {
        Some(nick) => rest
            .notify_remove(&network, &nick)
            .await
            .map_err(|error| error.detail()),
        None => rest
            .notify_clear(&network)
            .await
            .map_err(|error| error.detail()),
    }
}

/// `GET /me`: the badge, the per-window counters and the read cursors.
#[tauri::command(rename_all = "snake_case")]
async fn me(server: String, token: String) -> Result<Value, String> {
    let rest = client(&server)?.with_token(token);
    rest.me().await.map_err(|error| error.detail())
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
) -> Result<Value, String> {
    let rest = client(&server)?.with_token(token);
    let named = [
        before.map(Cursor::Before),
        after.map(Cursor::After),
        around.map(Cursor::Around),
        before_time.map(Cursor::BeforeTime),
        after_time.map(Cursor::AfterTime),
        around_time.map(Cursor::AroundTime),
    ];
    let mut chosen = named.iter().flatten().copied();
    let cursor = match (chosen.next(), chosen.next()) {
        (None, _) => None,
        (Some(cursor), None) => Some(cursor),
        // The server treats the six as one exclusion and answers 400; refusing
        // here keeps the mistake at the caller's door instead of a round trip.
        (Some(_), Some(_)) => {
            return Err("one cursor at a time (before, after, around, before_time, \
                 after_time, around_time)"
                .into())
        }
    };
    let rows = rest
        .history(
            &network,
            &channel,
            tazzina_core::rest::Page { cursor, limit },
        )
        .await
        .map_err(|error| error.detail())?;
    Ok(json!(rows))
}

/// `DELETE /auth/logout` — revoke the session and close the socket.
///
/// 204 with no body, so the command answers `{ok: true}` of its own making
/// rather than decoding nothing. The upstream IRC link stays up for a registered
/// subject: that is «Esci», not «quit».
#[tauri::command(rename_all = "snake_case")]
async fn logout(server: String, token: String) -> Result<Value, String> {
    let rest = client(&server)?.with_token(token);
    rest.logout().await.map_err(|error| error.detail())?;
    Ok(json!({ "ok": true }))
}

/// `GET …/peer_avatar/:slug` — a peer's cached avatar, bytes and all.
///
/// The route comes from the wire (`avatar_url`), so it is passed through
/// untouched: it names the network **id**, a spelling this shell does not
/// otherwise use and must not invent.
#[tauri::command(rename_all = "snake_case")]
async fn peer_avatar(server: String, token: String, route: String) -> Result<Value, String> {
    let rest = client(&server)?.with_token(token);
    let avatar = rest
        .peer_avatar(&route)
        .await
        .map_err(|error| error.detail())?;
    Ok(json!(avatar))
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
    let rest = client(&server)?.with_token(token);
    let counted = rest
        .message_count(&network, &channel, after, cap)
        .await
        .map_err(|error| error.detail())?;
    Ok(json!(counted))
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
    let rest = client(&server)?.with_token(token);
    rest.read_cursor(&network, &channel, message_id)
        .await
        .map_err(|error| error.detail())
}

/// The session's socket, as seen by the webview: one at a time, because one
/// webview is one account.
/// What the webview can ask the socket to do: push a verb, or subscribe to a
/// window it just learned about.
enum Outgoing {
    Verb(command::Command),
    Open { network: String, window: String },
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

/// One frame as the line the reducer reads.
///
/// A reply is passed as it came — it answers a `ref` the caller is waiting on, and
/// its `window_counts` snapshot is read where the subscription was made. Everything
/// else is folded here, by the session, and the webview receives the **answer**:
/// a frame and its fold both travelling would double every count.
fn folded_line(live: &mut tazzina_core::live::Live, frame: Frame) -> String {
    if frame.reply().is_some() {
        return frame_line(frame);
    }
    let applied = live.apply(&frame.topic, &frame.payload);
    json!({
        "type": "applied",
        "topic": frame.topic,
        "event": frame.event,
        "applied": applied,
    })
    .to_string()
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
    mut upstream: ws::Sink,
    mut frames: ws::Stream,
    commands: &mut mpsc::Receiver<Outgoing>,
    on_line: &Channel<String>,
) -> Ended {
    let mut next_ref = 1usize;
    // What is drawn, and what the relay must therefore subscribe: the join list comes
    // from `core::live`, so the desktop shell and the dev relay cannot drift apart on
    // which windows a connection needs.
    let mut live = tazzina_core::live::Live::new(user);
    live.set_networks(
        boot.networks
            .iter()
            .map(|network| (network.id, network.slug.clone()))
            .collect(),
    );
    let joins = live.hello(&tazzina_core::live::windows_of(boot));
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
                let mut lines = vec![folded_line(&mut live, frame)];
                // One crossing per wakeup, not one per frame: a replay can
                // hold hundreds of rows that all arrived while the reader was
                // not looking, and each of them used to cost the webview a
                // wake and a `JSON.parse`. Only frames already sitting in the
                // socket's buffer are taken — the zero timeout never waits, so
                // a lone row still travels alone and nothing gains latency.
                while lines.len() < BATCH_LIMIT {
                    match tokio::time::timeout(Duration::ZERO, ws::next_frame(&mut frames)).await {
                        Ok(Some(Ok(frame))) => lines.push(folded_line(&mut live, frame)),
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
                        // The session decides whether this topic is new at all: asking
                        // twice is a join the server counts and a replay it sends again.
                        live.subscribe(&network, &window);
                        let owed = live.drain_topics();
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
) {
    let mut socket = Some(first);
    let mut attempt = 0u32;
    let mut opened = false;

    loop {
        if let Some((upstream, frames)) = socket.take() {
            // The first open is the door's own session; every later one is a
            // socket that came back, and the only line that says so.
            if opened && on_line.send(json!({ "type": "reopened" }).to_string()).is_err() {
                return;
            }
            opened = true;
            connected.store(true, Ordering::Relaxed);
            let ended = relay(&user, &boot, upstream, frames, &mut commands, &on_line).await;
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
    let rest = client(&server)?.with_token(token);
    // One `Value` rather than seven parameters: the fields differ per kind, and a
    // signature that lists all of them says nothing about which kind wants which.
    let args = args.unwrap_or_else(|| json!({}));
    let text = |key: &str| args.get(key).and_then(Value::as_str).map(str::to_string);
    match kind.as_str() {
        "totp_status" => rest.me_totp().await.map_err(|error| error.detail()),
        "totp_enroll" => rest
            .totp_enroll(&text("password").ok_or("arming a factor needs the account password")?)
            .await
            .map_err(|error| error.detail()),
        "totp_confirm" => rest
            .totp_confirm(
                &text("enrollment_token").ok_or("confirming needs the enrolment token")?,
                &text("code").ok_or("confirming needs the six-digit code")?,
            )
            .await
            .map_err(|error| error.detail()),
        "totp_disable" => rest
            .totp_disable(&text("password").ok_or("disarming needs the account password")?)
            .await
            .map_err(|error| error.detail()),
        "client_tokens" => rest.client_tokens().await.map_err(|error| error.detail()),
        "client_token_create" => rest
            .client_token_create(
                &text("label").ok_or("minting a token needs a label")?,
                &text("password").ok_or("minting a token needs the account password")?,
            )
            .await
            .map_err(|error| error.detail()),
        "client_token_delete" => rest
            .client_token_delete(&text("handle").ok_or("revoking needs a handle")?)
            .await
            .map(|()| json!({ "ok": true }))
            .map_err(|error| error.detail()),
        "share_token" => rest.share_token_mint().await.map_err(|error| error.detail()),
        other => Err(format!("kind sconosciuto: {other}")),
    }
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
        .manage(TrayRows::default())
        .setup(|app| {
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
            message_count,
            peer_avatar,
            logout,
            join,
            part,
            invite_decline,
            upload,
            upload_encrypted,
            theme,
            e2e_requests,
            e2e_engine,
            local_prefs,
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
            network,
            networks,
            avatar,
            server_pass,
            nick,
            open,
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

fn client(server: &str) -> Result<Rest, String> {
    let base = Url::parse(server.trim()).map_err(|error| format!("indirizzo non valido: {error}"))?;
    // One installation id for the whole app run: a TOTP challenge is bound to
    // the client id that asked for it, and a fresh id per command would make
    // `totp_verify` answer a challenge issued to another id.
    Rest::new(base)
        .map(|rest| rest.with_client_id(tazzina_core::rest::installation_id()))
        .map_err(|error| error.detail())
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
        assert_eq!(commands.len(), 62, "the handler list changed size");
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
