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

use std::collections::HashMap;
use std::net::SocketAddr;
use std::sync::{Arc, Mutex, OnceLock};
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
    Rest, RestError,
};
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
    incognito: Option<bool>,
}

#[derive(Deserialize)]
struct BootArgs {
    server: String,
    token: String,
}

/// The rooms the relays keep, one per login.
///
/// The browser shell asks for a page the same way the desktop one does, and the relay is
/// the only place a frame is read — so this is where the rows live. A lock is held for the
/// length of one fold or one page and never across an await.
fn rooms() -> &'static Mutex<HashMap<String, Arc<Mutex<tazzina_core::live::Live>>>> {
    static ROOMS: OnceLock<Mutex<HashMap<String, Arc<Mutex<tazzina_core::live::Live>>>>> =
        OnceLock::new();
    ROOMS.get_or_init(|| Mutex::new(HashMap::new()))
}

/// The room of one login, cloned out so the caller holds the registry lock for an instant.
fn room_of(user: &str) -> Option<Arc<Mutex<tazzina_core::live::Live>>> {
    rooms()
        .lock()
        .expect("the room registry was poisoned")
        .get(user)
        .cloned()
}

/// A room taken out of the registry when the relay that owns it ends.
///
/// A login whose socket is closed has no rows any more; a page asked for afterwards must ask
/// the archive and not a room nobody is writing to. The guard removes the entry only if it
/// is still *its* entry, because a reconnect registers a new room under the same login before
/// the old relay's task finishes.
struct Registered(Arc<Mutex<tazzina_core::live::Live>>, String);

impl Drop for Registered {
    fn drop(&mut self) {
        let mut kept = rooms().lock().expect("the room registry was poisoned");
        let mine = kept
            .get(&self.1)
            .is_some_and(|room| Arc::ptr_eq(room, &self.0));
        if mine {
            kept.remove(&self.1);
        }
    }
}

#[derive(Deserialize)]
struct RoomPageArgs {
    server: String,
    token: String,
    network: String,
    channel: String,
    /// The login the room belongs to: the registry is keyed by it, because a dev shell can
    /// hold two sessions at once and their rows are not the same rows.
    user: String,
    /// The row the page stops *before*: the anchor the reader is looking at.
    before: Option<String>,
    limit: Option<u32>,
    nick: Option<String>,
}

