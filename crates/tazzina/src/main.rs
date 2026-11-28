//! `tazzina` — a grappa desktop client.
//!
//! Milestone 0: the wire, on the wire. This binary drives `tazzina-core` from a
//! terminal so the protocol can be proven before any pixel exists: fetch the
//! instance config, log in, read the boot payload, and stream the user topic
//! with a real heartbeat.

use std::path::PathBuf;
use std::process::ExitCode;
use std::time::Duration;

use anyhow::{bail, Context, Result};
use clap::{Parser, Subcommand};
use serde_json::json;
use tazzina_core::event::{self, Event};
use tazzina_core::phoenix::{Frame, Reply};
use tazzina_core::rest::{Rest, RestError};
use tazzina_core::ws::{self, Connect};
use url::Url;

/// Sit on the user topic long enough for a heartbeat to matter.
const HEARTBEAT: Duration = Duration::from_secs(30);

#[derive(Parser)]
#[command(
    name = "tazzina",
    version,
    about = "grappa desktop client — core probe (milestone 0)",
    long_about = "Drives the grappa wire from a terminal: config, login, boot, and a \
                  live tail of the user topic with Phoenix heartbeats."
)]
struct Cli {
    /// Base URL of the grappa instance.
    #[arg(
        long,
        env = "TAZZINA_SERVER",
        default_value = "https://irc.sindro.me",
        global = true
    )]
    server: Url,

    /// Per-client bearer token. Falls back to $TAZZINA_TOKEN, then the token file.
    #[arg(long, env = "TAZZINA_TOKEN", global = true)]
    token: Option<String>,

    /// Declare a client protocol version on the socket (omit = "treat me as current").
    #[arg(long, env = "TAZZINA_CLIENT_PROTO", global = true)]
    client_proto: Option<u32>,

    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// GET /api/config — identity, protocol floor, push capability.
    Config,
    /// POST /auth/login, then store the bearer in the token file.
    Login {
        /// Nick or email.
        identifier: String,
        /// Password, or a per-client token minted from a browser session.
        #[arg(long, env = "TAZZINA_PASSWORD", hide_env_values = true)]
        password: String,
    },
    /// GET /me — read cursors, unread counts, badge.
    Me,
    /// GET /boot — networks, channels, newest page per channel.
    Boot,
    /// Join the user topic and print events as they arrive.
    Tail {
        /// Account the topics are rooted at. Defaults to what GET /me reports.
        #[arg(long)]
        user: Option<String>,
        /// One line of JSON per event, verbatim.
        #[arg(long)]
        json: bool,
        /// Only scrollback rows, no window state or cursors.
        #[arg(long)]
        messages_only: bool,
    },
}

#[tokio::main]
async fn main() -> ExitCode {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_env("TAZZINA_LOG")
                .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info")),
        )
        .with_writer(std::io::stderr)
        .init();

    match run().await {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("tazzina: {error:#}");
            ExitCode::FAILURE
        }
    }
}

async fn run() -> Result<()> {
    let cli = Cli::parse();
    let rest = Rest::new(cli.server.clone())?.with_client_id(installation_id());

    match &cli.command {
        Command::Config => {
            let config = rest.config().await?;
            println!("server           {}", config.server);
            println!("release          {}", config.version);
            println!(
                "protocol         {} (floor {})",
                config.protocol_version, config.min_protocol_version
            );
            println!(
                "push             {}",
                config
                    .push_content_encoding
                    .as_deref()
                    .unwrap_or("(absent: too old for self-contained payloads)")
            );
            let missing = config.missing();
            if missing.is_empty() {
                println!(
                    "features         all {} known floors met",
                    tazzina_core::proto::FEATURES.len()
                );
            } else {
                println!("features         missing:");
                for feature in missing {
                    println!("  - {} (needs protocol >= {})", feature.name, feature.since);
                }
            }
        }

        Command::Login {
            identifier,
            password,
        } => {
            let login = rest.login(identifier, password).await.map_err(hint)?;
            let who = match &login.subject {
                Some(tazzina_core::wire::Subject::User { name, .. }) => name.clone(),
                Some(tazzina_core::wire::Subject::Visitor { id, .. }) => format!("visitor {id}"),
                _ => "(soggetto sconosciuto)".to_string(),
            };
            println!("subject          {who}");
            match write_token(&login.token) {
                Ok(path) => println!("token            stored in {} (0600)", path.display()),
                Err(error) => println!("token            {}\n({error})", login.token),
            }
        }

        Command::Me => {
            let me = authed(&cli, &rest).await?.me().await.map_err(hint)?;
            println!("{}", serde_json::to_string_pretty(&me)?);
        }

        Command::Boot => {
            let boot = authed(&cli, &rest).await?.boot().await.map_err(hint)?;
            println!("{}", serde_json::to_string_pretty(&boot)?);
        }

        Command::Tail {
            user,
            json,
            messages_only,
        } => {
            tail(&cli, user.as_deref(), *json, *messages_only).await?;
        }
    }

    Ok(())
}

