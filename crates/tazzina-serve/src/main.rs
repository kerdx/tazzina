//! `tazzina-serve` — the development shell.
//!
//! Two jobs, both temporary by design:
//!
//! 1. serve the built UI (`ui/dist`) on localhost;
//! 2. be the browser's network stack, because grappa sends **no CORS
//!    headers** — a `fetch` from an arbitrary origin is refused, and rightly
//!    so. In the packaged app this role belongs to `src-tauri`: same three
//!    calls, invoked in-process. Here they are HTTP endpoints so the design can
//!    be looked at, against a real server, before WebKit is installed.
//!
//! Loopback only: this is not a proxy to ship.

use std::net::SocketAddr;
use std::path::PathBuf;

use anyhow::Result;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::Query;
use axum::routing::{get, post};
use axum::{Json, Router};
use clap::Parser;
use futures_util::StreamExt;
use serde::Deserialize;
use serde_json::{json, Value};
use tazzina_core::command as verb;
use tazzina_core::phoenix::Frame;
use tazzina_core::rest::{
    Cursor,
    ConnectionState, IdentityChange, Login, LoginStep, ProfileChange, Rest, RestError,
};
use tazzina_core::wire::{Boot, Subject};
use tower_http::cors::CorsLayer;
use tazzina_core::event;
use tazzina_core::userhost;
use tazzina_core::watchlist;
use tazzina_core::ws::{self, Connect};
use tower_http::services::{ServeDir, ServeFile};
use url::Url;

#[derive(Parser)]
#[command(name = "tazzina-serve", about = "dev shell: UI + grappa on localhost")]
struct Cli {
    /// Where to listen. Loopback by default; this proxy has no auth of its own.
    #[arg(long, default_value = "127.0.0.1:4173")]
    addr: SocketAddr,
    /// The built UI to serve.
    #[arg(long, default_value = "ui/dist")]
    ui: PathBuf,
}

#[derive(Deserialize)]
struct ProbeArgs {
    server: String,
}

#[derive(Deserialize)]
struct LoginArgs {
    server: String,
    identifier: String,
    password: String,
}

#[derive(Deserialize)]
struct BootArgs {
    server: String,
    token: String,
}

#[derive(Deserialize)]
struct SendArgs {
    server: String,
    token: String,
    network: String,
    channel: String,
    body: String,
}

#[derive(Deserialize)]
struct NotifyArgs {
    title: String,
    body: String,
}

#[derive(Deserialize)]
struct NoticeArgs {
    server: String,
    token: String,
    network: String,
    channel: String,
    target: String,
    body: String,
}

#[derive(Deserialize)]
struct MembersArgs {
    server: String,
    token: String,
    network: String,
    channel: String,
}

#[derive(Deserialize)]
struct MeArgs {
    server: String,
    token: String,
}

#[derive(Deserialize)]
struct HistoryArgs {
    server: String,
    token: String,
    network: String,
    channel: String,
    /// The six cursors, exactly as `Page` spells them: one at a time, and two
    /// together is a 400 here rather than a reply the server would refuse.
    before: Option<i64>,
    after: Option<i64>,
    around: Option<i64>,
    before_time: Option<i64>,
    after_time: Option<i64>,
    around_time: Option<i64>,
    limit: Option<u32>,
}

/// `DELETE /auth/logout`: address and bearer, nothing else.
#[derive(Deserialize)]
struct LogoutArgs {
    server: String,
    token: String,
}

/// `GET …/peer_avatar/:slug`: the one argument is the route the wire carried.
#[derive(Deserialize)]
struct PeerAvatarArgs {
    server: String,
    token: String,
    route: String,
}

/// `GET …/messages/count` (§5e): the anchor is required, the cap optional.
#[derive(Deserialize)]
struct MessageCountArgs {
    server: String,
    token: String,
    network: String,
    channel: String,
    after: i64,
    cap: Option<u32>,
}

/// The one cursor six optional arguments name, or a 400 when they name two.
///
/// The server treats the six as a single mutually exclusive set, so this is the
/// boundary where that rule is enforced — for the same reason the controller
/// refuses an unparseable `limit`: a client bug answered with a page would be
/// indistinguishable from a client intent.
fn cursor_of(
    before: Option<i64>,
    after: Option<i64>,
    around: Option<i64>,
    before_time: Option<i64>,
    after_time: Option<i64>,
    around_time: Option<i64>,
) -> Result<Option<Cursor>, Failure> {
    let named = [
        before.map(Cursor::Before),
        after.map(Cursor::After),
        around.map(Cursor::Around),
        before_time.map(Cursor::BeforeTime),
        after_time.map(Cursor::AfterTime),
        around_time.map(Cursor::AroundTime),
    ];
    let mut chosen = named.iter().flatten().copied();
    match (chosen.next(), chosen.next()) {
        (None, _) => Ok(None),
        (Some(cursor), None) => Ok(Some(cursor)),
        (Some(_), Some(_)) => Err(Failure::blunt(
            "one cursor at a time: before, after, around, before_time, after_time, around_time"
                .into(),
        )),
    }
}

#[derive(Deserialize)]
struct JoinArgs {
    server: String,
    token: String,
    network: String,
    channel: String,
    key: Option<String>,
}

#[derive(Deserialize)]
struct PartArgs {
    server: String,
    token: String,
    network: String,
    channel: String,
    reason: Option<String>,
}

#[derive(Deserialize)]
struct UploadArgs {
    server: String,
    token: String,
    filename: String,
    mime: Option<String>,
    data_b64: String,
    expire: Option<u64>,
}

#[derive(Deserialize)]
struct UploadEncryptedArgs {
    server: String,
    token: String,
    filename: String,
    data_b64: String,
    expire: Option<u64>,
}

#[derive(Deserialize)]
struct ThemeArgs {
    /// The theme a `copy`, `publish`, `unpublish` or `delete` acts on.
    #[serde(default)]
    id: Option<i64>,
    server: String,
    token: String,
    /// `list`, `active` or `apply`.
    kind: String,
    /// The light slot's id, for `apply` (the controller requires it).
    #[serde(default)]
    light: Option<i64>,
    #[serde(default)]
    dark: Option<i64>,
    /// `create`/`update`: the theme's name, and the whole token payload the server
    /// sanitises (27 colours, a family, a background).
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    payload: Option<Value>,
    /// `background_url`: the address the server fetches and re-hosts.
    #[serde(default)]
    url: Option<String>,
    /// `background_file`: the image the server re-hosts, base64 like every upload.
    #[serde(default)]
    filename: Option<String>,
    #[serde(default)]
    mime: Option<String>,
    #[serde(default)]
    data_b64: Option<String>,
}

#[derive(Deserialize)]
struct WatchArgs {
    server: String,
    token: String,
    network: String,
}

#[derive(Deserialize)]
struct NotifyAddArgs {
    server: String,
    token: String,
    network: String,
    nicks: Vec<String>,
}

#[derive(Deserialize)]
struct NotifyRemoveArgs {
    server: String,
    token: String,
    network: String,
    nick: String,
}

/// One ignore entry. `watching` is the same word the watch list uses for
/// "remove": one control, one verb, whichever list it edits.
#[derive(Deserialize)]
struct IgnoreArgs {
    server: String,
    token: String,
    network: String,
    mask: String,
    #[serde(default)]
    text_pattern: Option<String>,
    #[serde(default)]
    watching: bool,
}

/// `GET /me/settings/aliases` and the `PUT` beside it: the identity's command
/// aliases. The body is wrapped under `aliases` — an empty map is a real
/// «cancellali tutti», not the absence of a request.
async fn aliases(Json(args): Json<AliasArgs>) -> Result<Json<Value>, Failure> {
    let rest = client(&args.server)?.with_token(args.token);
    let reply = match args.aliases {
        Some(aliases) => rest.aliases_save(aliases).await,
        None => rest.aliases().await,
    }
    .map_err(Failure::rest)?;
    Ok(Json(
        serde_json::to_value(reply).map_err(|error| Failure::blunt(error.to_string()))?,
    ))
}

/// The three per-identity switches of `/me/settings/*` a client can act on: the
/// upload TTL, the pre-upload confirm, and the peer-profile opt-in.
///
/// One door with a `kind`, like the network's own writes, because they are one
/// family of small typed settings. The read/write split follows the body: for the
/// two booleans an absent key **reads** and a present one writes; for the TTL an
/// absent key reads, `null` clears back to the host's default and a number pins
/// it — which is why that field is a raw `Value` here and not an `Option<u32>`:
/// «absent» and «null» are different requests.
async fn prefs(Json(args): Json<PrefsArgs>) -> Result<Json<Value>, Failure> {
    let rest = client(&args.server)?.with_token(args.token);
    // Each arm answers its own typed struct, so each one is serialised where it
    // is produced: one `Value` at the end, and no arm has to know the others.
    let reply = match args.kind.as_str() {
        "ttl" => {
            let answer = match args.upload_ttl_seconds {
                None => rest.upload_ttl().await,
                Some(Value::Null) => rest.upload_ttl_set(None).await,
                Some(value) => {
                    let seconds = value
                        .as_u64()
                        .and_then(|count| u32::try_from(count).ok())
                        .ok_or_else(|| {
                            Failure::blunt("upload_ttl_seconds is a positive integer or null".into())
                        })?;
                    rest.upload_ttl_set(Some(seconds)).await
                }
            }
            .map_err(Failure::rest)?;
            serde_json::to_value(answer)
        }
        "peer_profiles" => {
            let answer = match args.show_peer_profiles {
                None => rest.peer_profiles().await,
                Some(enabled) => rest.peer_profiles_set(enabled).await,
            }
            .map_err(Failure::rest)?;
            serde_json::to_value(answer)
        }
        "upload_confirm" => {
            let answer = match args.upload_confirm_enabled {
                None => rest.upload_confirm().await,
                Some(enabled) => rest.upload_confirm_set(enabled).await,
            }
            .map_err(Failure::rest)?;
            serde_json::to_value(answer)
        }
        "display_prefs" => {
            let answer = match &args.display_prefs {
                None => rest.display_prefs().await,
                Some(prefs) => rest.display_prefs_set(prefs).await,
            }
            .map_err(Failure::rest)?;
            serde_json::to_value(answer)
        }
        // The six per-key doors of `/me/settings/*` that answer
        // `{<field>: value}`: one arm, because the shape is the same and only the
        // path/field spelling differs (`rest::Setting` carries both).
        "setting" => {
            let name = args
                .setting
                .as_deref()
                .ok_or_else(|| Failure::blunt("a setting needs a `setting` name".into()))?;
            let which = tazzina_core::rest::Setting::from_name(name).ok_or_else(|| {
                Failure::blunt(format!(
                    "unknown setting `{name}`: ban_mask_form, auto_away_debounce, auto_away_reason, \
                     away_nick_suffix, quit_part_reason or notification_prefs"
                ))
            })?;
            let answer = match args.value {
                None => rest.setting(which).await,
                Some(value) => rest.setting_set(which, value).await,
            }
            .map_err(Failure::rest)?;
            Ok(answer)
        }
        // `POST /me/settings/command-counts` — a different verb and a different
        // answer (`{command_counts: {verb: n}}`), so a different arm.
        "command_count" => {
            let verb = args
                .verb
                .as_deref()
                .ok_or_else(|| Failure::blunt("a command_count needs a `verb`".into()))?;
            let answer = rest.command_count(verb).await.map_err(Failure::rest)?;
            Ok(answer)
        }
        other => {
            return Err(Failure::blunt(format!(
                "unknown prefs kind `{other}`: ttl, peer_profiles, upload_confirm, display_prefs, setting or command_count"
            )))
        }
    }
    .map_err(|error| Failure::blunt(error.to_string()))?;
    Ok(Json(reply))
}