#[derive(Deserialize)]
struct SendArgs {
    server: String,
    token: String,
    network: String,
    channel: String,
    body: String,
    /// The session's own nick, because `own` on a row is a comparison with it and the
    /// door shapes the echo where the room lives.
    nick: Option<String>,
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
    nick: Option<String>,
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
    nick: Option<String>,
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


#[derive(Deserialize)]
struct JoinArgs {
    server: String,
    token: String,
    network: String,
    channel: String,
    key: Option<String>,
}

#[derive(Deserialize)]
struct RejoinArgs {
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
    /// Absent is the door's other request: `notify_remove` takes `Option<&str>`, and
    /// no nick means «clear the list» (`DELETE …/notify`). A required field here made
    /// that a serde refusal on this transport while Tauri, whose command already takes
    /// `Option<String>`, answered it — one door, two spellings.
    #[serde(default)]
    nick: Option<String>,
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

/// The door is `tazzina_doors::aliases`; this is the route and its body parser.
async fn aliases(Json(args): Json<AliasArgs>) -> Result<Json<Value>, Failure> {
    let answer = tazzina_doors::aliases(
        &args.server,
        &args.token,
        args.aliases,
    )
    .await
    .map_err(Failure::from)?;
    Ok(Json(answer))
}

/// The door is `tazzina_doors::prefs`; this is the route and its body parser.
async fn prefs(Json(args): Json<PrefsArgs>) -> Result<Json<Value>, Failure> {
    let answer = tazzina_doors::prefs(
        &args.server,
        &args.token,
        &args.kind,
        args.upload_ttl_seconds,
        args.show_peer_profiles,
        args.upload_confirm_enabled,
        args.display_prefs,
        args.setting.as_deref(),
        args.value,
        args.verb.as_deref(),
    )
    .await
    .map_err(Failure::from)?;
    Ok(Json(answer))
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

/// The door is `tazzina_doors::credentials`; this is the route and its body parser.
async fn credentials(Json(args): Json<CredentialsArgs>) -> Result<Json<Value>, Failure> {
    let answer = tazzina_doors::credentials(
        &args.server,
        &args.token,
        &args.kind,
        args.args,
    )
    .await
    .map_err(Failure::from)?;
    Ok(Json(answer))
}

#[derive(Deserialize)]
struct PrefsArgs {
    server: String,
    token: String,
    /// `ttl`, `peer_profiles` or `upload_confirm`.
    kind: String,
    /// Absent reads, `null` clears to the host's default, a number pins it — and a bare
    /// `Option` cannot carry the first two apart (serde reads `null` as the same absence a
    /// missing key gives), so this is the pair.
    #[serde(default, deserialize_with = "double_option")]
    upload_ttl_seconds: Option<Option<Value>>,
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

/// The door is `tazzina_doors::networks`; this is the route and its body parser.
async fn networks(Json(args): Json<NetworksArgs>) -> Result<Json<Value>, Failure> {
    let answer = tazzina_doors::networks(
        &args.server,
        &args.token,
    )
    .await
    .map_err(Failure::from)?;
    Ok(Json(answer))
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
    let answer = tazzina_doors::server_pass(
        &args.server,
        &args.token,
        &args.network,
        args.server_pass.as_deref(),
    )
    .await
    .map_err(Failure::from)?;
    Ok(Json(answer))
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

/// The door is `tazzina_doors::nick`; this is the route and its body parser.
async fn nick(Json(args): Json<NickArgs>) -> Result<Json<Value>, Failure> {
    let answer = tazzina_doors::nick(
        &args.server,
        &args.token,
        &args.network,
        &args.nick,
    )
    .await
    .map_err(Failure::from)?;
    Ok(Json(answer))
}

#[derive(Deserialize)]
struct NickArgs {
    server: String,
    token: String,
    network: String,
    nick: String,
}

/// The door is `tazzina_doors::avatar`; this is the route and its body parser.
async fn avatar(Json(args): Json<AvatarArgs>) -> Result<Json<Value>, Failure> {
    let answer = tazzina_doors::avatar(
        &args.server,
        &args.token,
        &args.network,
        args.data.as_deref(),
        args.mime.as_deref(),
        args.filename.as_deref(),
    )
    .await
    .map_err(Failure::from)?;
    Ok(Json(answer))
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

/// The door is `tazzina_doors::network`; this is the route and its body parser.
async fn network(Json(args): Json<NetworkArgs>) -> Result<Json<Value>, Failure> {
    let answer = tazzina_doors::network(
        &args.server,
        &args.token,
        &args.network,
        &args.kind,
        args.connection_state.as_deref(),
        args.reason.as_deref(),
        args.nick.as_deref(),
        args.ident.as_deref(),
        args.realname.as_deref(),
        args.age.as_deref(),
        args.gender.as_deref(),
        args.location.as_deref(),
        args.languages.as_deref(),
        args.custom.as_deref(),
        args.keep_nick,
        args.password.as_deref(),
    )
    .await
    .map_err(Failure::from)?;
    Ok(Json(answer))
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

/// The door is `tazzina_doors::perform`; this is the route and its body parser.
async fn perform(Json(args): Json<PerformArgs>) -> Result<Json<Value>, Failure> {
    let answer = tazzina_doors::perform(
        &args.server,
        &args.token,
        &args.network,
        args.perform_list.as_deref(),
        args.oper_pass.as_deref(),
        Some(args.save),
    )
    .await
    .map_err(Failure::from)?;
    Ok(Json(answer))
}

/// The door is `tazzina_doors::vhost`; this is the route and its body parser.
async fn vhost(Json(args): Json<VhostArgs>) -> Result<Json<Value>, Failure> {
    let answer = tazzina_doors::vhost(
        &args.server,
        &args.token,
        args.selection,
    )
    .await
    .map_err(Failure::from)?;
    Ok(Json(answer))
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
        .route("/dev/room_page", post(room_page))
        .route("/dev/logout", post(logout))
        .route("/dev/peer_avatar", post(peer_avatar))
        .route("/dev/message_count", post(message_count))
        .route("/dev/read_cursor", post(read_cursor))
        .route("/dev/join", post(join))
        .route("/dev/part", post(part))
        .route("/dev/rejoin", post(rejoin))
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
        .route("/dev/slash", post(slash))
        .route("/dev/compose", post(compose))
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

/// The door is `tazzina_doors::probe`; this is the route and its body parser.
async fn probe(Json(args): Json<ProbeArgs>) -> Result<Json<Value>, Failure> {
    let answer = tazzina_doors::probe(
        &args.server,
    )
    .await
    .map_err(Failure::from)?;
    Ok(Json(answer))
}


async fn login(Json(args): Json<LoginArgs>) -> Result<Json<Value>, Failure> {
    // The door is `tazzina_doors::login`: the two 202 shapes (a TOTP challenge,
    // a passkey ceremony) come back as JSON and the webview spends them.
    let answer = tazzina_doors::login(
        &args.server,
        &args.identifier,
        &args.password,
        args.incognito.unwrap_or(false),
    )
    .await
    .map_err(Failure::from)?;
    Ok(Json(answer))
}

#[derive(Deserialize)]
struct TotpArgs {
    server: String,
    challenge_token: String,
    code: String,
}

/// The door is `tazzina_doors::totp_verify`; this is the route and its body parser.
async fn totp_verify(Json(args): Json<TotpArgs>) -> Result<Json<Value>, Failure> {
    let answer = tazzina_doors::totp_verify(
        &args.server,
        &args.challenge_token,
        &args.code,
    )
    .await
    .map_err(Failure::from)?;
    Ok(Json(answer))
}

#[derive(Deserialize)]
struct PasskeyIdentifierArgs {
    server: String,
    identifier: String,
}

/// The door is `tazzina_doors::passkey_options`; this is the route and its body parser.
async fn passkey_options(Json(args): Json<PasskeyIdentifierArgs>) -> Result<Json<Value>, Failure> {
    let answer = tazzina_doors::passkey_options(
        &args.server,
        &args.identifier,
    )
    .await
    .map_err(Failure::from)?;
    Ok(Json(answer))
}

#[derive(Deserialize)]
struct PasskeyAssertionArgs {
    server: String,
    /// The credential as JSON, straight off the browser: this door does not
    /// look inside it, so it cannot mangle it.
    assertion: Value,
}

/// The door is `tazzina_doors::passkey_verify`; this is the route and its body parser.
async fn passkey_verify(Json(args): Json<PasskeyAssertionArgs>) -> Result<Json<Value>, Failure> {
    let answer = tazzina_doors::passkey_verify(
        &args.server,
        args.assertion,
    )
    .await
    .map_err(Failure::from)?;
    Ok(Json(answer))
}

/// The door is `tazzina_doors::passkey_second_factor`; this is the route and its body parser.
async fn passkey_second_factor(Json(args): Json<PasskeyAssertionArgs>) -> Result<Json<Value>, Failure> {
    let answer = tazzina_doors::passkey_second_factor(
        &args.server,
        args.assertion,
    )
    .await
    .map_err(Failure::from)?;
    Ok(Json(answer))
}

#[derive(Deserialize)]
struct PasskeyRecoverArgs {
    server: String,
    identifier: String,
    recovery_code: String,
}

/// The door is `tazzina_doors::passkey_recover`; this is the route and its body parser.
async fn passkey_recover(Json(args): Json<PasskeyRecoverArgs>) -> Result<Json<Value>, Failure> {
    let answer = tazzina_doors::passkey_recover(
        &args.server,
        &args.identifier,
        &args.recovery_code,
    )
    .await
    .map_err(Failure::from)?;
    Ok(Json(answer))
}

/// The door is `tazzina_doors::share_consume`; this is the route and its body parser.
async fn share_consume(Json(args): Json<ShareArgs>) -> Result<Json<Value>, Failure> {
    let answer = tazzina_doors::share_consume(
        &args.server,
        &args.token,
    )
    .await
    .map_err(Failure::from)?;
    Ok(Json(answer))
}

#[derive(Deserialize)]
struct ShareArgs {
    server: String,
    token: String,
}

/// The door is `tazzina_doors::session_attach`; this is the route and its body parser.
async fn session_attach(Json(args): Json<AttachArgs>) -> Result<Json<Value>, Failure> {
    let answer = tazzina_doors::session_attach(
        &args.server,
        &args.token,
        &args.network,
    )
    .await
    .map_err(Failure::from)?;
    Ok(Json(answer))
}

#[derive(Deserialize)]
struct AttachArgs {
    server: String,
    token: String,
    network: String,
}

/// The door is `tazzina_doors::boot`; this is the route and its body parser.
async fn boot(Json(args): Json<BootArgs>) -> Result<Json<Value>, Failure> {
    let answer = tazzina_doors::boot(
        &args.server,
        &args.token,
    )
    .await
    .map_err(Failure::from)?;
    Ok(Json(answer))
}

/// The door is `tazzina_doors::send`; this is the route and its body parser.
async fn send(Json(args): Json<SendArgs>) -> Result<Json<Value>, Failure> {
    let answer = tazzina_doors::send(
        &args.server,
        &args.token,
        &args.network,
        &args.channel,
        &args.body,
        args.nick.as_deref(),
    )
    .await
    .map_err(Failure::from)?;
    Ok(Json(answer))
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

/// The door is `tazzina_doors::notice`; this is the route and its body parser.
async fn notice(Json(args): Json<NoticeArgs>) -> Result<Json<Value>, Failure> {
    let answer = tazzina_doors::notice(
        &args.server,
        &args.token,
        &args.network,
        &args.channel,
        &args.target,
        &args.body,
        args.nick.as_deref(),
    )
    .await
    .map_err(Failure::from)?;
    Ok(Json(answer))
}

/// The door is `tazzina_doors::me`; this is the route and its body parser.
async fn me(Json(args): Json<MeArgs>) -> Result<Json<Value>, Failure> {
    let answer = tazzina_doors::me(
        &args.server,
        &args.token,
    )
    .await
    .map_err(Failure::from)?;
    Ok(Json(answer))
}

/// The door is `tazzina_doors::history`; this is the route and its body parser.
async fn history(Json(args): Json<HistoryArgs>) -> Result<Json<Value>, Failure> {
    let answer = tazzina_doors::history(
        &args.server,
        &args.token,
        &args.network,
        &args.channel,
        args.before,
        args.after,
        args.around,
        args.before_time,
        args.after_time,
        args.around_time,
        args.limit,
        args.nick.as_deref(),
    )
    .await
    .map_err(Failure::from)?;
    Ok(Json(answer))
}

/// A page of a window, from the relay's own rows when it still holds them.
///
/// The same door as the desktop shell's: the archive is the truth and the room is a cache of
/// it, so a full page comes from memory and a short one is fetched — then kept, where the
/// ceiling counts it.
async fn room_page(Json(args): Json<RoomPageArgs>) -> Result<Json<Value>, Failure> {
    let window = format!("{}/{}", args.network, args.channel);
    let limit = args.limit.unwrap_or(50).max(1) as usize;

    if let Some(room) = room_of(&args.user) {
        let held = {
            let live = room.lock().expect("the room lock was poisoned");
            live.page_of(&window, args.before.as_deref(), limit)
        };
        if held.len() == limit {
            // The cache keeps the fold's rows, which carry no resolved runs: dressing them
            // here is what keeps a page from drawing raw mIRC codes.
            let count = held.len();
            return Ok(Json(json!({
                "messages": tazzina_doors::room::cached(held),
                "count": count,
            })));
        }
    }

    let anchor = args.before.as_deref().and_then(|id| id.parse::<i64>().ok());
    let answer = tazzina_doors::history(
        &args.server,
        &args.token,
        &args.network,
        &args.channel,
        anchor,
        None,
        None,
        None,
        None,
        None,
        Some(limit as u32),
        args.nick.as_deref(),
    )
    .await
    .map_err(Failure::from)?;

    let mut answer = answer;
    let mut forgotten: Vec<String> = Vec::new();
    if let Ok(messages) =
        serde_json::from_value::<Vec<tazzina_core::window::Message>>(answer["messages"].clone())
    {
        if let Some(room) = room_of(&args.user) {
            let mut live = room.lock().expect("the room lock was poisoned");
            forgotten = live.keep(messages);
        }
    }
    // What the ceiling let go travels with the page: the webview draws from its own array
    // and can only drop a row this session names (see `Applied::trimmed`). Saying nothing
    // left it growing by every page ever read.
    if !forgotten.is_empty() {
        answer["trimmed"] = json!(forgotten);
    }
    Ok(Json(answer))
}

/// The door is `tazzina_doors::peer_avatar`; this is the route and its body parser.
async fn peer_avatar(Json(args): Json<PeerAvatarArgs>) -> Result<Json<Value>, Failure> {
    let answer = tazzina_doors::peer_avatar(
        &args.server,
        &args.token,
        &args.route,
    )
    .await
    .map_err(Failure::from)?;
    Ok(Json(answer))
}

/// The door is `tazzina_doors::logout`; this is the route and its body parser.
async fn logout(Json(args): Json<LogoutArgs>) -> Result<Json<Value>, Failure> {
    let answer = tazzina_doors::logout(
        &args.server,
        &args.token,
    )
    .await
    .map_err(Failure::from)?;
    Ok(Json(answer))
}

/// The door is `tazzina_doors::message_count`; this is the route and its body parser.
async fn message_count(Json(args): Json<MessageCountArgs>) -> Result<Json<Value>, Failure> {
    let answer = tazzina_doors::message_count(
        &args.server,
        &args.token,
        &args.network,
        &args.channel,
        args.after,
        args.cap,
    )
    .await
    .map_err(Failure::from)?;
    Ok(Json(answer))
}

/// The door is `tazzina_doors::join`; this is the route and its body parser.
async fn join(Json(args): Json<JoinArgs>) -> Result<Json<Value>, Failure> {
    let answer = tazzina_doors::join(
        &args.server,
        &args.token,
        &args.network,
        &args.channel,
        args.key.as_deref(),
    )
    .await
    .map_err(Failure::from)?;
    Ok(Json(answer))
}

/// The door is `tazzina_doors::rejoin`; this is the route and its body parser.
async fn rejoin(Json(args): Json<RejoinArgs>) -> Result<Json<Value>, Failure> {
    let answer = tazzina_doors::rejoin(
        &args.server,
        &args.token,
        &args.network,
        &args.channel,
        args.key.as_deref(),
    )
    .await
    .map_err(Failure::from)?;
    Ok(Json(answer))
}

/// The door is `tazzina_doors::part`; this is the route and its body parser.
async fn part(Json(args): Json<PartArgs>) -> Result<Json<Value>, Failure> {
    let answer = tazzina_doors::part(
        &args.server,
        &args.token,
        &args.network,
        &args.channel,
        args.reason.as_deref(),
    )
    .await
    .map_err(Failure::from)?;
    Ok(Json(answer))
}

/// The door is `tazzina_doors::dcc`; this is the route and its body parser.
async fn dcc(Json(args): Json<DccArgs>) -> Result<Json<Value>, Failure> {
    let answer = tazzina_doors::dcc(
        &args.server,
        &args.token,
        &args.network,
        &args.kind,
        args.offer_id.as_deref(),
    )
    .await
    .map_err(Failure::from)?;
    Ok(Json(answer))
}


/// The door is `tazzina_doors::dcc_auto_accept`; this is the route and its body parser.
async fn dcc_auto_accept(Json(args): Json<AutoAcceptArgs>) -> Result<Json<Value>, Failure> {
    let answer = tazzina_doors::dcc_auto_accept(
        &args.server,
        &args.token,
        &args.network,
        &args.kind,
        args.enabled,
    )
    .await
    .map_err(Failure::from)?;
    Ok(Json(answer))
}

/// The door is `tazzina_doors::e2e`; this is the route and its body parser.
async fn e2e(Json(args): Json<E2eArgs>) -> Result<Json<Value>, Failure> {
    let answer = tazzina_doors::e2e(
        &args.server,
        &args.token,
        &args.network,
        &args.kind,
        args.did.as_deref(),
        args.block,
        args.list,
        args.message,
        args.ids,
        args.after,
    )
    .await
    .map_err(Failure::from)?;
    Ok(Json(answer))
}



/// The door is `tazzina_doors::compose`; this is the route and its body parser.
async fn compose(Json(args): Json<SlashArgs>) -> Result<Json<Value>, Failure> {
    let answer = tazzina_doors::compose(&args.kind, args.args.unwrap_or(Value::Null))
        .await
        .map_err(Failure::from)?;
    Ok(Json(answer))
}

/// The door is `tazzina_doors::slash`; this is the route and its body parser.
async fn slash(Json(args): Json<SlashArgs>) -> Result<Json<Value>, Failure> {
    let answer = tazzina_doors::slash(&args.kind, args.args.unwrap_or(Value::Null))
        .await
        .map_err(Failure::from)?;
    Ok(Json(answer))
}

/// The door is `tazzina_doors::local_prefs`; this is the route and its body parser.
#[derive(Deserialize)]
struct SlashArgs {
    kind: String,
    args: Option<Value>,
}

async fn local_prefs(Json(args): Json<LocalPrefsArgs>) -> Result<Json<Value>, Failure> {
    let answer = tazzina_doors::local_prefs(
        &args.kind,
        args.entries.map(Value::Object),
    )
    .await
    .map_err(Failure::from)?;
    Ok(Json(answer))
}

#[derive(Deserialize)]
struct LocalPrefsArgs {
    /// `read`, `merge` or `replace`.
    kind: String,
    /// The patch `merge` takes, or the whole document `replace` takes. A `null` deletes.
    #[serde(default)]
    entries: Option<serde_json::Map<String, Value>>,
}

/// The door is `tazzina_doors::e2e_engine`; this is the route and its body parser.
async fn e2e_engine(Json(args): Json<E2eEngineArgs>) -> Result<Json<Value>, Failure> {
    let answer = tazzina_doors::e2e_engine(
        &args.server,
        &args.token,
        &args.network,
        args.account.as_deref(),
        args.frames,
    )
    .await
    .map_err(Failure::from)?;
    Ok(Json(answer))
}

#[derive(Deserialize)]
struct E2eEngineArgs {
    server: String,
    token: String,
    network: String,
    /// The account the ratchet lives under; the profile string is the crate's.
    account: Option<String>,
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

/// Tell «this field was absent» from «this field was null».
///
/// `Option<Option<T>>` alone cannot: serde reads a JSON `null` as the outer `None`,
/// the same answer a missing key gives. This wraps whatever arrived — `null`
/// included — in a `Some`; `#[serde(default)]` answers `None` for a key that is not
/// there at all and never calls this.
fn double_option<'de, D, T>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: serde::Deserialize<'de>,
{
    Option::<T>::deserialize(deserializer).map(Some)
}

/// The door is `tazzina_doors::push`; this is the route and its body parser.
async fn push(Json(args): Json<PushArgs>) -> Result<Json<Value>, Failure> {
    let answer = tazzina_doors::push(
        &args.server,
        args.token.as_deref(),
        &args.kind,
        args.id.as_deref(),
        args.label.as_ref().map(|label| label.as_deref()),
        args.endpoint.as_deref(),
        args.p256dh.as_deref(),
        args.auth.as_deref(),
        args.provider.as_deref(),
        args.supersedes.as_deref(),
    )
    .await
    .map_err(Failure::from)?;
    Ok(Json(answer))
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
    /// `null` clears the label; absent leaves it alone — the wire takes both, and a
    /// bare `Option` cannot: serde reads `null` as the same absence a missing key
    /// gives, so every request that never named the label erased it instead.
    #[serde(default, deserialize_with = "double_option")]
    label: Option<Option<String>>,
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

/// The door is `tazzina_doors::invite_decline`; this is the route and its body parser.
async fn invite_decline(Json(args): Json<PartArgs>) -> Result<Json<Value>, Failure> {
    let answer = tazzina_doors::invite_decline(
        &args.server,
        &args.token,
        &args.network,
        &args.channel,
    )
    .await
    .map_err(Failure::from)?;
    Ok(Json(answer))
}

/// The door is `tazzina_doors::upload`; this is the route and its body parser.
async fn upload(Json(args): Json<UploadArgs>) -> Result<Json<Value>, Failure> {
    let answer = tazzina_doors::upload(
        &args.server,
        &args.token,
        &args.filename,
        args.mime.as_deref(),
        &args.data_b64,
        args.expire,
    )
    .await
    .map_err(Failure::from)?;
    Ok(Json(answer))
}

/// The door is `tazzina_doors::upload_encrypted`; this is the route and its body parser.
async fn upload_encrypted(Json(args): Json<UploadEncryptedArgs>) -> Result<Json<Value>, Failure> {
    let answer = tazzina_doors::upload_encrypted(
        &args.server,
        &args.token,
        &args.filename,
        &args.data_b64,
        args.expire,
    )
    .await
    .map_err(Failure::from)?;
    Ok(Json(answer))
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

/// The door is `tazzina_doors::e2e_requests`; this is the route and its body parser.
async fn e2e_requests(Json(args): Json<E2eRequestArgs>) -> Result<Json<Value>, Failure> {
    let answer = tazzina_doors::e2e_requests(
        &args.server,
        &args.token,
        &args.network,
        &args.kind,
        args.id,
        args.target.as_deref(),
        args.from.as_deref(),
        args.payload.as_deref(),
    )
    .await
    .map_err(Failure::from)?;
    Ok(Json(answer))
}

/// The door is `tazzina_doors::theme`; this is the route and its body parser.
async fn theme(Json(args): Json<ThemeArgs>) -> Result<Json<Value>, Failure> {
    let answer = tazzina_doors::theme(
        &args.server,
        &args.token,
        &args.kind,
        args.light,
        args.dark,
        args.id,
        args.name.as_deref(),
        args.payload,
        args.url.as_deref(),
        args.filename.as_deref(),
        args.mime.as_deref(),
        args.data_b64.as_deref(),
    )
    .await
    .map_err(Failure::from)?;
    Ok(Json(answer))
}

/// The door is `tazzina_doors::notify_list`; this is the route and its body parser.
async fn notify_list(Json(args): Json<WatchArgs>) -> Result<Json<Value>, Failure> {
    let answer = tazzina_doors::notify_list(
        &args.server,
        &args.token,
        &args.network,
    )
    .await
    .map_err(Failure::from)?;
    Ok(Json(answer))
}

/// The door is `tazzina_doors::notify_add`; this is the route and its body parser.
async fn notify_add(Json(args): Json<NotifyAddArgs>) -> Result<Json<Value>, Failure> {
    let answer = tazzina_doors::notify_add(
        &args.server,
        &args.token,
        &args.network,
        args.nicks,
    )
    .await
    .map_err(Failure::from)?;
    Ok(Json(answer))
}

/// The door is `tazzina_doors::notify_remove`; this is the route and its body parser.
async fn notify_remove(Json(args): Json<NotifyRemoveArgs>) -> Result<Json<Value>, Failure> {
    let answer = tazzina_doors::notify_remove(
        &args.server,
        &args.token,
        &args.network,
        args.nick.as_deref(),
    )
    .await
    .map_err(Failure::from)?;
    Ok(Json(answer))
}

async fn notify_clear(Json(args): Json<WatchArgs>) -> Result<Json<Value>, Failure> {
    let rest = client(&args.server)?.with_token(args.token);
    let reply = rest
        .notify_clear(&args.network)
        .await
        .map_err(Failure::rest)?;
    Ok(Json(reply))
}

/// The door is `tazzina_doors::ignores`; this is the route and its body parser.
async fn ignores(Json(args): Json<WatchArgs>) -> Result<Json<Value>, Failure> {
    let answer = tazzina_doors::ignores(
        &args.server,
        &args.token,
        &args.network,
    )
    .await
    .map_err(Failure::from)?;
    Ok(Json(answer))
}

/// The door is `tazzina_doors::ignore_set`; this is the route and its body parser.
async fn ignore_set(Json(args): Json<IgnoreArgs>) -> Result<Json<Value>, Failure> {
    let answer = tazzina_doors::ignore_set(
        &args.server,
        &args.token,
        &args.network,
        &args.mask,
        args.text_pattern.as_deref(),
        args.watching,
    )
    .await
    .map_err(Failure::from)?;
    Ok(Json(answer))
}

/// The door is `tazzina_doors::read_cursor`; this is the route and its body parser.
async fn read_cursor(Json(args): Json<CursorArgs>) -> Result<Json<Value>, Failure> {
    let answer = tazzina_doors::read_cursor(
        &args.server,
        &args.token,
        &args.network,
        &args.channel,
        args.message_id,
    )
    .await
    .map_err(Failure::from)?;
    Ok(Json(answer))
}

#[derive(Deserialize)]
struct DirectoryArgs {
    server: String,
    token: String,
    network: String,
    limit: Option<u32>,
    cursor: Option<String>,
}

/// The door is `tazzina_doors::directory`; this is the route and its body parser.
async fn directory(Json(args): Json<DirectoryArgs>) -> Result<Json<Value>, Failure> {
    let answer = tazzina_doors::directory(
        &args.server,
        &args.token,
        &args.network,
        args.limit,
        args.cursor.as_deref(),
    )
    .await
    .map_err(Failure::from)?;
    Ok(Json(answer))
}

/// `GET /api/server-settings`: the operator's block, read-only.
#[derive(Deserialize)]
struct ServerSettingsArgs {
    server: String,
    token: String,
}

/// The door is `tazzina_doors::server_settings`; this is the route and its body parser.
async fn server_settings(Json(args): Json<ServerSettingsArgs>) -> Result<Json<Value>, Failure> {
    let answer = tazzina_doors::server_settings(
        &args.server,
        &args.token,
    )
    .await
    .map_err(Failure::from)?;
    Ok(Json(answer))
}

/// `POST …/directory/refresh`: ask for a fresh LIST scan. `202 {}` is the whole
/// answer — the scan is a background job and the `directory_*` pushes report it.
#[derive(Deserialize)]
struct DirectoryRefreshArgs {
    server: String,
    token: String,
    network: String,
}

/// The door is `tazzina_doors::directory_refresh`; this is the route and its body parser.
async fn directory_refresh(Json(args): Json<DirectoryRefreshArgs>) -> Result<Json<Value>, Failure> {
    let answer = tazzina_doors::directory_refresh(
        &args.server,
        &args.token,
        &args.network,
    )
    .await
    .map_err(Failure::from)?;
    Ok(Json(answer))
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

/// The door is `tazzina_doors::featured`; this is the route and its body parser.
async fn featured(Json(args): Json<FeaturedArgs>) -> Result<Json<Value>, Failure> {
    let answer = tazzina_doors::featured(
        &args.server,
        &args.token,
        &args.network,
    )
    .await
    .map_err(Failure::from)?;
    Ok(Json(answer))
}

/// The door is `tazzina_doors::archive`; this is the route and its body parser.
async fn archive(Json(args): Json<WatchArgs>) -> Result<Json<Value>, Failure> {
    let answer = tazzina_doors::archive(
        &args.server,
        &args.token,
        &args.network,
    )
    .await
    .map_err(Failure::from)?;
    Ok(Json(answer))
}

/// The door is `tazzina_doors::archive_purge`; this is the route and its body parser.
async fn archive_purge(Json(args): Json<ArchivePurgeArgs>) -> Result<Json<Value>, Failure> {
    let answer = tazzina_doors::archive_purge(
        &args.server,
        &args.token,
        &args.network,
        &args.target,
    )
    .await
    .map_err(Failure::from)?;
    Ok(Json(answer))
}

/// The door is `tazzina_doors::members`; this is the route and its body parser.
async fn members(Json(args): Json<MembersArgs>) -> Result<Json<Value>, Failure> {
    let answer = tazzina_doors::members(
        &args.server,
        &args.token,
        &args.network,
        &args.channel,
    )
    .await
    .map_err(Failure::from)?;
    Ok(Json(answer))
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
    // The join list comes from `core::live`, so the two shells cannot drift on which
    // windows a connection needs: `/boot`'s channels, the DMs in `heads`, and each
    // network's `$server`, once.
    // The room is shared with the routes: a page the reader scrolls back to is answered
    // from here while the rows are still held, and the lock is taken for one fold at a time
    // and never across an await.
    let room = Arc::new(Mutex::new(tazzina_core::live::Live::new(&args.user)));
    {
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
        // The ceiling counts the thread the reader has, and its first page came from
        // `/boot` (see `folded_lines` in `src-tauri`).
        live.seed(&boot);
    }
    rooms()
        .lock()
        .expect("the room registry was poisoned")
        .insert(args.user.clone(), Arc::clone(&room));
    let _registered = Registered(Arc::clone(&room), args.user.clone());
    let joined = {
        let mut live = room.lock().expect("the room lock was poisoned");
        live.hello(&tazzina_core::live::windows_of(&boot))
    };
    for topic in joined {
        if ws::send(&mut upstream, &Frame::join(topic, json!({})).with_ref(next_ref.to_string()))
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
                // A reply — a `ref` somebody is waiting on, and the `window_counts`
                // snapshot of a join — travels as it came. Every other frame is folded
                // here and the browser gets the answer: two folds of one frame would
                // double every count.
                // A reply travels as it came — it answers a `ref` somebody waits on —
                // but a channel subscription's `window_counts` snapshot is folded here,
                // beside it, and sent as its own `applied` line: the counters are the
                // session's and the webview no longer derives them.
                if frame.reply().is_some() {
                    let snapshot = {
                        let mut live = room.lock().expect("the room lock was poisoned");
                        live.reply(&frame.topic, &frame.payload)
                    };
                    if let Some(snapshot) = snapshot {
                        let snapshot = tazzina_doors::dress(json!(snapshot));
                        let line = json!({
                            "type": "applied",
                            "topic": frame.topic,
                            "event": frame.event,
                            "applied": snapshot,
                        });
                        if browser.send(say(line)).await.is_err() {
                            break;
                        }
                    }
                }
                let line = if frame.reply().is_some() {
                    json!({
                        "type": "reply",
                        "topic": frame.topic,
                        "event": frame.event,
                        "payload": frame.payload,
                        "ref": frame.reference,
                    })
                } else {
                    let applied = {
                        let mut live = room.lock().expect("the room lock was poisoned");
                        live.apply(&frame.topic, &frame.payload)
                    };
                    // Rows travel resolved: see `tazzina_doors::with_mirc`.
                    let applied = tazzina_doors::dress(json!(applied));
                    json!({
                        "type": "applied",
                        "topic": frame.topic,
                        "event": frame.event,
                        "applied": applied,
                    })
                };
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
                                // Registered in the session as well, or the `leave`
                                // below finds nothing to forget and sends no `phx_leave`:
                                // the two halves were one call apart and only the Tauri
                                // relay did both.
                                // Registered in the session as well, or the `leave` below
                                // finds nothing to forget and sends no `phx_leave`: the two
                                // halves were one call apart and only the Tauri relay did
                                // both. The lock is taken and released before anything is
                                // written — a guard held across an `await` makes the whole
                                // relay future non-`Send`.
                                let owed = {
                                    let mut live =
                                        room.lock().expect("the room lock was poisoned");
                                    live.subscribe(slug, window);
                                    live.drain_topics()
                                };
                                for topic in owed {
                                    // The window itself is the join below; what this adds is
                                    // the `$server` topic a network's first window owes.
                                    if topic == event::channel_topic(&args.user, slug, window) {
                                        continue;
                                    }
                                    let owed_ref = next_ref.to_string();
                                    next_ref += 1;
                                    let _ = ws::send(
                                        &mut upstream,
                                        &Frame::join(topic, json!({})).with_ref(owed_ref),
                                    )
                                    .await;
                                }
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
                        if value.get("type").and_then(Value::as_str) == Some("leave") {
                            // The mirror of `open`, and the one this relay never had: a
                            // window that went away kept its topic, so the server went
                            // on feeding a window nobody draws.
                            if let (Some(slug), Some(window)) = (
                                value.get("network").and_then(Value::as_str),
                                value.get("window").and_then(Value::as_str),
                            ) {
                                let topic = event::channel_topic(&args.user, slug, window);
                                let current = {
                                    let mut live =
                                        room.lock().expect("the room lock was poisoned");
                                    live.forget(slug, window).is_some()
                                };
                                if current {
                                    let reference = next_ref.to_string();
                                    next_ref += 1;
                                    let _ = ws::send(
                                        &mut upstream,
                                        &Frame::leave(topic).with_ref(reference),
                                    )
                                    .await;
                                }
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

fn client(server: &str) -> Result<Rest, Failure> {
    tazzina_doors::client(server).map_err(Failure::from)
}

/// A refusal the UI can print: the message is meant to be read, so the status
/// distinguishes "the address is wrong" from "the server said no".
struct Failure(StatusCode, String);

impl From<tazzina_doors::Refusal> for Failure {
    /// A door's refusal knows the status the server chose; the transport's only
    /// job is to keep it instead of flattening every refusal into one number.
    ///
    /// A **success** code is the one thing it may not keep. On this transport the
    /// status is the only word that says «refusal» — `ui/src/api.ts::call` reads it,
    /// which is what Tauri's rejected `Err` is on the other side — and the core still
    /// calls a legacy `2xx` login body with an `error` token a refusal
    /// (`rest::login_step_of` answers `status: 202`). Handed over as it stands, that
    /// refusal would arrive looking like an answer: a login with no token. It is a
    /// server answering a shape this client reads as a refusal, which is the 502 that
    /// already means «answered badly».
    fn from(refusal: tazzina_doors::Refusal) -> Self {
        let status =
            StatusCode::from_u16(refusal.status).unwrap_or(StatusCode::BAD_REQUEST);
        let status = if status.is_success() { StatusCode::BAD_GATEWAY } else { status };
        Self(status, refusal.message)
    }
}

impl Failure {
    fn rest(error: RestError) -> Self {
        Self(StatusCode::BAD_GATEWAY, error.detail())
    }
}

impl IntoResponse for Failure {
    fn into_response(self) -> Response {
        (self.0, Json(json!({ "error": self.1 }))).into_response()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The push label has **two** meanings on the wire, and the browser's body had one:
    /// absent leaves the stored name alone, `null` clears it. Collapsed into a bare
    /// `Option`, every request that never mentioned the label cleared it.
    #[test]
    fn a_push_label_keeps_absent_and_null_apart() {
        let absent: PushArgs =
            serde_json::from_value(json!({"server": "s", "kind": "rename", "id": "3"}))
                .expect("a body that does not name the label");
        assert_eq!(absent.label, None, "absent is not a value");

        let cleared: PushArgs =
            serde_json::from_value(json!({"server": "s", "kind": "rename", "id": "3",
                                          "label": null}))
            .expect("a null is an answer");
        assert_eq!(cleared.label, Some(None), "null clears");

        let named: PushArgs =
            serde_json::from_value(json!({"server": "s", "kind": "rename", "id": "3",
                                          "label": "portatile"}))
            .expect("a name is a name");
        assert_eq!(named.label, Some(Some("portatile".to_string())));
    }

    /// The watch list's remove is **one door with two requests**, and only the presence
    /// of `nick` tells them apart: `tazzina_doors::notify_remove` takes `Option<&str>`, a
    /// nick removes that row and nothing clears the whole list (`DELETE …/notify`). The
    /// Tauri command parses `Option<String>`, so a required field here was the browser's
    /// «svuota la lista» refusing to exist — serde said 422 before the door was called.
    #[test]
    fn a_watch_list_remove_takes_a_nick_or_the_clear() {
        let one: NotifyRemoveArgs = serde_json::from_value(json!({
            "server": "https://grappa.example",
            "token": "tok",
            "network": "azzurra",
            "nick": "anna",
        }))
        .expect("a nick is a remove");
        assert_eq!(one.nick.as_deref(), Some("anna"));

        let all: NotifyRemoveArgs = serde_json::from_value(json!({
            "server": "https://grappa.example",
            "token": "tok",
            "network": "azzurra",
        }))
        .expect("no nick is the clear");
        assert_eq!(all.nick, None);
    }

    /// A refusal is the **status**: this is the rule `ui/src/api.ts::call` reads on
    /// the browser side, and the one Tauri's `Err` is on the other. If a door ever
    /// answered a refusal with a 2xx, that side would read the body as an answer — so
    /// a success code is spent on the way out.
    #[test]
    fn a_refusal_keeps_its_own_code_and_never_answers_a_success() {
        let unauthorised = Failure::from(tazzina_doors::Refusal::new(401, "invalid_credentials"));
        assert_eq!(unauthorised.0, StatusCode::UNAUTHORIZED);
        assert_eq!(unauthorised.1, "invalid_credentials");

        // `rest::login_step_of` refuses a legacy `2xx` body with an `error` token at
        // `status: 202`: a refusal that must not arrive looking like a login.
        let legacy = Failure::from(tazzina_doors::Refusal::new(202, "two_factor_required"));
        assert!(!legacy.0.is_success(), "{:?} is an answer, not a refusal", legacy.0);
        assert_eq!(legacy.0, StatusCode::BAD_GATEWAY);
        assert_eq!(legacy.1, "two_factor_required");
    }
}