async fn tail(cli: &Cli, user: Option<&str>, as_json: bool, messages_only: bool) -> Result<()> {
    let token = resolved_token(cli).context(
        "no token: mint a per-client token from a browser session (POST /me/client-tokens) \
         and pass it with --token, TAZZINA_TOKEN, or the token file",
    )?;
    let rest = Rest::new(cli.server.clone())?
        .with_client_id(installation_id())
        .with_token(token.clone());
    let config = rest.config().await.map_err(hint)?;
    eprintln!(
        "{} v{} · protocol {} · floor {}",
        config.server, config.version, config.protocol_version, config.min_protocol_version
    );
    if let Some(declared) = cli.client_proto {
        if !config.accepts_client_declaring(declared) {
            bail!(
                "this server refuses a client declaring protocol {declared}: the floor is {}",
                config.min_protocol_version
            );
        }
    }

    let user = match user {
        Some(user) => user.to_string(),
        None => account_from_me(&rest).await?,
    };

    let (mut sink, mut stream) = ws::connect(&Connect {
        base: &cli.server,
        token: &token,
        client_proto: cli.client_proto,
    })
    .await
    .map_err(hint_ws)?;

    let topic = event::user_topic(&user);
    eprintln!("joined topic     {topic}");
    ws::send(
        &mut sink,
        &Frame::join(topic.clone(), json!({})).with_ref("1"),
    )
    .await?;

    // Messages do not arrive on the user topic: they arrive on each channel's
    // own topic. A client that joins only the user topic sees window state and
    // never a line of traffic, which is the mistake this avoids.
    let boot = rest.boot().await.map_err(hint)?;
    let mut next_ref = 2;
    for (network, channels) in &boot.channels {
        for channel in channels {
            let channel_topic = event::channel_topic(&user, network, &channel.name);
            eprintln!("joining          {channel_topic}");
            ws::send(
                &mut sink,
                &Frame::join(channel_topic, json!({})).with_ref(next_ref.to_string()),
            )
            .await?;
            next_ref += 1;
        }
    }

    let mut heartbeat = tokio::time::interval(HEARTBEAT);
    heartbeat.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    let shutdown = tokio::signal::ctrl_c();
    tokio::pin!(shutdown);

    loop {
        tokio::select! {
            _ = heartbeat.tick() => {
                ws::send(&mut sink, &Frame::heartbeat()).await?;
            }
            _ = &mut shutdown => {
                eprintln!("closing");
                break;
            }
            frame = ws::next_frame(&mut stream) => {
                match frame {
                    None => {
                        eprintln!("socket closed by the server");
                        break;
                    }
                    Some(Err(error)) => {
                        eprintln!("frame error: {error}");
                        break;
                    }
                    Some(Ok(frame)) => handle(&frame, as_json, messages_only),
                }
            }
        }
    }

    Ok(())
}

fn handle(frame: &Frame, as_json: bool, messages_only: bool) {
    if let Some(reply) = frame.reply() {
        match reply {
            Reply::Ok(response) => eprintln!("join ok          {response}"),
            Reply::Error(response) => eprintln!("join refused     {response}"),
        }
        return;
    }

    match frame.event.as_str() {
        "event" => {
            let Some(event) = Event::decode(&frame.payload) else {
                eprintln!("undecodable event on {}: {}", frame.topic, frame.payload);
                return;
            };
            if messages_only && event.kind != "message" {
                return;
            }
            if as_json {
                println!("{}", serde_json::to_string(&event.data).unwrap_or_default());
            } else {
                println!(
                    "{:<7} {:<26} {}",
                    if event.is_handled() { "" } else { "new" },
                    event.kind,
                    summary(&event)
                );
            }
        }
        "phx_error" | "phx_close" => {
            eprintln!("{} on {}", frame.event, frame.topic);
        }
        other => eprintln!("{other} on {}: {}", frame.topic, frame.payload),
    }
}

/// Best-effort one-liner. Field names here are guesses until a real sample
/// lands: `--json` is the honest view, this is the readable one.
fn summary(event: &Event) -> String {
    // A `message` frame nests the row: `{"kind": "message", "message": {…}}`.
    // Reading only the top level would print an empty line for every message.
    if let Some(row) = event.data.get("message").and_then(serde_json::Value::as_object) {
        let read = |key: &str| row.get(key).and_then(serde_json::Value::as_str).unwrap_or("");
        let body: String = read("body").chars().take(80).collect();
        return format!("{} {} {}", read("channel"), read("sender"), body);
    }

    let window = event
        .str("channel")
        .or_else(|| event.str("target"))
        .or_else(|| event.str("peer"))
        .unwrap_or("-");
    let from = event
        .str("from")
        .or_else(|| event.str("nick"))
        .or_else(|| event.str("sender"))
        .unwrap_or("-");
    let body = event
        .str("body")
        .or_else(|| event.str("text"))
        .or_else(|| event.str("detail"))
        .unwrap_or("");
    let body: String = body.chars().take(80).collect();
    format!("{window} {from} {body}")
}