#[derive(Deserialize)]
struct CredentialsArgs {
    server: String,
    token: String,
    /// `totp_status`, `totp_enroll`, `totp_confirm`, `totp_disable`,
    /// `client_tokens`, `client_token_create`, `client_token_delete`, `share_token`.
    kind: String,
    /// The fields each kind wants, in one bag — the shape `api.ts` sends.
    #[serde(default)]
    args: Option<Value>,
}

/// The account's own credential surfaces, one door.
///
/// Every kind here needs a **session** bearer: a per-client token answers `403
/// client_token_scope`, which the pane says once rather than per row. Nothing is
/// stored on this side, and the two secrets the server shows once — a minted
/// token, a recovery-code list — travel straight back to the browser.
async fn credentials(Json(args): Json<CredentialsArgs>) -> Result<Json<Value>, Failure> {
    let rest = client(&args.server)?.with_token(args.token);
    let bag = args.args.unwrap_or_else(|| json!({}));
    let text = |key: &str| bag.get(key).and_then(Value::as_str).unwrap_or("").to_string();
    let asked = |key: &str| {
        let value = text(key);
        if value.is_empty() {
            Err(Failure::blunt(format!("`{}` manca", key)))
        } else {
            Ok(value)
        }
    };
    let reply = match args.kind.as_str() {
        "totp_status" => rest.me_totp().await.map_err(Failure::rest)?,
        "totp_enroll" => rest
            .totp_enroll(&asked("password")?)
            .await
            .map_err(Failure::rest)?,
        "totp_confirm" => rest
            .totp_confirm(&asked("enrollment_token")?, &asked("code")?)
            .await
            .map_err(Failure::rest)?,
        "totp_disable" => rest
            .totp_disable(&asked("password")?)
            .await
            .map_err(Failure::rest)?,
        "client_tokens" => rest.client_tokens().await.map_err(Failure::rest)?,
        "client_token_create" => rest
            .client_token_create(&asked("label")?, &asked("password")?)
            .await
            .map_err(Failure::rest)?,
        "client_token_delete" => {
            rest.client_token_delete(&asked("handle")?)
                .await
                .map_err(Failure::rest)?;
            json!({ "ok": true })
        }
        "share_token" => rest.share_token_mint().await.map_err(Failure::rest)?,
        other => return Err(Failure::blunt(format!("kind sconosciuto: {other}"))),
    };
    Ok(Json(reply))
}

#[derive(Deserialize)]
struct PrefsArgs {
    server: String,
    token: String,
    /// `ttl`, `peer_profiles` or `upload_confirm`.
    kind: String,
    /// Absent reads; `null` clears to the host's default; a number pins it.
    #[serde(default)]
    upload_ttl_seconds: Option<Value>,
    #[serde(default)]
    show_peer_profiles: Option<bool>,
    #[serde(default)]
    upload_confirm_enabled: Option<bool>,
    /// The whole display map: absent reads, present replaces it (full-map PUT).
    #[serde(default)]
    display_prefs: Option<tazzina_core::rest::DisplayPrefs>,
    /// `kind: "setting"` — which per-key setting of `/me/settings/*`.
    #[serde(default)]
    setting: Option<String>,
    /// The value to write; absent reads. `null` is a real value at some keys.
    #[serde(default)]
    value: Option<Value>,
    /// `kind: "command_count"` — the verb whose use is being counted.
    #[serde(default)]
    verb: Option<String>,
}

/// `GET /networks` — the rows the settings screen opens on: identity, profile,
/// keepnick and connection state of every network this subject holds.
async fn networks(Json(args): Json<NetworksArgs>) -> Result<Json<Value>, Failure> {
    let rest = client(&args.server)?.with_token(args.token);
    let rows = rest.networks().await.map_err(Failure::rest)?;
    Ok(Json(
        serde_json::to_value(rows).map_err(|error| Failure::blunt(error.to_string()))?,
    ))
}

#[derive(Deserialize)]
struct NetworksArgs {
    server: String,
    token: String,
}

/// `GET /networks/:slug/server_pass` and the `PUT` beside it: the registration
/// secret, as the wire reports it — **set-ness only**, never the value.
///
/// Absent `server_pass` is the read; `""` clears it; a value sets it. It is not
/// on the `network` door because that door answers a credential and this one
/// answers a boolean, and one door with two answer shapes is a door a caller has
/// to guess about.
async fn server_pass(Json(args): Json<ServerPassArgs>) -> Result<Json<Value>, Failure> {
    let rest = client(&args.server)?.with_token(args.token);
    let reply = match args.server_pass {
        Some(secret) => rest.server_pass_set(&args.network, &secret).await,
        None => rest.server_pass(&args.network).await,
    }
    .map_err(Failure::rest)?;
    Ok(Json(
        serde_json::to_value(reply).map_err(|error| Failure::blunt(error.to_string()))?,
    ))
}

#[derive(Deserialize)]
struct ServerPassArgs {
    server: String,
    token: String,
    network: String,
    /// Absent reads the set-ness; `""` clears; a value sets.
    #[serde(default)]
    server_pass: Option<String>,
}

/// `POST /networks/:slug/nick` — rename the **session**, not the credential.
///
/// Its own door because the answer is `{ok: true}` and not a credential: the
/// ircd decides, and the confirmation arrives later as the `nick_change` event.
/// The settings pane's other nick write (`PATCH …/identity`) stores a nick and
/// reconnects; this one changes the nick in use and reconnects nothing.
async fn nick(Json(args): Json<NickArgs>) -> Result<Json<Value>, Failure> {
    let rest = client(&args.server)?.with_token(args.token);
    let reply = rest
        .nick_set(&args.network, &args.nick)
        .await
        .map_err(Failure::rest)?;
    Ok(Json(reply))
}

#[derive(Deserialize)]
struct NickArgs {
    server: String,
    token: String,
    network: String,
    nick: String,
}

/// `PUT /networks/:slug/avatar` (multipart `file`) and the `DELETE` beside it.
///
/// The bytes travel as base64 so both shells share one shape: the browser reads
/// the file it picked, the desktop reads the one the OS dialog handed it, and
/// neither has to build a multipart body in a webview. `mime` is required on a
/// PUT because grappa accepts only an image there, and an invented one would be a
/// 415 the reader could not explain.
async fn avatar(Json(args): Json<AvatarArgs>) -> Result<Json<Value>, Failure> {
    let rest = client(&args.server)?.with_token(args.token);
    let reply = match (args.data, args.mime) {
        (Some(data), Some(mime)) => {
            let filename = args.filename.unwrap_or_else(|| "avatar".to_string());
            rest.avatar_put(&args.network, &filename, &mime, &data).await
        }
        (None, None) => rest.avatar_delete(&args.network).await,
        _ => {
            return Err(Failure::blunt(
                "an avatar PUT needs both `data` and `mime`, a DELETE needs neither".into(),
            ))
        }
    }
    .map_err(Failure::rest)?;
    Ok(Json(
        serde_json::to_value(reply).map_err(|error| Failure::blunt(error.to_string()))?,
    ))
}

#[derive(Deserialize)]
struct AvatarArgs {
    server: String,
    token: String,
    network: String,
    /// The bytes, base64: `None` means this is the DELETE.
    data: Option<String>,
    mime: Option<String>,
    filename: Option<String>,
}

