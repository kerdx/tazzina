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
use axum::routing::post;
use axum::{Json, Router};
use clap::Parser;
use serde::Deserialize;
use serde_json::{json, Value};
use tazzina_core::rest::{Rest, RestError};
use tazzina_core::wire::{Boot, Subject};
use tower_http::cors::CorsLayer;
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
        .route("/dev/boot", post(boot))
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

async fn login(Json(args): Json<LoginArgs>) -> Result<Json<Value>, Failure> {
    let rest = client(&args.server)?;
    let reply = rest
        .login(&args.identifier, &args.password)
        .await
        .map_err(Failure::rest)?;
    // The subject is re-spelled here rather than serialised from the enum: a
    // `#[serde(other)]` fallback has no JSON form worth inventing.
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
    Ok(Json(json!({ "token": reply.token, "subject": subject })))
}

async fn boot(Json(args): Json<BootArgs>) -> Result<Json<Boot>, Failure> {
    let rest = client(&args.server)?.with_token(args.token);
    let payload = rest.boot().await.map_err(Failure::rest)?;
    Ok(Json(payload))
}

fn client(server: &str) -> Result<Rest, Failure> {
    let base = Url::parse(server.trim())
        .map_err(|error| Failure::blunt(format!("indirizzo non valido: {error}")))?;
    Rest::new(base).map_err(|error| Failure::blunt(error.to_string()))
}

/// A refusal the UI can print: the message is meant to be read, so the status
/// distinguishes "the address is wrong" from "the server said no".
struct Failure(StatusCode, String);

impl Failure {
    fn blunt(message: String) -> Self {
        Self(StatusCode::BAD_REQUEST, message)
    }

    fn rest(error: RestError) -> Self {
        Self(StatusCode::BAD_GATEWAY, format!("{error}"))
    }
}

impl IntoResponse for Failure {
    fn into_response(self) -> Response {
        (self.0, Json(json!({ "error": self.1 }))).into_response()
    }
}