async fn authed(cli: &Cli, base: &Rest) -> Result<Rest> {
    let token = resolved_token(cli).context(
        "no token: mint a per-client token from a browser session and pass it with \
         --token, TAZZINA_TOKEN, or the token file",
    )?;
    Ok(base.clone().with_token(token.to_string()))
}

async fn account_from_me(rest: &Rest) -> Result<String> {
    let me = rest.me().await.map_err(hint)?;
    for candidate in [
        me.pointer("/subject/nick"),
        me.pointer("/subject/username"),
        me.pointer("/nick"),
    ] {
        if let Some(nick) = candidate.and_then(serde_json::Value::as_str) {
            return Ok(nick.to_string());
        }
    }
    bail!("cannot find the account nick in GET /me, pass --user <nick>. Body: {me}")
}

/// Turn the documented refusals into the sentence a human needs.
fn hint(error: RestError) -> anyhow::Error {
    match &error {
        RestError::Api(api) if api.is_client_token_scope() => anyhow::anyhow!(
            "this operation needs a browser session: a per-client token can chat, not administer \
             (http {} {})",
            api.status,
            api.body
        ),
        RestError::Api(api) if api.is_upgrade_required() => match api.protocol_floor() {
            Some((version, floor)) => anyhow::anyhow!(
                "the server refused this client as too old: it speaks {version}, the floor is {floor}"
            ),
            None => anyhow::anyhow!("upgrade required: {api}"),
        },
        RestError::Api(api) if api.is_bad_credential() => anyhow::anyhow!(
            "credential refused (401 invalid_credentials): the token was revoked, or is not one"
        ),
        _ => anyhow::anyhow!("{error}"),
    }
}

/// The socket is where a credential really gets judged: a REST call with a bad
/// token answers 401 with a token, while the upgrade answers with a bare status.
fn hint_ws(error: ws::WsError) -> anyhow::Error {
    match error.status() {
        Some(403) => anyhow::anyhow!(
            "the socket refused the credential (403): the token was revoked, or is not a \
             per-client token"
        ),
        Some(426) => anyhow::anyhow!(
            "the socket refused this client as too old (426): the server's floor is above the \
             protocol version declared"
        ),
        Some(status) if (500..600).contains(&status) => anyhow::anyhow!(
            "the socket answered {status} on the upgrade. A 5xx here is a server exception, and the \
             likeliest cause is a malformed upgrade request rather than a bad credential: check the \
             bearer once (it must be base64 in the subprotocol) before blaming the server"
        ),
        Some(status) => anyhow::anyhow!("the socket upgrade failed with {status}"),
        None => anyhow::anyhow!("{error}"),
    }
}

fn token_path() -> Option<PathBuf> {
    let base = std::env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|home| PathBuf::from(home).join(".config")))?;
    Some(base.join("tazzina").join("token"))
}

fn read_token_file() -> Option<String> {
    let token = std::fs::read_to_string(token_path()?).ok()?;
    let token = token.trim().to_string();
    (!token.is_empty()).then_some(token)
}

fn write_token(token: &str) -> Result<PathBuf> {
    let path = token_path().context("no XDG_CONFIG_HOME and no HOME: nothing to write to")?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    std::fs::write(&path, token)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600))?;
    }
    Ok(path)
}

/// One installation id, kept next to the token: the server's per-(client,
/// network) cap should not see a new device on every launch.
fn installation_id() -> String {
    let path = token_path()
        .map(|path| path.with_file_name("client-id"))
        .unwrap_or_else(|| PathBuf::from(".tazzina-client-id"));
    if let Ok(existing) = std::fs::read_to_string(&path) {
        let existing = existing.trim();
        if uuid_like(existing) {
            return existing.to_string();
        }
    }
    let fresh = uuid::Uuid::new_v4().to_string();
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let _ = std::fs::write(&path, &fresh);
    fresh
}

fn uuid_like(value: &str) -> bool {
    let groups: Vec<&str> = value.split('-').collect();
    groups.len() == 5
        && groups.iter().map(|group| group.len()).eq([8, 4, 4, 4, 12])
        && value.chars().all(|c| c.is_ascii_hexdigit() || c == '-')
}

fn resolved_token(cli: &Cli) -> Option<String> {
    cli.token.clone().or_else(read_token_file)
}