/// One door for the network's settings writes, because they are one family:
/// park/connect (`PATCH /networks/:slug`), identity, profile, keepnick. The
/// `kind` says which body is meant, and every answer is the credential the
/// server saved — the row `/boot` is built from, not this client's guess.
async fn network(Json(args): Json<NetworkArgs>) -> Result<Json<Value>, Failure> {
    let rest = client(&args.server)?.with_token(args.token);
    let reply = match args.kind.as_str() {
        "state" => {
            let state = match args.connection_state.as_deref() {
                Some("parked") => ConnectionState::Parked,
                Some("connected") => ConnectionState::Connected,
                _ => {
                    return Err(Failure::blunt(
                        "connection_state must be connected or parked".into(),
                    ))
                }
            };
            rest.network_state(&args.network, state, args.reason).await
        }
        "identity" => {
            rest.network_identity(
                &args.network,
                IdentityChange {
                    nick: args.nick,
                    ident: args.ident,
                    realname: args.realname,
                },
            )
            .await
        }
        "profile" => {
            rest.network_profile(
                &args.network,
                ProfileChange {
                    age: args.age,
                    gender: args.gender,
                    location: args.location,
                    languages: args.languages,
                    custom: args.custom,
                },
            )
            .await
        }
        "keep_nick" => {
            let keep = args.keep_nick.ok_or_else(|| {
                Failure::blunt("keep_nick is required: silence is not «off»".into())
            })?;
            rest.network_keep_nick(&args.network, keep).await
        }
        "password" => {
            // A blank password is a 400 upstream and never «clear it»: the field
            // is write-only with no way back, so an empty one is not a request
            // this door will make.
            let password = args
                .password
                .filter(|password| !password.is_empty())
                .ok_or_else(|| {
                    Failure::blunt("password is required: a blank one is not «clear it»".into())
                })?;
            rest.password_set(&args.network, &password).await
        }
        other => {
            return Err(Failure::blunt(format!(
                "unknown network write `{other}`: state, identity, profile, keep_nick or password"
            )))
        }
    }
    .map_err(Failure::rest)?;
    Ok(Json(
        serde_json::to_value(reply).map_err(|error| Failure::blunt(error.to_string()))?,
    ))
}

#[derive(Deserialize)]
struct NetworkArgs {
    server: String,
    token: String,
    network: String,
    /// `state` | `identity` | `profile` | `keep_nick`: which write this is.
    kind: String,
    #[serde(default)]
    connection_state: Option<String>,
    #[serde(default)]
    reason: Option<String>,
    #[serde(default)]
    nick: Option<String>,
    #[serde(default)]
    ident: Option<String>,
    #[serde(default)]
    realname: Option<String>,
    #[serde(default)]
    age: Option<String>,
    #[serde(default)]
    gender: Option<String>,
    #[serde(default)]
    location: Option<String>,
    #[serde(default)]
    languages: Option<String>,
    #[serde(default)]
    custom: Option<String>,
    #[serde(default)]
    keep_nick: Option<bool>,
    /// The services password: required when `kind` is `password`, because a blank
    /// one is a 400 upstream and not a way to clear it.
    #[serde(default)]
    password: Option<String>,
}

#[derive(Deserialize)]
struct AliasArgs {
    server: String,
    token: String,
    /// Absent reads the map; present replaces it. `Some({})` clears every alias.
    #[serde(default)]
    aliases: Option<std::collections::BTreeMap<String, String>>,
}

#[derive(Deserialize)]
struct VhostArgs {
    server: String,
    token: String,
    /// Absent reads the view; present replaces the selection. `Some([])` is
    /// «nessuna» — a real choice, not the same thing as not sending the field.
    #[serde(default)]
    selection: Option<Vec<String>>,
}

#[derive(Deserialize)]
struct PerformArgs {
    server: String,
    token: String,
    network: String,
    /// Omitted means "leave the stored one alone" (leave-blank-to-keep); `""`
    /// clears it. A `null` and an absent key are the same thing on the wire, so
    /// the webview must not send an empty box it did not mean.
    #[serde(default)]
    perform_list: Option<String>,
    #[serde(default)]
    oper_pass: Option<String>,
    /// `true` when the call is a write: a read carries the network only.
    #[serde(default)]
    save: bool,
}

/// `GET /networks/:slug/perform` and `PUT …/perform` — the lines grappa runs at
/// 001, plus the oper password's set-ness (write-only: never the secret).
async fn perform(Json(args): Json<PerformArgs>) -> Result<Json<Value>, Failure> {
    let rest = client(&args.server)?.with_token(args.token);
    if !args.save {
        let reply = rest.perform(&args.network).await.map_err(Failure::rest)?;
        return Ok(Json(
            serde_json::to_value(reply).map_err(|error| Failure::blunt(error.to_string()))?,
        ));
    }
    let change = tazzina_core::rest::PerformChange {
        perform_list: args.perform_list,
        oper_pass: args.oper_pass,
    };
    let body =
        serde_json::to_value(change).map_err(|error| Failure::blunt(error.to_string()))?;
    let reply = rest
        .perform_save(&args.network, body)
        .await
        .map_err(Failure::rest)?;
    Ok(Json(
        serde_json::to_value(reply).map_err(|error| Failure::blunt(error.to_string()))?,
    ))
}

/// `GET /me/settings/vhost`, and the `PUT` beside it when `save` is set: the
/// addresses this subject may bind and the selection it stored. Not per network
/// — a vhost belongs to the identity, and grappa answers one view for all.
async fn vhost(Json(args): Json<VhostArgs>) -> Result<Json<Value>, Failure> {
    let rest = client(&args.server)?.with_token(args.token);
    let reply = match args.selection {
        Some(selection) => rest.vhost_set(selection).await,
        None => rest.vhost().await,
    }
    .map_err(Failure::rest)?;
    Ok(Json(
        serde_json::to_value(reply).map_err(|error| Failure::blunt(error.to_string()))?,
    ))
}

#[derive(Deserialize)]
struct CursorArgs {
    server: String,
    token: String,
    network: String,
    channel: String,
    message_id: i64,
}

/// The relay's handshake: the token stays on this side of the loopback, which is
/// the whole reason the webview does not open the socket itself.
#[derive(Deserialize)]
struct SocketArgs {
    server: String,
    token: String,
    user: String,
}

#[tokio::main]
async fn main() -> Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_env("TAZZINA_LOG")
                .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info")),
        )
        .init();

    let cli = Cli::parse();
    anyhow::ensure!(
        cli.ui.is_dir(),
        "no UI at {}: run `npm --prefix ui run build`",
        cli.ui.display()
    );

    let index = cli.ui.join("index.html");
    let app = Router::new()
        .route("/dev/probe", post(probe))
        .route("/dev/login", post(login))
        .route("/dev/totp_verify", post(totp_verify))
        .route("/dev/passkey_options", post(passkey_options))
        .route("/dev/passkey_verify", post(passkey_verify))
        .route("/dev/passkey_second_factor", post(passkey_second_factor))
        .route("/dev/passkey_recover", post(passkey_recover))
        .route("/dev/share_consume", post(share_consume))
        .route("/dev/session_attach", post(session_attach))
        .route("/dev/boot", post(boot))
        .route("/dev/send", post(send))
        .route("/dev/notice", post(notice))
        .route("/dev/notify", post(notify))
        .route("/dev/set_locale", post(set_locale))
        .route("/dev/members", post(members))
        .route("/dev/directory", post(directory))
        .route("/dev/directory_refresh", post(directory_refresh))
        .route("/dev/server_settings", post(server_settings))
        .route("/dev/featured", post(featured))
        .route("/dev/archive", post(archive))
        .route("/dev/archive_purge", post(archive_purge))
        .route("/dev/me", post(me))
        .route("/dev/history", post(history))
        .route("/dev/logout", post(logout))
        .route("/dev/peer_avatar", post(peer_avatar))
        .route("/dev/message_count", post(message_count))
        .route("/dev/read_cursor", post(read_cursor))
        .route("/dev/join", post(join))
        .route("/dev/part", post(part))
        .route("/dev/invite_decline", post(invite_decline))
        .route("/dev/upload", post(upload))
        .route("/dev/upload_encrypted", post(upload_encrypted))
        .route("/dev/theme", post(theme))
        .route("/dev/e2e_requests", post(e2e_requests))
        .route("/dev/notify_list", post(notify_list))
        .route("/dev/notify_add", post(notify_add))
        .route("/dev/notify_remove", post(notify_remove))
        .route("/dev/notify_clear", post(notify_clear))
        .route("/dev/ignores", post(ignores))
        .route("/dev/ignore_set", post(ignore_set))
        .route("/dev/perform", post(perform))
        .route("/dev/vhost", post(vhost))
        .route("/dev/aliases", post(aliases))
        .route("/dev/prefs", post(prefs))
        .route("/dev/local_prefs", post(local_prefs))
        .route("/dev/credentials", post(credentials))
        .route("/dev/dcc", post(dcc))
        .route("/dev/dcc_auto_accept", post(dcc_auto_accept))
        .route("/dev/push", post(push))
        .route("/dev/e2e", post(e2e))
        .route("/dev/e2e_engine", post(e2e_engine))
        .route("/dev/network", post(network))
        .route("/dev/networks", post(networks))
        .route("/dev/avatar", post(avatar))
        .route("/dev/server_pass", post(server_pass))
        .route("/dev/nick", post(nick))
        .route("/dev/socket", get(socket))
        .fallback_service(ServeDir::new(&cli.ui).not_found_service(ServeFile::new(index)))
        .layer(CorsLayer::permissive());

    let listener = tokio::net::TcpListener::bind(cli.addr).await?;
    tracing::info!("tazzina dev shell on http://{}", cli.addr);
    axum::serve(listener, app).await?;
    Ok(())
}

async fn probe(Json(args): Json<ProbeArgs>) -> Result<Json<Value>, Failure> {
    let rest = client(&args.server)?;
    let config = rest.config().await.map_err(Failure::rest)?;
    Ok(Json(json!({
        "server": config.server,
        "version": config.version,
        "protocol": config.protocol_version,
        "floor": config.min_protocol_version,
        "push": config.push_content_encoding,
    })))
}

/// The login reply as the UI reads it. The subject is re-spelled here rather
/// than serialised from the enum: a `#[serde(other)]` fallback has no JSON
/// form worth inventing.
fn login_json(reply: &Login) -> Value {
    let subject = match &reply.subject {
        Some(Subject::User { id, name }) => json!({"kind": "user", "id": id, "name": name}),
        Some(Subject::Visitor { id, registered, incognito }) => json!({
            "kind": "visitor",
            "id": id,
            "registered": registered,
            "incognito": incognito,
        }),
        _ => Value::Null,
    };
    json!({ "token": reply.token, "subject": subject })
}

