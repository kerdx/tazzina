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
use tazzina_core::command::Command as Irc;
use tazzina_core::phoenix::Frame;
use tazzina_core::rest::{Rest, RestError};
use tazzina_core::wire::{Boot, Subject};
use tower_http::cors::CorsLayer;
use tazzina_core::event;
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
struct MembersArgs {
    server: String,
    token: String,
    network: String,
    channel: String,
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
        .route("/dev/boot", post(boot))
        .route("/dev/send", post(send))
        .route("/dev/members", post(members))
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

async fn send(Json(args): Json<SendArgs>) -> Result<Json<Value>, Failure> {
    let rest = client(&args.server)?.with_token(args.token);
    let row = rest
        .send_message(&args.network, &args.channel, &args.body)
        .await
        .map_err(Failure::rest)?;
    Ok(Json(json!({ "row": row })))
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
    for (slug, channels) in &boot.channels {
        for channel in channels {
            joins.push((
                event::channel_topic(&args.user, slug, &channel.name),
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
                        if value.get("type").and_then(Value::as_str) != Some("verb") {
                            continue;
                        }
                        let Some(command) = verb_from(&value) else {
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

/// The browser's verbs are the six grants plus `kick`/`ban`/`unban`: the ones a
/// member menu and a slash command actually need. Anything else is a `raw` line,
/// which is the CLI's job, not a webview's.
fn verb_from(value: &Value) -> Option<Irc> {
    let network = value.get("network")?.as_i64()?;
    let event = value.get("event")?.as_str()?;
    let payload = value.get("payload")?;
    let text = |key: &str| payload.get(key).and_then(Value::as_str).map(str::to_string);
    let list = || {
        payload
            .get("nicks")
            .and_then(Value::as_array)
            .map(|items| {
                items
                    .iter()
                    .filter_map(Value::as_str)
                    .map(str::to_string)
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default()
    };
    Some(match event {
        "op" | "deop" | "halfop" | "dehalfop" | "voice" | "devoice" => Irc::Grant {
            network,
            channel: text("channel")?,
            grant: tazzina_core::command::Grant::from_word(event)?,
            nicks: list(),
        },
        "kick" => Irc::Kick {
            network,
            channel: text("channel")?,
            nick: text("nick")?,
            reason: text("reason").unwrap_or_default(),
        },
        "ban" => Irc::Ban {
            network,
            channel: text("channel")?,
            mask: text("mask")?,
        },
        "unban" => Irc::Unban {
            network,
            channel: text("channel")?,
            mask: text("mask")?,
        },
        "mode" => Irc::Mode {
            network,
            target: text("target")?,
            modes: text("modes")?,
            params: list(),
        },
        "topic" => Irc::Topic {
            network,
            channel: text("channel")?,
            text: text("text"),
        },
        _ => return None,
    })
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