async fn login(Json(args): Json<LoginArgs>) -> Result<Json<Value>, Failure> {
    let rest = client(&args.server)?;
    match rest
        .login_step(&args.identifier, &args.password)
        .await
        .map_err(Failure::rest)?
    {
        LoginStep::Done(reply) => Ok(Json(login_json(&reply))),
        // A TOTP account answers 202 with a challenge, not a refusal: the UI
        // asks for the code and calls /dev/totp_verify with this token.
        LoginStep::Totp { challenge_token } => Ok(Json(json!({ "challenge_token": challenge_token }))),
        // A passkey account answers the same 202, carrying the WebAuthn options
        // instead of a challenge token: the UI hands them to
        // `navigator.credentials.get` and posts the assertion back to
        // /dev/passkey_second_factor.
        LoginStep::Passkey { options } => Ok(Json(json!({ "passkey_options": options }))),
    }
}

#[derive(Deserialize)]
struct TotpArgs {
    server: String,
    challenge_token: String,
    code: String,
}

async fn totp_verify(Json(args): Json<TotpArgs>) -> Result<Json<Value>, Failure> {
    let rest = client(&args.server)?;
    let reply = rest
        .totp_verify(&args.challenge_token, &args.code)
        .await
        .map_err(Failure::rest)?;
    Ok(Json(login_json(&reply)))
}

#[derive(Deserialize)]
struct PasskeyIdentifierArgs {
    server: String,
    identifier: String,
}

/// `POST /auth/passkeys/options` — the WebAuthn options for a passwordless
/// account, passed through as the server wrote them (base64url strings are the
/// browser's format already).
async fn passkey_options(
    Json(args): Json<PasskeyIdentifierArgs>,
) -> Result<Json<Value>, Failure> {
    let rest = client(&args.server)?;
    let options = rest
        .passkey_options(&args.identifier)
        .await
        .map_err(Failure::rest)?;
    Ok(Json(json!({ "options": options })))
}

#[derive(Deserialize)]
struct PasskeyAssertionArgs {
    server: String,
    /// The credential as JSON, straight off the browser: this door does not
    /// look inside it, so it cannot mangle it.
    assertion: Value,
}

/// `POST /auth/passkeys/verify` — passwordless login. The answer is the login
/// envelope, through the same `login_json` as every other entrance.
async fn passkey_verify(
    Json(args): Json<PasskeyAssertionArgs>,
) -> Result<Json<Value>, Failure> {
    let rest = client(&args.server)?;
    let reply = rest
        .passkey_verify(args.assertion)
        .await
        .map_err(Failure::rest)?;
    Ok(Json(login_json(&reply)))
}

/// `POST /auth/passkeys/second-factor` — the passkey half of a two-step login.
async fn passkey_second_factor(
    Json(args): Json<PasskeyAssertionArgs>,
) -> Result<Json<Value>, Failure> {
    let rest = client(&args.server)?;
    let reply = rest
        .passkey_second_factor(args.assertion)
        .await
        .map_err(Failure::rest)?;
    Ok(Json(login_json(&reply)))
}

#[derive(Deserialize)]
struct PasskeyRecoverArgs {
    server: String,
    identifier: String,
    recovery_code: String,
}

/// `POST /auth/passkeys/recover` — a lost authenticator, replaced by a recovery
/// code. The code is spent by use; the UI says so before calling this.
async fn passkey_recover(Json(args): Json<PasskeyRecoverArgs>) -> Result<Json<Value>, Failure> {
    let rest = client(&args.server)?;
    let reply = rest
        .passkey_recover(&args.identifier, &args.recovery_code)
        .await
        .map_err(Failure::rest)?;
    Ok(Json(login_json(&reply)))
}

/// `POST /auth/share/consume` — a share link redeemed for a session.
///
/// The answer is the **login** envelope, so it goes out through the same
/// `login_json` the door's other two entrances use: a client that had to learn a
/// second shape for sharing would be learning a shape the server does not have.
/// Unauthenticated, one-shot, and the token comes from the URL's fragment — the
/// door takes it already extracted (`share.ts::tokenOfLink`).
async fn share_consume(Json(args): Json<ShareArgs>) -> Result<Json<Value>, Failure> {
    let rest = client(&args.server)?;
    let reply = rest
        .share_consume(&args.token)
        .await
        .map_err(Failure::rest)?;
    Ok(Json(login_json(&reply)))
}

#[derive(Deserialize)]
struct ShareArgs {
    server: String,
    token: String,
}

/// `POST /session/networks` — attach an additional network to this subject.
///
/// The server answers **204 with no body**, so the door answers `{"ok": true}`
/// for the UI and nothing else: the new network shows up in the next `/boot`,
/// which is what the app re-reads when this succeeds. The slug has to be on the
/// operator's self-serve allowlist, so the refusals (`403
/// network_not_visitor_enabled`, `409 already_attached`) are the ordinary answer
/// and travel as the server wrote them.
async fn session_attach(Json(args): Json<AttachArgs>) -> Result<Json<Value>, Failure> {
    let rest = client(&args.server)?.with_token(args.token);
    rest.session_attach(&args.network)
        .await
        .map_err(Failure::rest)?;
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
struct AttachArgs {
    server: String,
    token: String,
    network: String,
}

async fn boot(Json(args): Json<BootArgs>) -> Result<Json<Boot>, Failure> {
    let rest = client(&args.server)?.with_token(args.token);
    let payload = rest.boot().await.map_err(Failure::rest)?;
    Ok(Json(payload))
}

async fn send(Json(args): Json<SendArgs>) -> Result<Json<Value>, Failure> {
    let rest = client(&args.server)?.with_token(args.token);
    let row = rest
        .send_message(&args.network, &args.channel, &args.body)
        .await
        .map_err(Failure::rest)?;
    Ok(Json(json!({ "row": row })))
}

/// The tray menu's language, in a browser: there is no tray, and the route keeps
/// the two transports one shape.
async fn set_locale(Json(args): Json<Value>) -> Json<Value> {
    let _ = args;
    Json(json!({ "ok": true }))
}

/// A desktop notification, in a browser: accepted and dropped. The window that
/// has a notification centre is the Tauri one; the dev shell keeps the shape so
/// the UI has one surface either way.
async fn notify(Json(args): Json<NotifyArgs>) -> Json<Value> {
    let _ = (&args.title, &args.body);
    Json(json!({ "ok": true }))
}

/// `POST …/messages` with `notice_target`: a NOTICE, not a message.
async fn notice(Json(args): Json<NoticeArgs>) -> Result<Json<Value>, Failure> {
    let rest = client(&args.server)?.with_token(args.token);
    let row = rest
        .send_notice(&args.network, &args.channel, &args.target, &args.body)
        .await
        .map_err(Failure::rest)?;
    Ok(Json(json!({ "row": row })))
}

/// `GET /me`: the badge, the per-window counters and the read cursors.
async fn me(Json(args): Json<MeArgs>) -> Result<Json<Value>, Failure> {
    let rest = client(&args.server)?.with_token(args.token);
    let payload = rest.me().await.map_err(Failure::rest)?;
    Ok(Json(payload))
}

/// One page of scrollback, newest first.
async fn history(Json(args): Json<HistoryArgs>) -> Result<Json<Value>, Failure> {
    let rest = client(&args.server)?.with_token(args.token);
    let cursor = cursor_of(
        args.before,
        args.after,
        args.around,
        args.before_time,
        args.after_time,
        args.around_time,
    )?;
    let rows = rest
        .history(
            &args.network,
            &args.channel,
            tazzina_core::rest::Page {
                cursor,
                limit: args.limit,
            },
        )
        .await
        .map_err(Failure::rest)?;
    Ok(Json(json!(rows)))
}

/// `GET …/peer_avatar/:slug` — a peer's cached avatar, bytes and all.
///
/// The route comes from the wire (`avatar_url`), so it is passed through
/// untouched: it names the network **id**, which is a spelling this shell does
/// not otherwise use and must not invent.
async fn peer_avatar(Json(args): Json<PeerAvatarArgs>) -> Result<Json<Value>, Failure> {
    let rest = client(&args.server)?.with_token(args.token);
    let avatar = rest.peer_avatar(&args.route).await.map_err(Failure::rest)?;
    Ok(Json(json!(avatar)))
}

/// `DELETE /auth/logout` — revoke the session. 204, so there is nothing to send
/// back but «done»; an error is the only failure to report.
async fn logout(Json(args): Json<LogoutArgs>) -> Result<Json<Value>, Failure> {
    let rest = client(&args.server)?.with_token(args.token);
    rest.logout().await.map_err(Failure::rest)?;
    Ok(Json(json!({ "ok": true })))
}

/// `GET …/messages/count` (§5e): how many rows sit after an id. Without a `cap`
/// the answer carries the display split too; with one it is the threshold alone.
async fn message_count(Json(args): Json<MessageCountArgs>) -> Result<Json<Value>, Failure> {
    let rest = client(&args.server)?.with_token(args.token);
    let counted = rest
        .message_count(&args.network, &args.channel, args.after, args.cap)
        .await
        .map_err(Failure::rest)?;
    Ok(Json(json!(counted)))
}

/// `POST …/channels`: ask the bouncer to join. The answer is an acceptance; the
/// window appears when `window_pending` and `joined` arrive on the user topic.
async fn join(Json(args): Json<JoinArgs>) -> Result<Json<Value>, Failure> {
    let rest = client(&args.server)?.with_token(args.token);
    let reply = rest
        .join_channel(&args.network, &args.channel, args.key.as_deref())
        .await
        .map_err(Failure::rest)?;
    Ok(Json(reply))
}

/// `DELETE …/channels/:id` — also drops the channel from autojoin.
async fn part(Json(args): Json<PartArgs>) -> Result<Json<Value>, Failure> {
    let rest = client(&args.server)?.with_token(args.token);
    let reply = rest
        .part_channel(&args.network, &args.channel, args.reason.as_deref())
        .await
        .map_err(Failure::rest)?;
    Ok(Json(reply))
}

/// `GET …/dcc_offers`, and the two answers beside it: accept (`202`, admitted and
/// started, never arrived) and refuse (`200`, and nothing is sent to the peer).
///
/// One door with a `kind`, because the three are one subject — an offer the
/// session is holding. The list is the **cold path** and not optional: an offer is
/// announced once, PubSub does not replay, so a client that was reloading loses
/// the banner while the hold keeps running.
async fn dcc(Json(args): Json<DccArgs>) -> Result<Json<Value>, Failure> {
    let rest = client(&args.server)?.with_token(args.token.clone());
    Ok(Json(dcc_reply(&rest, &args).await?))
}

/// The three answers, each as its own `Value`: one `match`, three shapes.
async fn dcc_reply(rest: &Rest, args: &DccArgs) -> Result<Value, Failure> {
    match args.kind.as_str() {
        "list" => {
            let offers = rest
                .dcc_offers(&args.network)
                .await
                .map_err(Failure::rest)?;
            serde_json::to_value(offers).map_err(|error| Failure::blunt(error.to_string()))
        }
        "accept" => {
            let handle = args
                .offer_id
                .as_deref()
                .ok_or_else(|| Failure::blunt("offer_id is required to accept an offer".into()))?;
            rest.dcc_accept(&args.network, handle)
                .await
                .map_err(Failure::rest)
        }
        "refuse" => {
            let handle = args
                .offer_id
                .as_deref()
                .ok_or_else(|| Failure::blunt("offer_id is required to refuse an offer".into()))?;
            rest.dcc_refuse(&args.network, handle)
                .await
                .map_err(Failure::rest)
        }
        other => Err(Failure::blunt(format!(
            "unknown dcc kind `{other}`: list, accept or refuse"
        ))),
    }
}

/// `GET`/`PUT …/dcc-auto-accept` — the per-network opt-in of §4c.
///
/// `status` reads it, `apply` writes `enabled` and answers the stored value. The
/// door carries both because the switch is one subject, and because a CLI that
/// could only set it would have no way to say what the box holds today.
async fn dcc_auto_accept(Json(args): Json<AutoAcceptArgs>) -> Result<Json<Value>, Failure> {
    let rest = client(&args.server)?.with_token(args.token);
    match args.kind.as_str() {
        "status" => {
            let state = rest
                .dcc_auto_accept(&args.network)
                .await
                .map_err(Failure::rest)?;
            let value = serde_json::to_value(state)
                .map_err(|error| Failure::blunt(error.to_string()))?;
            Ok(Json(value))
        }
        "apply" => {
            let enabled = args
                .enabled
                .ok_or_else(|| Failure::blunt("enabled is required to apply the switch".into()))?;
            let state = rest
                .dcc_auto_accept_set(&args.network, enabled)
                .await
                .map_err(Failure::rest)?;
            let value = serde_json::to_value(state)
                .map_err(|error| Failure::blunt(error.to_string()))?;
            Ok(Json(value))
        }
        other => Err(Failure::blunt(format!(
            "unknown dcc_auto_accept kind `{other}`: status or apply"
        ))),
    }
}

/// The E2E identity surface (`docs/E2E_PROTOCOL.md` §3): the devices grappa holds
/// for this account on one network, their registration, the signed list, the inbox
/// and the drop.
///
/// One door with a `kind`, because the seven are one subject — one identity per
/// network. Nothing here seals or opens a message: the Olm half is vodozemac and
/// lives in the client's own engine, not in a REST door.
async fn e2e(Json(args): Json<E2eArgs>) -> Result<Json<Value>, Failure> {
    let rest = client(&args.server)?.with_token(args.token);
    match args.kind.as_str() {
        "devices" => {
            let devices = rest.e2e_devices(&args.network).await.map_err(Failure::rest)?;
            let value =
                serde_json::to_value(devices).map_err(|error| Failure::blunt(error.to_string()))?;
            Ok(Json(value))
        }
        "register" => {
            let block = args
                .block
                .ok_or_else(|| Failure::blunt("block is required to register a device".into()))?;
            let reply = rest
                .e2e_device_add(&args.network, block)
                .await
                .map_err(Failure::rest)?;
            Ok(Json(reply))
        }
        "remove" => {
            let did = args
                .did
                .as_deref()
                .ok_or_else(|| Failure::blunt("did is required to remove a device".into()))?;
            let reply = rest
                .e2e_device_remove(&args.network, did)
                .await
                .map_err(Failure::rest)?;
            Ok(Json(reply))
        }
        "list" => {
            let reply = rest.e2e_list(&args.network).await.map_err(Failure::rest)?;
            Ok(Json(reply))
        }
        "list_put" => {
            let list = args
                .list
                .ok_or_else(|| Failure::blunt("list is required to put a list".into()))?;
            let reply = rest
                .e2e_list_put(&args.network, list)
                .await
                .map_err(Failure::rest)?;
            Ok(Json(reply))
        }
        "inbox" => {
            let did = args
                .did
                .as_deref()
                .ok_or_else(|| Failure::blunt("did is required to read an inbox".into()))?;
            let inbox = rest
                .e2e_inbox(&args.network, did, args.after)
                .await
                .map_err(Failure::rest)?;
            let value =
                serde_json::to_value(inbox).map_err(|error| Failure::blunt(error.to_string()))?;
            Ok(Json(value))
        }
        "ack" => {
            let did = args
                .did
                .as_deref()
                .ok_or_else(|| Failure::blunt("did is required to ack an inbox".into()))?;
            let ids = args
                .ids
                .ok_or_else(|| Failure::blunt("ids is required to ack an inbox".into()))?;
            let reply = rest
                .e2e_inbox_ack(&args.network, did, &ids)
                .await
                .map_err(Failure::rest)?;
            Ok(Json(reply))
        }
        "send" => {
            let body = args
                .message
                .ok_or_else(|| Failure::blunt("message is required to send".into()))?;
            let reply = rest
                .e2e_send(&args.network, body)
                .await
                .map_err(Failure::rest)?;
            Ok(Json(reply))
        }
        "drop" => {
            let reply = rest.e2e_keys_drop(&args.network).await.map_err(Failure::rest)?;
            Ok(Json(reply))
        }
        other => Err(Failure::blunt(format!(
            "unknown e2e kind `{other}`: devices, register, remove, list, list_put, inbox, ack, send or drop"
        ))),
    }
}



/// The installation's preferences, on the disk instead of in `localStorage`.
///
/// `read` answers the whole document; `merge` applies a patch (`null` deletes a key) and
/// answers the document after it; `replace` is the migration path and nothing else. The
/// values stay **text** end to end: a width written as `"04"` must not come back as `4`.
async fn local_prefs(Json(args): Json<LocalPrefsArgs>) -> Result<Json<Value>, Failure> {
    let prefs = tazzina_core::prefs::Prefs::config()
        .ok_or_else(|| Failure::blunt("no XDG_CONFIG_HOME and no HOME".into()))?;
    let as_value = |map: std::collections::BTreeMap<String, String>| -> Value {
        Value::Object(
            map.into_iter()
                .map(|(key, value)| (key, Value::String(value)))
                .collect(),
        )
    };
    match args.kind.as_str() {
        "read" => {
            let entries = prefs.read().map_err(|error| Failure::blunt(error.to_string()))?;
            Ok(Json(as_value(entries)))
        }
        "merge" => {
            let mut patch = std::collections::BTreeMap::new();
            for (key, value) in args.entries.unwrap_or_default() {
                match value {
                    Value::Null => {
                        patch.insert(key, None);
                    }
                    Value::String(text) => {
                        patch.insert(key, Some(text));
                    }
                    other => {
                        return Err(Failure::blunt(format!(
                            "preference `{key}` is not text: {other}"
                        )))
                    }
                }
            }
            let entries = prefs.merge(&patch).map_err(|error| Failure::blunt(error.to_string()))?;
            Ok(Json(as_value(entries)))
        }
        "replace" => {
            let mut map = std::collections::BTreeMap::new();
            for (key, value) in args.entries.unwrap_or_default() {
                let text = value
                    .as_str()
                    .ok_or_else(|| Failure::blunt(format!("preference `{key}` is not text")))?;
                map.insert(key, text.to_string());
            }
            prefs.replace(&map).map_err(|error| Failure::blunt(error.to_string()))?;
            Ok(Json(as_value(map)))
        }
        other => Err(Failure::blunt(format!(
            "unknown prefs kind `{other}`: read, merge or replace"
        ))),
    }
}

#[derive(Deserialize)]
struct LocalPrefsArgs {
    /// `read`, `merge` or `replace`.
    kind: String,
    /// The patch `merge` takes, or the whole document `replace` takes. A `null` deletes.
    #[serde(default)]
    entries: Option<serde_json::Map<String, Value>>,
}

/// The E2E **engine** door: the frames that arrived, folded into rows a screen draws.
///
/// The crypto is `tazzina_core::e2e_engine`; this side does the three things that need
/// a token — ack the rows that were read, post the `nack`s the others owe, and write the
/// ratchet back to the disk it came from.
async fn e2e_engine(Json(args): Json<E2eEngineArgs>) -> Result<Json<Value>, Failure> {
    let rest = client(&args.server)?.with_token(args.token);
    let (mut engine, store) = tazzina_core::e2e_engine::Engine::open(&args.profile)
        .map_err(|error| Failure::blunt(error.to_string()))?;
    let inbound: Vec<tazzina_core::e2e_engine::Inbound> = args
        .frames
        .iter()
        .filter_map(tazzina_core::e2e_engine::Inbound::from_value)
        .collect();
    let pass = engine.pass(&inbound);
    let did = engine.device.did.clone();
    if !pass.acks.is_empty() {
        // A failed ack costs a second read and nothing else: the rows are still queued.
        if let Err(error) = rest.e2e_inbox_ack(&args.network, &did, &pass.acks).await {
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
        if let Err(error) = rest.e2e_send(&args.network, body).await {
            eprintln!("nack refused for {}: {error}", refusal.target);
        }
    }
    engine
        .save(&store, &args.profile)
        .map_err(|error| Failure::blunt(error.to_string()))?;
    let value = serde_json::to_value(&pass)
        .map_err(|error| Failure::blunt(error.to_string()))?;
    Ok(Json(value))
}

#[derive(Deserialize)]
struct E2eEngineArgs {
    server: String,
    token: String,
    network: String,
    /// The profile an identity lives under: a server, an account and a network.
    profile: String,
    /// The `e2e_message` frames that arrived, as the push carries them.
    #[serde(default)]
    frames: Vec<Value>,
}

#[derive(Deserialize)]
struct E2eArgs {
    server: String,
    token: String,
    network: String,
    /// `devices`, `register`, `remove`, `list`, `list_put`, `inbox`, `ack`, `send`
    /// or `drop`.
    kind: String,
    #[serde(default)]
    did: Option<String>,
    /// The id block `register` takes (`{ed25519, curve25519, sig}`).
    #[serde(default)]
    block: Option<Value>,
    /// The signed list `list_put` takes (`{master, ver, devices, sig}`).
    #[serde(default)]
    list: Option<Value>,
    /// The sealed message `send` hands to the relay.
    #[serde(default)]
    message: Option<Value>,
    #[serde(default)]
    ids: Option<Vec<i64>>,
    #[serde(default)]
    after: Option<i64>,
}

/// The push surface a client token can reach: the VAPID key, the device roster,
/// the inline rename and the forget.
///
/// One door with a `kind`, because the four are one subject — the account's push
/// devices. `vapid` needs no token (`/push/vapid-public-key` is unauthenticated by
/// design), the other three do. Registering a subscription is **not** here: it
/// needs a real endpoint and a P-256 keypair, which only a browser's
/// `PushManager.subscribe` produces.
async fn push(Json(args): Json<PushArgs>) -> Result<Json<Value>, Failure> {
    if args.kind == "vapid" {
        let rest = client(&args.server)?;
        let key = rest
            .vapid_public_key()
            .await
            .map_err(Failure::rest)?;
        let value = serde_json::to_value(key).map_err(|error| Failure::blunt(error.to_string()))?;
        return Ok(Json(value));
    }
    let rest = client(&args.server)?
        .with_token(args.token.clone().unwrap_or_default());
    match args.kind.as_str() {
        "list" => {
            let roster = rest.push_devices().await.map_err(Failure::rest)?;
            let value =
                serde_json::to_value(roster).map_err(|error| Failure::blunt(error.to_string()))?;
            Ok(Json(value))
        }
        "register" => {
            let endpoint = args
                .endpoint
                .as_deref()
                .ok_or_else(|| Failure::blunt("endpoint is required to register a device".into()))?;
            let p256dh = args
                .p256dh
                .as_deref()
                .ok_or_else(|| Failure::blunt("p256dh is required to register a device".into()))?;
            let auth = args
                .auth
                .as_deref()
                .ok_or_else(|| Failure::blunt("auth is required to register a device".into()))?;
            let created = rest
                .push_subscription_add(
                    endpoint,
                    p256dh,
                    auth,
                    args.provider.as_deref(),
                    args.supersedes.as_deref(),
                )
                .await
                .map_err(Failure::rest)?;
            let value =
                serde_json::to_value(created).map_err(|error| Failure::blunt(error.to_string()))?;
            Ok(Json(value))
        }
        "rename" => {
            let id = args
                .id
                .as_deref()
                .ok_or_else(|| Failure::blunt("id is required to rename a device".into()))?;
            let reply = rest
                .push_device_rename(id, args.label.as_deref())
                .await
                .map_err(Failure::rest)?;
            Ok(Json(reply))
        }
        "remove" => {
            let id = args
                .id
                .as_deref()
                .ok_or_else(|| Failure::blunt("id is required to forget a device".into()))?;
            let reply = rest
                .push_device_remove(id)
                .await
                .map_err(Failure::rest)?;
            Ok(Json(reply))
        }
        other => Err(Failure::blunt(format!(
            "unknown push kind `{other}`: vapid, list, register, rename or remove"
        ))),
    }
}

#[derive(Deserialize)]
struct PushArgs {
    server: String,
    /// Absent for `vapid`, which is the unauthenticated read.
    #[serde(default)]
    token: Option<String>,
    /// `vapid`, `list`, `rename` or `remove`.
    kind: String,
    #[serde(default)]
    id: Option<String>,
    /// `null` clears the label; absent leaves it alone (the wire takes both).
    #[serde(default)]
    label: Option<String>,
    /// The three values `PushManager.subscribe` handed the browser. They are not
    /// derived here and could not be: only the device that subscribed can talk to
    /// the push service on its own behalf.
    #[serde(default)]
    endpoint: Option<String>,
    #[serde(default)]
    p256dh: Option<String>,
    #[serde(default)]
    auth: Option<String>,
    /// `webpush` (default) or `unifiedpush`.
    #[serde(default)]
    provider: Option<String>,
    /// The endpoint being replaced, so a re-subscribe prunes the ghost row.
    #[serde(default)]
    supersedes: Option<String>,
}

#[derive(Deserialize)]
struct AutoAcceptArgs {
    server: String,
    token: String,
    network: String,
    /// `status` or `apply`.
    kind: String,
    /// Only `apply` reads it, and a missing one is a refusal: the write replaces
    /// what is stored, so a silence must not be taken as `false`.
    #[serde(default)]
    enabled: Option<bool>,
}

#[derive(Deserialize)]
struct DccArgs {
    server: String,
    token: String,
    network: String,
    /// `list`, `accept` or `refuse`.
    kind: String,
    #[serde(default)]
    offer_id: Option<String>,
}

/// `DELETE …/invites/:channel` — refusing an invitation, which sends nothing
/// upstream: it drops the server's own `:invited` key.
async fn invite_decline(Json(args): Json<PartArgs>) -> Result<Json<Value>, Failure> {
    let rest = client(&args.server)?.with_token(args.token);
    let reply = rest
        .invite_decline(&args.network, &args.channel)
        .await
        .map_err(Failure::rest)?;
    Ok(Json(reply))
}

/// `POST /api/uploads` — the file travels as base64 in JSON, so the dev shell
/// and the Tauri command take one shape. The server answers 201
/// `{url, slug, expires_at}`; 413/415 arrive as `Failure`.
async fn upload(Json(args): Json<UploadArgs>) -> Result<Json<Value>, Failure> {
    let rest = client(&args.server)?.with_token(args.token);
    let reply = rest
        .upload_b64(
            &args.filename,
            args.mime.as_deref(),
            &args.data_b64,
            args.expire,
        )
        .await
        .map_err(Failure::rest)?;
    Ok(Json(serde_json::to_value(reply).map_err(|error| Failure::blunt(error.to_string()))?))
}

/// `POST /api/uploads/encrypted` — ciphertext the server never decrypts. The
/// bytes travel as base64 in JSON, like the plain door, so the two shells send
/// one shape; no MIME is sent, because the stored type IS the marker.
async fn upload_encrypted(Json(args): Json<UploadEncryptedArgs>) -> Result<Json<Value>, Failure> {
    let rest = client(&args.server)?.with_token(args.token);
    let reply = rest
        .upload_encrypted_b64(&args.filename, &args.data_b64, args.expire)
        .await
        .map_err(Failure::rest)?;
    Ok(Json(serde_json::to_value(reply).map_err(|error| Failure::blunt(error.to_string()))?))
}

#[derive(Deserialize)]
struct E2eRequestArgs {
    server: String,
    token: String,
    /// The network slug: every one of these routes is per network.
    network: String,
    /// `list`, `ask`, `accept`, `refuse` or `dismiss`.
    kind: String,
    #[serde(default)]
    id: Option<i64>,
    #[serde(default)]
    target: Option<String>,
    /// The sending device's `did`, and it has to be **listed**: a consent line
    /// comes from a device, not from the account.
    #[serde(default)]
    from: Option<String>,
    #[serde(default)]
    payload: Option<String>,
}

/// The consent table of an encrypted chat (`CLIENT_PROTOCOL.md` §4i): the table,
/// the asking, and the three ways to answer or drop one.
///
/// One door with a `kind`, like `theme` and `prefs`: they are one family, and the
/// read and the writes answer the same row shape, so the pane draws what the
/// server said rather than what it asked for.
async fn e2e_requests(Json(args): Json<E2eRequestArgs>) -> Result<Json<Value>, Failure> {
    let rest = client(&args.server)?.with_token(args.token);
    let reply = match args.kind.as_str() {
        "list" => {
            let answer = rest
                .e2e_requests(&args.network)
                .await
                .map_err(Failure::rest)?;
            serde_json::to_value(answer)
        }
        "ask" => {
            let target = args
                .target
                .as_deref()
                .ok_or_else(|| Failure::blunt("asking needs a `target`".into()))?;
            let from = args
                .from
                .as_deref()
                .ok_or_else(|| Failure::blunt("asking needs a `from` device".into()))?;
            let payload = args.payload.as_deref().unwrap_or("{\"v\":2}");
            let answer = rest
                .e2e_request_ask(&args.network, target, from, payload)
                .await
                .map_err(Failure::rest)?;
            serde_json::to_value(answer)
        }
        "accept" => {
            let id = args
                .id
                .ok_or_else(|| Failure::blunt("accepting needs an `id`".into()))?;
            let from = args
                .from
                .as_deref()
                .ok_or_else(|| Failure::blunt("accepting needs a `from` device".into()))?;
            let payload = args.payload.as_deref().unwrap_or("{\"v\":2}");
            let answer = rest
                .e2e_request_accept(&args.network, id, from, payload)
                .await
                .map_err(Failure::rest)?;
            Ok(answer)
        }
        // A refuse and a dismissal are `{from, payload}` or nothing, and «nothing»
        // is a real choice: it is grappa answering from `*` for the user, which is
        // the only answer an account with no device can give.
        "refuse" => {
            let id = args
                .id
                .ok_or_else(|| Failure::blunt("refusing needs an `id`".into()))?;
            let answer = rest
                .e2e_request_refuse(&args.network, id, args.from.as_deref(), args.payload.as_deref())
                .await
                .map_err(Failure::rest)?;
            Ok(answer)
        }
        "dismiss" => {
            let id = args
                .id
                .ok_or_else(|| Failure::blunt("dismissing needs an `id`".into()))?;
            let answer = rest
                .e2e_request_dismiss(&args.network, id, args.from.as_deref(), args.payload.as_deref())
                .await
                .map_err(Failure::rest)?;
            Ok(answer)
        }
        other => {
            return Err(Failure::blunt(format!(
                "unknown e2e_requests kind `{other}`: list, ask, accept, refuse or dismiss"
            )))
        }
    }
    .map_err(|error| Failure::blunt(error.to_string()))?;
    Ok(Json(reply))
}

/// `GET /themes`, `GET /me/theme`, `PUT /me/theme` — the gallery and the pick.
///
/// One door with a `kind`, like `prefs`: the three are one family, and the read
/// and the write answer the same shape (`{light, dark}`) so the gallery draws the
/// server's pair rather than the one it asked for.
async fn theme(Json(args): Json<ThemeArgs>) -> Result<Json<Value>, Failure> {
    let rest = client(&args.server)?.with_token(args.token);
    let reply = match args.kind.as_str() {
        "list" => {
            let answer = rest.themes().await.map_err(Failure::rest)?;
            serde_json::to_value(answer)
        }
        "active" => {
            let answer = rest.me_theme().await.map_err(Failure::rest)?;
            serde_json::to_value(answer)
        }
        "apply" => {
            let light = args
                .light
                .ok_or_else(|| Failure::blunt("applying a theme needs a `light` id".into()))?;
            let answer = rest
                .me_theme_set(light, args.dark)
                .await
                .map_err(Failure::rest)?;
            serde_json::to_value(answer)
        }
        "mine" => {
            let answer = rest.my_themes().await.map_err(Failure::rest)?;
            serde_json::to_value(answer)
        }
        "copy" => {
            let id = args
                .id
                .ok_or_else(|| Failure::blunt("copying a theme needs an `id`".into()))?;
            let answer = rest.theme_copy(id).await.map_err(Failure::rest)?;
            serde_json::to_value(answer)
        }
        "publish" => {
            let id = args
                .id
                .ok_or_else(|| Failure::blunt("publishing a theme needs an `id`".into()))?;
            let answer = rest.theme_publish(id).await.map_err(Failure::rest)?;
            serde_json::to_value(answer)
        }
        "unpublish" => {
            let id = args
                .id
                .ok_or_else(|| Failure::blunt("unpublishing a theme needs an `id`".into()))?;
            let answer = rest.theme_unpublish(id).await.map_err(Failure::rest)?;
            serde_json::to_value(answer)
        }
        "delete" => {
            let id = args
                .id
                .ok_or_else(|| Failure::blunt("deleting a theme needs an `id`".into()))?;
            let reply = rest.theme_delete(id).await.map_err(Failure::rest)?;
            serde_json::to_value(reply)
        }
        // The author's other half: a whole payload in, the made theme out. The
        // server refuses a palette with a key missing (`422 validation_failed`), so
        // the editor builds all 27 and this door carries them untouched.
        "create" => {
            let name = args
                .name
                .ok_or_else(|| Failure::blunt("creating a theme needs a `name`".into()))?;
            let payload = args
                .payload
                .ok_or_else(|| Failure::blunt("creating a theme needs a `payload`".into()))?;
            let answer = rest.theme_create(&name, payload).await.map_err(Failure::rest)?;
            serde_json::to_value(answer)
        }
        "update" => {
            let id = args
                .id
                .ok_or_else(|| Failure::blunt("updating a theme needs an `id`".into()))?;
            let name = args
                .name
                .ok_or_else(|| Failure::blunt("updating a theme needs a `name`".into()))?;
            let payload = args
                .payload
                .ok_or_else(|| Failure::blunt("updating a theme needs a `payload`".into()))?;
            let answer = rest
                .theme_update(id, &name, payload)
                .await
                .map_err(Failure::rest)?;
            serde_json::to_value(answer)
        }
        "backgrounds" => Ok(rest.theme_backgrounds().await.map_err(Failure::rest)?),
        "background_url" => {
            let url = args.url.ok_or_else(|| {
                Failure::blunt("re-hosting a background needs a `url`".into())
            })?;
            let answer = rest
                .theme_background_url(&url)
                .await
                .map_err(Failure::rest)?;
            serde_json::to_value(answer)
        }
        "background_file" => {
            let filename = args.filename.ok_or_else(|| {
                Failure::blunt("uploading a background needs a `filename`".into())
            })?;
            let data = args.data_b64.ok_or_else(|| {
                Failure::blunt("uploading a background needs `data_b64`".into())
            })?;
            let answer = rest
                .theme_background_b64(&filename, args.mime.as_deref(), &data)
                .await
                .map_err(Failure::rest)?;
            serde_json::to_value(answer)
        }
        other => {
            return Err(Failure::blunt(format!(
                "unknown theme kind `{other}`: list, active, apply, mine, copy, publish, unpublish, delete, create, update, backgrounds, background_url or background_file"
            )))
        }
    }
    .map_err(|error| Failure::blunt(error.to_string()))?;
    Ok(Json(reply))
}

/// `GET /networks/:slug/notify` — the watch list and known presence.
async fn notify_list(Json(args): Json<WatchArgs>) -> Result<Json<Value>, Failure> {
    let rest = client(&args.server)?.with_token(args.token);
    let reply = rest
        .notify_list(&args.network)
        .await
        .map_err(Failure::rest)?;
    Ok(Json(serde_json::to_value(reply).map_err(|error| Failure::blunt(error.to_string()))?))
}

/// `POST …/notify {"nicks": […]}`, `DELETE …/notify/:nick`, `DELETE …/notify`.
async fn notify_add(Json(args): Json<NotifyAddArgs>) -> Result<Json<Value>, Failure> {
    let rest = client(&args.server)?.with_token(args.token);
    let reply = rest
        .notify_add(&args.network, &args.nicks)
        .await
        .map_err(Failure::rest)?;
    Ok(Json(reply))
}

async fn notify_remove(Json(args): Json<NotifyRemoveArgs>) -> Result<Json<Value>, Failure> {
    let rest = client(&args.server)?.with_token(args.token);
    let reply = rest
        .notify_remove(&args.network, &args.nick)
        .await
        .map_err(Failure::rest)?;
    Ok(Json(reply))
}

async fn notify_clear(Json(args): Json<WatchArgs>) -> Result<Json<Value>, Failure> {
    let rest = client(&args.server)?.with_token(args.token);
    let reply = rest
        .notify_clear(&args.network)
        .await
        .map_err(Failure::rest)?;
    Ok(Json(reply))
}

/// `GET /networks/:slug/ignores` — the mask rules, as the server keeps them.
async fn ignores(Json(args): Json<WatchArgs>) -> Result<Json<Value>, Failure> {
    let rest = client(&args.server)?.with_token(args.token);
    let reply = rest
        .ignores(&args.network)
        .await
        .map_err(Failure::rest)?;
    Ok(Json(serde_json::to_value(reply).map_err(|error| Failure::blunt(error.to_string()))?))
}

/// `POST …/ignores {mask, text_pattern}` and `DELETE …/ignores/:mask?…`.
async fn ignore_set(Json(args): Json<IgnoreArgs>) -> Result<Json<Value>, Failure> {
    let rest = client(&args.server)?.with_token(args.token);
    let pattern = args.text_pattern.as_deref();
    let reply = if args.watching {
        rest.ignore_remove(&args.network, &args.mask, pattern).await
    } else {
        rest.ignore_add(&args.network, &args.mask, pattern).await
    }
    .map_err(Failure::rest)?;
    Ok(Json(reply))
}

/// `POST …/read-cursor`: the one write a scrollback needs.
async fn read_cursor(Json(args): Json<CursorArgs>) -> Result<Json<Value>, Failure> {
    let rest = client(&args.server)?.with_token(args.token);
    let reply = rest
        .read_cursor(&args.network, &args.channel, args.message_id)
        .await
        .map_err(Failure::rest)?;
    Ok(Json(reply))
}

#[derive(Deserialize)]
struct DirectoryArgs {
    server: String,
    token: String,
    network: String,
    limit: Option<u32>,
    cursor: Option<String>,
}

async fn directory(Json(args): Json<DirectoryArgs>) -> Result<Json<Value>, Failure> {
    let rest = client(&args.server)?.with_token(args.token);
    let reply = rest
        .directory(&args.network, args.limit, args.cursor.as_deref())
        .await
        .map_err(Failure::rest)?;
    Ok(Json(serde_json::to_value(reply).expect("wire types serialize")))
}

/// `GET /api/server-settings`: the operator's block, read-only.
#[derive(Deserialize)]
struct ServerSettingsArgs {
    server: String,
    token: String,
}

async fn server_settings(Json(args): Json<ServerSettingsArgs>) -> Result<Json<Value>, Failure> {
    let rest = client(&args.server)?.with_token(args.token);
    let reply = rest.server_settings().await.map_err(Failure::rest)?;
    Ok(Json(reply))
}

/// `POST …/directory/refresh`: ask for a fresh LIST scan. `202 {}` is the whole
/// answer — the scan is a background job and the `directory_*` pushes report it.
#[derive(Deserialize)]
struct DirectoryRefreshArgs {
    server: String,
    token: String,
    network: String,
}

async fn directory_refresh(
    Json(args): Json<DirectoryRefreshArgs>,
) -> Result<Json<Value>, Failure> {
    let rest = client(&args.server)?.with_token(args.token);
    let reply = rest
        .directory_refresh(&args.network)
        .await
        .map_err(Failure::rest)?;
    Ok(Json(reply))
}

#[derive(Deserialize)]
struct FeaturedArgs {
    server: String,
    token: String,
    network: String,
}

/// One purge: the target is the display name from the list, not an id.
#[derive(Deserialize)]
struct ArchivePurgeArgs {
    server: String,
    token: String,
    network: String,
    target: String,
}

async fn featured(Json(args): Json<FeaturedArgs>) -> Result<Json<Value>, Failure> {
    let rest = client(&args.server)?.with_token(args.token);
    let reply = rest.featured(&args.network).await.map_err(Failure::rest)?;
    Ok(Json(serde_json::to_value(reply).expect("wire types serialize")))
}

/// `GET …/archive` and `DELETE …/archive/:target` — what a network still keeps.
async fn archive(Json(args): Json<WatchArgs>) -> Result<Json<Value>, Failure> {
    let rest = client(&args.server)?.with_token(args.token);
    let reply = rest.archive(&args.network).await.map_err(Failure::rest)?;
    Ok(Json(serde_json::to_value(reply).expect("wire types serialize")))
}

async fn archive_purge(Json(args): Json<ArchivePurgeArgs>) -> Result<Json<Value>, Failure> {
    let rest = client(&args.server)?.with_token(args.token);
    rest.archive_purge(&args.network, &args.target)
        .await
        .map_err(Failure::rest)?;
    Ok(Json(json!({ "ok": true })))
}

async fn members(Json(args): Json<MembersArgs>) -> Result<Json<Value>, Failure> {
    let rest = client(&args.server)?.with_token(args.token);
    let list = rest
        .members(&args.network, &args.channel)
        .await
        .map_err(Failure::rest)?;
    Ok(Json(list))
}

/// The socket, as a relay: the browser speaks one JSON line per frame, and the
/// Phoenix framing stays here. Upstream joins the user topic **and** every
/// channel topic in `/boot`, because messages arrive only on the channel topic
/// and a client that joins the user topic alone sees window state and no traffic.
async fn socket(
    ws: WebSocketUpgrade,
    Query(args): Query<SocketArgs>,
) -> Result<Response, Failure> {
    let rest = client(&args.server)?.with_token(args.token.clone());
    let boot = rest.boot().await.map_err(Failure::rest)?;
    Ok(ws.on_upgrade(move |browser| relay(browser, args, boot)))
}

async fn relay(mut browser: WebSocket, args: SocketArgs, boot: tazzina_core::wire::Boot) {
    let say = |payload: Value| Message::Text(payload.to_string().into());

    let base = match Url::parse(args.server.trim()) {
        Ok(base) => base,
        Err(error) => {
            let _ = browser
                .send(say(json!({"type": "error", "message": error.to_string()})))
                .await;
            return;
        }
    };

    let (mut upstream, mut frames) = match ws::connect(&Connect {
        base: &base,
        token: &args.token,
        client_proto: None,
    })
    .await
    {
        Ok(pair) => pair,
        Err(error) => {
            let _ = browser
                .send(say(
                    json!({"type": "error", "message": format!("upstream refused: {error}")}),
                ))
                .await;
            return;
        }
    };

    let user_topic = event::user_topic(&args.user);
    let mut next_ref = 1usize;
    let mut joins: Vec<(String, Value)> = vec![(user_topic.clone(), json!({}))];
    // Subscribe to what is drawn, not to what `/boot` happens to list as a
    // channel: a DM lives only in `heads`, and `$server` is where the client
    // hears about its own connection. A channel that has never had a line is in
    // `channels` and must still be joined.
    for slug in windows_of(&boot) {
        joins.push((
            event::channel_topic(&args.user, &slug, "$server"),
            json!({}),
        ));
        let names = boot
            .channels
            .get(&slug)
            .map(|channels| channels.iter().map(|c| c.name.clone()).collect::<Vec<_>>())
            .unwrap_or_default();
        let history = boot.heads.get(&slug);
        let mut wanted: Vec<String> = names;
        if let Some(history) = history {
            for name in history.keys() {
                if !wanted.contains(name) {
                    wanted.push(name.clone());
                }
            }
        }
        for name in wanted {
            joins.push((
                event::channel_topic(&args.user, &slug, &name),
                json!({}),
            ));
        }
    }
    for (topic, payload) in joins {
        if ws::send(&mut upstream, &Frame::join(topic, payload).with_ref(next_ref.to_string()))
            .await
            .is_err()
        {
            let _ = browser.send(say(json!({"type": "error", "message": "upstream gone"}))).await;
            return;
        }
        next_ref += 1;
    }
    let _ = browser
        .send(say(json!({"type": "ready", "topic": user_topic})))
        .await;

    let mut heartbeat = tokio::time::interval(std::time::Duration::from_secs(25));
    heartbeat.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);

    loop {
        tokio::select! {
            _ = heartbeat.tick() => {
                if ws::send(&mut upstream, &Frame::heartbeat()).await.is_err() {
                    break;
                }
            }
            frame = ws::next_frame(&mut frames) => {
                let Some(Ok(frame)) = frame else { break };
                let kind = if frame.reply().is_some() { "reply" } else { "frame" };
                let line = json!({
                    "type": kind,
                    "topic": frame.topic,
                    "event": frame.event,
                    "payload": frame.payload,
                    "ref": frame.reference,
                });
                if browser.send(say(line)).await.is_err() {
                    break;
                }
            }
            incoming = browser.next() => {
                match incoming {
                    Some(Ok(Message::Text(text))) => {
                        let Ok(value) = serde_json::from_str::<Value>(&text) else { continue };
                        // One control message: push an IRC verb on the user topic.
                        // The decoder is `tazzina-core`'s, so the shell and this
                        // relay cannot disagree about which verbs exist.
                        // A window that was not in `/boot` — a join, an invite —
                        // gets its topic subscribed on demand: the relay joined
                        // the topics it knew at connect time, and a channel that
                        // appears later would otherwise never carry a message.
                        if value.get("type").and_then(Value::as_str) == Some("open") {
                            if let (Some(slug), Some(window)) = (
                                value.get("network").and_then(Value::as_str),
                                value.get("window").and_then(Value::as_str),
                            ) {
                                let reference = next_ref.to_string();
                                next_ref += 1;
                                let _ = ws::send(
                                    &mut upstream,
                                    &Frame::join(
                                        event::channel_topic(&args.user, slug, window),
                                        json!({}),
                                    )
                                    .with_ref(reference),
                                )
                                .await;
                            }
                            continue;
                        }
                        if value.get("type").and_then(Value::as_str) == Some("watchlist") {
                            // A push that answers, so the caller brings its own
                            // `ref`: the reply is the only frame matching it.
                            // The relay's own refs are numbers, and the webview's
                            // are `hi-…`, so the two can never be confused.
                            let reference = value
                                .get("ref")
                                .and_then(Value::as_str)
                                .map(str::to_string);
                            let Some(reference) = reference else {
                                let _ = browser
                                    .send(say(
                                        json!({"type": "error", "message": "watchlist senza ref"}),
                                    ))
                                    .await;
                                continue;
                            };
                            let Some(action) = watchlist::Action::from_json(&value) else {
                                let _ = browser
                                    .send(say(
                                        json!({"type": "error", "message": "watchlist non valida"}),
                                    ))
                                    .await;
                                continue;
                            };
                            if ws::send(
                                &mut upstream,
                                &action.frame(&event::user_topic(&args.user), reference),
                            )
                            .await
                            .is_err()
                            {
                                break;
                            }
                            continue;
                        }
                        if value.get("type").and_then(Value::as_str) == Some("userhost") {
                            // The second push that answers, and it answers with a
                            // fact rather than a list: the caller's own `ref` is
                            // again the only thing that ties the reply to the ask.
                            // `not_cached` comes back through the same door: a
                            // refusal is an answer here, not an error line.
                            let reference = value
                                .get("ref")
                                .and_then(Value::as_str)
                                .map(str::to_string);
                            let Some(reference) = reference else {
                                let _ = browser
                                    .send(say(
                                        json!({"type": "error", "message": "userhost senza ref"}),
                                    ))
                                    .await;
                                continue;
                            };
                            let Some(ask) = userhost::Ask::from_json(&value) else {
                                let _ = browser
                                    .send(say(
                                        json!({"type": "error", "message": "userhost non valida"}),
                                    ))
                                    .await;
                                continue;
                            };
                            if ws::send(
                                &mut upstream,
                                &ask.frame(&event::user_topic(&args.user), reference),
                            )
                            .await
                            .is_err()
                            {
                                break;
                            }
                            continue;
                        }
                        if value.get("type").and_then(Value::as_str) != Some("verb") {
                            continue;
                        }
                        let Some(command) = verb::from_json(&value) else {
                            let _ = browser.send(say(json!({"type": "error", "message": "verb non valido"}))).await;
                            continue;
                        };
                        let reference = next_ref.to_string();
                        next_ref += 1;
                        if ws::send(&mut upstream, &command.frame(event::user_topic(&args.user), reference))
                            .await
                            .is_err()
                        {
                            break;
                        }
                    }
                    Some(Ok(Message::Close(_))) | None | Some(Err(_)) => break,
                    Some(Ok(_)) => continue,
                }
            }
        }
    }
}

/// Every network slug `/boot` mentions, in a stable order.
fn windows_of(boot: &tazzina_core::wire::Boot) -> Vec<String> {
    let mut slugs: Vec<String> = boot.networks.iter().map(|n| n.slug.clone()).collect();
    for slug in boot.channels.keys().chain(boot.heads.keys()) {
        if !slugs.contains(slug) {
            slugs.push(slug.clone());
        }
    }
    slugs
}

fn client(server: &str) -> Result<Rest, Failure> {
    let base = Url::parse(server.trim())
        .map_err(|error| Failure::blunt(format!("indirizzo non valido: {error}")))?;
    // One installation id for the whole shell: a TOTP challenge is bound to
    // the client id that asked for it, and a fresh id per request would make
    // every verify answer a challenge it never saw.
    Rest::new(base)
        .map(|rest| rest.with_client_id(tazzina_core::rest::installation_id()))
        .map_err(|error| Failure::blunt(error.to_string()))
}

/// A refusal the UI can print: the message is meant to be read, so the status
/// distinguishes "the address is wrong" from "the server said no".
struct Failure(StatusCode, String);

impl Failure {
    fn blunt(message: String) -> Self {
        Self(StatusCode::BAD_REQUEST, message)
    }

    fn rest(error: RestError) -> Self {
        Self(StatusCode::BAD_GATEWAY, error.detail())
    }
}

impl IntoResponse for Failure {
    fn into_response(self) -> Response {
        (self.0, Json(json!({ "error": self.1 }))).into_response()
    }
}
