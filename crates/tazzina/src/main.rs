//! `tazzina` — a grappa desktop client.
//!
//! Milestone 0: the wire, on the wire. This binary drives `tazzina-core` from a
//! terminal so the protocol can be proven before any pixel exists: fetch the
//! instance config, log in, read the boot payload, and stream the user topic
//! with a real heartbeat.

use std::io::Write;
use std::path::PathBuf;
use std::process::ExitCode;
use std::time::Duration;

use anyhow::{bail, Context, Result};
use clap::{Parser, Subcommand};
use serde_json::json;
use tazzina_core::command::{self, Command as Irc, Grant};
use tazzina_core::event::{self, Event};
use tazzina_core::phoenix::{Frame, Reply};
use tazzina_core::rest::{Cursor, Rest, RestError};
use tazzina_core::userhost;
use tazzina_core::wire::{Network, Subject};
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

    /// Network slug for a verb. Optional when the account has exactly one.
    #[arg(long, env = "TAZZINA_NETWORK", global = true)]
    network: Option<String>,

    /// How long to listen for what the ircd answers after a verb, in ms.
    /// The reply only says "accepted"; the effect arrives as an event.
    #[arg(long, default_value_t = 1200, global = true)]
    watch: u64,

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
    /// One page of scrollback, newest first — the `?before=` door the thread pages with.
    History {
        /// Channel, with its `#`: `#tazzina`.
        channel: String,
        /// Rows older than this id. One cursor at a time, like the server.
        #[arg(long, conflicts_with_all = ["after", "around", "before_time", "after_time", "around_time"])]
        before: Option<i64>,
        /// Rows newer than this id — resuming a gap.
        #[arg(long, conflicts_with_all = ["around", "before_time", "after_time", "around_time"])]
        after: Option<i64>,
        /// Rows straddling this id, half either side.
        #[arg(long, conflicts_with_all = ["before_time", "after_time", "around_time"])]
        around: Option<i64>,
        /// Rows strictly older than this `server_time`, in epoch **milliseconds**
        /// (the number a row carries, unconverted).
        #[arg(long, conflicts_with_all = ["after_time", "around_time"])]
        before_time: Option<i64>,
        /// Rows strictly newer than this epoch-ms `server_time`.
        #[arg(long, conflicts_with = "around_time")]
        after_time: Option<i64>,
        /// Rows straddling this epoch-ms `server_time`.
        #[arg(long)]
        around_time: Option<i64>,
        /// The page size. The server caps it at 200.
        #[arg(long, default_value_t = 30)]
        limit: u32,
    },
    /// How many rows sit after an id — `GET …/messages/count` (§5e).
    Count {
        /// Channel, with its `#`: `#tazzina`.
        channel: String,
        /// The anchor id; `0` means from the beginning.
        #[arg(long, default_value_t = 0)]
        after: i64,
        /// Saturate at this many. A capped answer carries no display split.
        #[arg(long)]
        cap: Option<u32>,
    },
    /// Send a PRIVMSG through the REST send door and print the echo row.
    Send {
        /// Channel, with its `#`: `#tazzina`.
        channel: String,
        /// The message body.
        text: String,
    },
    /// /op — MODE #chan +o <nicks…>.
    Op { channel: String, nicks: Vec<String> },
    /// /deop — MODE #chan -o <nicks…>.
    Deop { channel: String, nicks: Vec<String> },
    /// /halfop — half-op has no verb of its own: this is MODE #chan +h.
    Halfop { channel: String, nicks: Vec<String> },
    /// /dehalfop — MODE #chan -h <nicks…>.
    Dehalfop { channel: String, nicks: Vec<String> },
    /// /voice — MODE #chan +v <nicks…>.
    Voice { channel: String, nicks: Vec<String> },
    /// /devoice — MODE #chan -v <nicks…>.
    Devoice { channel: String, nicks: Vec<String> },
    /// /kick — KICK #chan nick :reason.
    Kick {
        channel: String,
        nick: String,
        #[arg(default_value = "")]
        reason: String,
    },
    /// /ban — MODE #chan +b <mask>. A bare nick is expanded to a mask server-side.
    Ban { channel: String, mask: String },
    /// /unban — MODE #chan -b <mask>.
    Unban { channel: String, mask: String },
    /// /mode — MODE <target> <modes> [params…].
    Mode {
        target: String,
        modes: String,
        params: Vec<String>,
    },
    /// /topic — TOPIC #chan :text. With no text, clears it (irssi's /topic -delete).
    Topic {
        channel: String,
        text: Option<String>,
    },
    /// /invite — INVITE nick #chan.
    Invite { channel: String, nick: String },
    /// /userhost — ask the server's own userhost cache about one nick:
    /// `resolve_userhost {network_id, nick}`. It **answers the caller**, so the
    /// reply is what prints here: `user` and `host`, or `not_cached` — the
    /// fail-closed refusal a ban-mask builder shows instead of guessing a host.
    Userhost { nick: String },

    /// The E2E engine, driven from a pipe: `e2e_message` frames in, the rows the
    /// engine made of them out.
    ///
    /// One JSON object per line on stdin, exactly as the push carries it. The engine
    /// is `tazzina_core::e2e_engine` — the same one both other shells call — and this
    /// verb is how it is exercised without a screen: it acks what it read, posts the
    /// `nack`s the rest owes, and writes the ratchet back under `--profile`.
    E2eOpen {
        /// The identity profile: one per server, account and network.
        #[arg(long)]
        profile: String,
        /// The network the frames name, for the ack and the nack routes.
        #[arg(long, env = "TAZZINA_NETWORK")]
        network: String,
    },
    /// /recover — «recupera l'identità» (#581): `recover {network_id}`, no
    /// arguments. It acks at once and the sequence (IDENTIFY → `+r` → NICK →
    /// RECOVER/RELEASE → NICK) arrives as `recover_progress` rows and one
    /// `recover_result`, both naming the network by **slug**. Watching is how a
    /// caller sees the steps, so `--watch` is worth more here than anywhere.
    Recover,
    /// /oper — the ircd's own OPER: `{network_id, name, password}`. The ircd
    /// answers with its numerics (381 up, 464/491 refused), which arrive as
    /// `$server` rows; the verb itself only says it was accepted.
    Oper {
        /// The O:line's name.
        name: String,
        /// Its password. `--password` rather than a prompt, matching `login`:
        /// the CLI is not a shell and a prompt reading from a pipe would hang.
        #[arg(long, env = "TAZZINA_OPER_PASSWORD")]
        password: String,
    },
    /// /visibility — tell the server whether this tab is in the foreground. The
    /// one verb with no network: it is about the socket, not a connection.
    /// `--hidden` rather than a value, because the interesting case is the one a
    /// page never gets to write twice: two states, one flag.
    Visibility {
        /// Report «hidden» instead of «visible».
        #[arg(long)]
        hidden: bool,
    },
    /// /closing — the pagehide hint: «this client is going away now», so the
    /// server fires `:ws_all_hidden` at once instead of after its 30 s debounce.
    Closing,
    /// One raw IRC line, verbatim: the escape hatch, and the server's call.
    Raw { line: String },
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

        Command::History {
            channel,
            before,
            after,
            around,
            before_time,
            after_time,
            around_time,
            limit,
        } => {
            let rest = authed(&cli, &rest).await?;
            let boot = rest.boot().await.map_err(hint)?;
            let network = pick_network(&boot, cli.network.as_deref())?;
            let cursor = [
                *before,
                *after,
                *around,
                *before_time,
                *after_time,
                *around_time,
            ];
            let cursor = match cursor {
                [Some(id), None, None, None, None, None] => Some(Cursor::Before(id)),
                [None, Some(id), None, None, None, None] => Some(Cursor::After(id)),
                [None, None, Some(id), None, None, None] => Some(Cursor::Around(id)),
                [None, None, None, Some(t), None, None] => Some(Cursor::BeforeTime(t)),
                [None, None, None, None, Some(t), None] => Some(Cursor::AfterTime(t)),
                [None, None, None, None, None, Some(t)] => Some(Cursor::AroundTime(t)),
                [None, None, None, None, None, None] => None,
                // clap refuses the combinations above; this arm is the compiler's
                // proof that a seventh case cannot be reached by accident.
                _ => unreachable!("one cursor at a time, refused by clap"),
            };
            let rows = rest
                .history(
                    &network.slug,
                    channel,
                    tazzina_core::rest::Page {
                        cursor,
                        limit: Some(*limit),
                    },
                )
                .await
                .map_err(hint)?;
            println!("{} rows, newest first", rows.len());
            for row in rows.iter().rev() {
                println!(
                    "{:>8}  {:>6}  {:<12}  {}",
                    row.id,
                    row.server_time / 1000,
                    row.sender,
                    row.body.clone().unwrap_or_default()
                );
            }
        }

        Command::Count {
            channel,
            after,
            cap,
        } => {
            let rest = authed(&cli, &rest).await?;
            let boot = rest.boot().await.map_err(hint)?;
            let network = pick_network(&boot, cli.network.as_deref())?;
            let counted = rest
                .message_count(&network.slug, channel, *after, *cap)
                .await
                .map_err(hint)?;
            match (counted.messages, counted.events) {
                (Some(messages), Some(events)) => println!(
                    "{} rows after {}: {messages} messages, {events} events",
                    counted.count, after
                ),
                // A capped answer is the threshold alone: no split was asked, so
                // there is none to print and none to invent as a zero.
                _ => println!("{} rows after {} (capped)", counted.count, after),
            }
        }

        Command::Send { channel, text } => {
            let rest = authed(&cli, &rest).await?;
            let boot = rest.boot().await.map_err(hint)?;
            let network = pick_network(&boot, cli.network.as_deref())?;
            let row = rest
                .send_message(&network.slug, channel, text)
                .await
                .map_err(hint)?;
            if row.is_null() {
                println!("202 accepted     no echo row: {channel} is a services target");
            } else {
                println!("201 created      id {} on {}", row["id"], row["channel"]);
                println!(
                    "                 {} · {}",
                    row["sender"].as_str().unwrap_or("-"),
                    row["body"].as_str().unwrap_or(text)
                );
                println!(
                    "                 the echo is grappa's; the network's own copy arrives as an \
                     event on the channel topic"
                );
            }
        }

        Command::Op { channel, nicks } => push(&cli, &rest, channel, Grant::Op, nicks).await?,
        Command::Deop { channel, nicks } => push(&cli, &rest, channel, Grant::Deop, nicks).await?,
        Command::Halfop { channel, nicks } => {
            push(&cli, &rest, channel, Grant::Halfop, nicks).await?
        }
        Command::Dehalfop { channel, nicks } => {
            push(&cli, &rest, channel, Grant::Dehalfop, nicks).await?
        }
        Command::Voice { channel, nicks } => {
            push(&cli, &rest, channel, Grant::Voice, nicks).await?
        }
        Command::Devoice { channel, nicks } => {
            push(&cli, &rest, channel, Grant::Devoice, nicks).await?
        }

        Command::Kick {
            channel,
            nick,
            reason,
        } => {
            let command = |network: i64| Irc::Kick {
                network,
                channel: channel.clone(),
                nick: nick.clone(),
                reason: reason.clone(),
            };
            send_verb(&cli, &rest, Some(channel.as_str()), command).await?;
        }

        Command::Ban { channel, mask } => {
            let command = |network: i64| Irc::Ban {
                network,
                channel: channel.clone(),
                mask: mask.clone(),
            };
            send_verb(&cli, &rest, Some(channel.as_str()), command).await?;
        }

        Command::Unban { channel, mask } => {
            let command = |network: i64| Irc::Unban {
                network,
                channel: channel.clone(),
                mask: mask.clone(),
            };
            send_verb(&cli, &rest, Some(channel.as_str()), command).await?;
        }

        Command::Mode {
            target,
            modes,
            params,
        } => {
            let command = |network: i64| Irc::Mode {
                network,
                target: target.clone(),
                modes: modes.clone(),
                params: params.clone(),
            };
            send_verb(&cli, &rest, Some(target.as_str()), command).await?;
        }

        Command::Topic { channel, text } => {
            let command = |network: i64| Irc::Topic {
                network,
                channel: channel.clone(),
                text: text.clone(),
            };
            send_verb(&cli, &rest, Some(channel.as_str()), command).await?;
        }

        Command::Invite { channel, nick } => {
            let command = |network: i64| Irc::Invite {
                network,
                channel: channel.clone(),
                nick: nick.clone(),
            };
            send_verb(&cli, &rest, Some(channel.as_str()), command).await?;
        }

        Command::Userhost { nick } => {
            ask_userhost(&cli, &rest, nick).await?;
        }

        Command::E2eOpen { profile, network } => {
            e2e_open(&cli, &rest, profile, network).await?;
        }

        Command::Recover => {
            let command = |network: i64| Irc::Recover { network };
            send_verb(&cli, &rest, None, command).await?;
        }

        Command::Oper { name, password } => {
            let command = |network: i64| Irc::Oper {
                network,
                name: name.clone(),
                password: password.clone(),
            };
            send_verb(&cli, &rest, None, command).await?;
        }

        Command::Visibility { hidden } => {
            send_bare(&cli, &rest, Irc::Visibility { visible: !*hidden }).await?;
        }

        Command::Closing => {
            send_bare(&cli, &rest, Irc::ClientClosing).await?;
        }

        Command::Raw { line } => {
            let command = |network: i64| Irc::Raw {
                network,
                line: line.clone(),
            };
            send_verb(&cli, &rest, None, command).await?;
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
    // The list is the one both shells already share: a DM lives nowhere but in `heads`,
    // and a network's own news on `$server`, so a walk over `channels` alone printed the
    // window state and never a private message or a server row.
    for (next_ref, (network, window)) in (2..).zip(tazzina_core::live::windows_of(&boot)) {
        let channel_topic = event::channel_topic(&user, &network, &window);
        eprintln!("joining          {channel_topic}");
        ws::send(
            &mut sink,
            &Frame::join(channel_topic, json!({})).with_ref(next_ref.to_string()),
        )
        .await?;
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
    if let Some(row) = event
        .data
        .get("message")
        .and_then(serde_json::Value::as_object)
    {
        let read = |key: &str| {
            row.get(key)
                .and_then(serde_json::Value::as_str)
                .unwrap_or("")
        };
        let meta = row.get("meta");
        let meta_str = |key: &str| {
            meta.and_then(|meta| meta.get(key))
                .and_then(serde_json::Value::as_str)
                .unwrap_or("")
        };
        let string_list = |key: &str| {
            meta.and_then(|meta| meta.get(key))
                .and_then(serde_json::Value::as_array)
                .map(|items| {
                    items
                        .iter()
                        .filter_map(serde_json::Value::as_str)
                        .collect::<Vec<_>>()
                        .join(" ")
                })
                .unwrap_or_default()
        };

        // A `:mode` row is the answer to `/op`, `/kick`, `/ban`…, and it is the
        // one place that says what a member's prefixes became (§5m).
        if read("kind") == "mode" {
            let prefixes = meta
                .and_then(|meta| meta.get("member_modes"))
                .and_then(serde_json::Value::as_object)
                .map(|members| {
                    members
                        .iter()
                        .map(|(nick, modes)| {
                            let modes = modes
                                .as_array()
                                .map(|items| {
                                    items
                                        .iter()
                                        .filter_map(serde_json::Value::as_str)
                                        .collect::<String>()
                                })
                                .unwrap_or_default();
                            format!("{nick} [{modes}]")
                        })
                        .collect::<Vec<_>>()
                        .join(" ")
                })
                .unwrap_or_default();
            let became = if prefixes.is_empty() {
                String::new()
            } else {
                format!("  →  {prefixes}")
            };
            return format!(
                "{} MODE {} {}{became}",
                read("channel"),
                meta_str("modes"),
                string_list("args")
            );
        }

        let body: String = read("body").chars().take(80).collect();
        return match read("kind") {
            "privmsg" | "action" => format!("{} {} {}", read("channel"), read("sender"), body),
            other => format!("{} {} [{other}] {}", read("channel"), read("sender"), body),
        };
    }

    // What the server says about itself: the bundle it serves, and the operator's
    // block. Neither is this client's version, so neither is compared to it.
    if event.kind == "bundle_hash" {
        return match (event.str("version"), event.str("hash")) {
            (Some(version), Some(hash)) => format!("{version} ({hash})"),
            (Some(version), None) => version.to_string(),
            _ => "-".to_string(),
        };
    }
    if event.kind == "server_settings_changed" {
        let away = event
            .data
            .get("auto_away")
            .and_then(|away| away.get("default_debounce_seconds"))
            .and_then(serde_json::Value::as_i64);
        return match away {
            Some(seconds) => format!("operator settings, auto-away {seconds} s"),
            None => "operator settings".to_string(),
        };
    }

    // §4: the NickServ verdict for this account on that network. `identified` is
    // the gate the server reads, so it is the word to print — not a `+r` guess.
    if event.kind == "session_identity_changed" {
        let network = event.i64("network_id").unwrap_or(0);
        let identified = event.data.get("identified").and_then(serde_json::Value::as_bool);
        let account = event.str("account");
        return match (identified, account) {
            (Some(true), Some(account)) => format!("network {network} identified as {account}"),
            (Some(true), None) => format!("network {network} identified, no account name"),
            (Some(false), _) => format!("network {network} not identified"),
            (None, _) => format!("network {network} identity unknown"),
        };
    }

    // §5e: the tracking list's own refusal — one reason, and the server's detail.
    if event.kind == "presence_error" {
        return format!(
            "network {} {}",
            event.i64("network_id").unwrap_or(0),
            event.str("detail").unwrap_or("-")
        );
    }

    // §4j: the 401 for a nick nobody holds, pushed for the conversations the
    // server cannot write into. The nick is the whole news.
    if event.kind == "no_such_nick" {
        return format!(
            "{} {} is not on the network",
            event.str("network").unwrap_or("-"),
            event.str("nick").unwrap_or("-")
        );
    }

    // A `/LIST` scan reports a number and a network, and no row at all.
    if matches!(
        event.kind.as_str(),
        "directory_progress" | "directory_complete" | "directory_failed"
    ) {
        let what = match event.kind.as_str() {
            "directory_progress" => format!("{} so far", event.i64("count").unwrap_or(0)),
            "directory_complete" => format!("{} rows", event.i64("total").unwrap_or(0)),
            _ => event.str("reason").unwrap_or("-").to_string(),
        };
        return format!("{} {what}", event.str("network").unwrap_or("-"));
    }

    // Ghost recovery: one line per step, and the terminal one says what became
    // of it. Both name the network by slug and carry no window.
    if event.kind == "recover_progress" {
        return format!(
            "{} {} {}",
            event.str("network").unwrap_or("-"),
            event.str("step").unwrap_or("-"),
            event.str("status").unwrap_or("-")
        );
    }
    if event.kind == "recover_result" {
        return format!(
            "{} {} {}",
            event.str("network").unwrap_or("-"),
            event.str("outcome").unwrap_or("-"),
            event.str("reason").unwrap_or("")
        );
    }

    // The ack behind an `INVITE` names a channel and a peer and carries no row,
    // so there is no body to print: the pair is the whole line.
    if event.kind == "invite_ack" {
        return format!(
            "{} {}",
            event.str("channel").unwrap_or("-"),
            event.str("peer").unwrap_or("-")
        );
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

/// A status change on a channel: the six `/op`-shaped verbs, one helper.
async fn push(cli: &Cli, base: &Rest, channel: &str, grant: Grant, nicks: &[String]) -> Result<()> {
    if nicks.is_empty() {
        bail!(
            "{}: at least one nick is required (it is a MODE with a list, not the whole channel)",
            grant.as_str()
        );
    }
    let command = |network: i64| Irc::Grant {
        network,
        channel: channel.to_string(),
        grant,
        nicks: nicks.to_vec(),
    };
    send_verb(cli, base, Some(channel), command).await
}

/// The ircd-facing half of the CLI, in one place:
///
/// 1. resolve the slug to the **integer** id the WS verbs take (`/boot` carries
///    both, and the two doors disagree on purpose);
/// 2. join the user topic — every verb is pushed there;
/// 3. join the channel topic too when watching, because that is the only place
///    the ircd's answer (a `:mode` row, a `:kick` row, a `$server` notice) is
///    ever visible: the REST/WS reply only says "accepted".
async fn send_verb(
    cli: &Cli,
    base: &Rest,
    channel: Option<&str>,
    build: impl FnOnce(i64) -> Irc,
) -> Result<()> {
    let rest = authed(cli, base).await?;
    let boot = rest.boot().await.map_err(hint)?;
    let network = pick_network(&boot, cli.network.as_deref())?;
    let command = build(network.id);
    let token = rest
        .token()
        .context("no token after auth: this is a bug")?
        .to_string();

    let (mut sink, mut stream) = ws::connect(&Connect {
        base: &cli.server,
        token: &token,
        client_proto: cli.client_proto,
    })
    .await
    .map_err(hint_ws)?;

    let user = account_from_me(&rest).await?;
    let user_topic = event::user_topic(&user);
    ws::send(
        &mut sink,
        &Frame::join(user_topic.clone(), json!({})).with_ref("1"),
    )
    .await?;

    // Watching means asking the channel's own topic, which is where the
    // network's answer lands; on the user topic we would see nothing but state.
    let watched = match (channel, cli.watch) {
        (Some(channel), watch) if watch > 0 => {
            let topic = event::channel_topic(&user, &network.slug, channel);
            ws::send(
                &mut sink,
                &Frame::join(topic.clone(), json!({})).with_ref("2"),
            )
            .await?;
            Some(topic)
        }
        _ => None,
    };

    const REF: &str = "cmd";
    ws::send(&mut sink, &command.frame(user_topic, REF)).await?;
    eprintln!(
        "{} on {} · network {} (id {})",
        command.event(),
        channel.unwrap_or("-"),
        network.slug,
        network.id
    );

    let deadline = tokio::time::Instant::now() + Duration::from_millis(cli.watch.max(1));
    let mut accepted = false;
    let mut effects = 0usize;
    while let Some(left) = deadline.checked_duration_since(tokio::time::Instant::now()) {
        let frame = match tokio::time::timeout(left, ws::next_frame(&mut stream)).await {
            Err(_) => break,
            Ok(None) => {
                eprintln!("socket closed by the server");
                break;
            }
            Ok(Some(Err(error))) => {
                eprintln!("frame error: {error}");
                break;
            }
            Ok(Some(Ok(frame))) => frame,
        };

        if let Some(reply) = frame.reply() {
            match (frame.reference.as_deref(), reply) {
                (Some(REF), Reply::Ok(_)) => {
                    accepted = true;
                    println!("ok               {} accepted by grappa", command.event());
                }
                (Some(REF), Reply::Error(payload)) => {
                    let token = command::error_token(&payload).unwrap_or("(no token)");
                    let retry = command::retry_after_ms(&payload)
                        .map(|ms| format!(", retry after {ms} ms"))
                        .unwrap_or_default();
                    bail!("{token}: {}{retry}", verb_hint(token));
                }
                (Some("1"), Reply::Error(payload)) => {
                    bail!("the user topic was refused: {payload}")
                }
                (Some("2"), Reply::Error(payload)) => {
                    eprintln!("channel topic refused: {payload}");
                }
                _ => {}
            }
            continue;
        }

        if frame.event != "event" {
            continue;
        }
        let Some(event) = Event::decode(&frame.payload) else {
            continue;
        };
        // Joining a topic replays its whole state (`umode_changed`,
        // `isupport_changed`, `notify_list`…), and none of it answers the verb.
        // When a channel is being watched, only rows about it count.
        if let Some(target) = channel {
            if !event_mentions(&event, target) {
                continue;
            }
        }
        effects += 1;
        println!("  {:<22} {}", event.kind, summary(&event).trim_end());
    }

    if !accepted {
        bail!("no reply to `{}` within {} ms", command.event(), cli.watch);
    }
    if effects == 0 && watched.is_some() {
        eprintln!(
            "no event within {} ms: the verb was accepted, the ircd has not answered yet",
            cli.watch
        );
    }
    Ok(())
}

/// The E2E engine from a pipe: frames in, effects out.
///
/// The CLI is a probe, and this is the probe for the part of E2E that no REST call can
/// show: whether a payload opens, and what it says when it does. The engine is the same
/// one the desktop and the serve shells call, so a line that comes out here is a line
/// they would draw.
async fn e2e_open(cli: &Cli, base: &Rest, profile: &str, network: &str) -> Result<()> {
    use tazzina_core::e2e_engine::{Engine, Inbound};

    let rest = authed(cli, base).await?;
    let mut input = String::new();
    std::io::Read::read_to_string(&mut std::io::stdin(), &mut input)?;
    let mut frames = Vec::new();
    for line in input.lines() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let value: serde_json::Value =
            serde_json::from_str(line).with_context(|| format!("not JSON: {line}"))?;
        match Inbound::from_value(&value) {
            Some(frame) => frames.push(frame),
            // A line that is not an `e2e_message` is skipped out loud: the pipe is a
            // hand-made file, and silence there would look like a frame that vanished.
            None => eprintln!("skipped: no network, verb or payload in {line}"),
        }
    }

    let (mut engine, store) = Engine::open(profile)?;
    let pass = engine.pass(&frames);
    let did = engine.device.did.clone();
    if !pass.acks.is_empty() {
        rest.e2e_inbox_ack(network, &did, &pass.acks)
            .await
            .map_err(hint)?;
    }
    for refusal in &pass.refusals {
        let body = json!({
            "target": refusal.target,
            "verb": refusal.verb.as_str(),
            "from": did,
            "to": "*",
            "payload": refusal.payload,
        });
        rest.e2e_send(network, body).await.map_err(hint)?;
    }
    engine.save(&store, profile)?;

    println!("{}", serde_json::to_string_pretty(&pass)?);
    if pass.effects.is_empty() {
        eprintln!("no frames folded: {did} has nothing to draw");
    }
    Ok(())
}

/// `resolve_userhost`: the one ask whose answer is the thing that was asked for.
///
/// Every other verb in this file is «accepted» and then heard about later on a
/// topic; this one **replies**, so the reply is read here and printed. A miss is
/// printed as the server's own token: `not_cached` means the session has no
/// cached prefix for that nick, and the honest next step is a `whois`, not a
/// guessed `*!*@`.
async fn ask_userhost(cli: &Cli, base: &Rest, nick: &str) -> Result<()> {
    let rest = authed(cli, base).await?;
    let boot = rest.boot().await.map_err(hint)?;
    let network = pick_network(&boot, cli.network.as_deref())?;
    let ask = userhost::Ask {
        network_id: network.id,
        nick: nick.to_string(),
    };
    let token = rest
        .token()
        .context("no token after auth: this is a bug")?
        .to_string();

    let (mut sink, mut stream) = ws::connect(&Connect {
        base: &cli.server,
        token: &token,
        client_proto: cli.client_proto,
    })
    .await
    .map_err(hint_ws)?;

    let user = account_from_me(&rest).await?;
    let user_topic = event::user_topic(&user);
    ws::send(
        &mut sink,
        &Frame::join(user_topic.clone(), json!({})).with_ref("1"),
    )
    .await?;

    const REF: &str = "uh";
    ws::send(&mut sink, &ask.frame(&user_topic, REF)).await?;
    eprintln!("resolve_userhost {nick} · network {}", network.slug);

    let deadline = tokio::time::Instant::now() + Duration::from_millis(cli.watch.max(1));
    while let Some(left) = deadline.checked_duration_since(tokio::time::Instant::now()) {
        let frame = match tokio::time::timeout(left, ws::next_frame(&mut stream)).await {
            Err(_) => break,
            Ok(None) => bail!("socket closed by the server"),
            Ok(Some(Err(error))) => bail!("frame error: {error}"),
            Ok(Some(Ok(frame))) => frame,
        };
        match (frame.reference.as_deref(), frame.reply()) {
            (Some(REF), Some(reply)) => match userhost::answer(&reply) {
                userhost::Answer::Host { user, host } => {
                    println!("user             {user}");
                    println!("host             {host}");
                    println!("mask             {}", userhost::host_mask(&host));
                    return Ok(());
                }
                userhost::Answer::Refused(token) => {
                    bail!("{token}: {}", verb_hint(&token))
                }
            },
            (Some("1"), Some(Reply::Error(payload))) => {
                bail!("the user topic was refused: {payload}")
            }
            _ => {}
        }
    }
    bail!("no reply to `resolve_userhost` within {} ms", cli.watch)
}

/// One verb that names **no** network (`visibility`, `client_closing`).
///
/// These two are about the socket's own tab, so they ride the user topic and need
/// no `/boot` at all — which is why they do not go through [`send_verb`], whose
/// first act is to pick a network. `client_closing` answers nothing at all, so
/// the wait is shorter and the absence of a reply is the success.
async fn send_bare(cli: &Cli, base: &Rest, command: Irc) -> Result<()> {
    let rest = authed(cli, base).await?;
    let token = rest
        .token()
        .context("no token after auth: this is a bug")?
        .to_string();
    let (mut sink, mut stream) = ws::connect(&Connect {
        base: &cli.server,
        token: &token,
        client_proto: cli.client_proto,
    })
    .await
    .map_err(hint_ws)?;

    let user = account_from_me(&rest).await?;
    let user_topic = event::user_topic(&user);
    ws::send(
        &mut sink,
        &Frame::join(user_topic.clone(), json!({})).with_ref("1"),
    )
    .await?;
    const REF: &str = "cmd";
    ws::send(&mut sink, &command.frame(user_topic, REF)).await?;
    eprintln!("{} · no network", command.event());

    // `client_closing` is `{:noreply, socket}`: nothing comes back, and that is
    // the answer. `visibility` answers `{:ok, %{}}`.
    let deadline = tokio::time::Instant::now() + Duration::from_millis(cli.watch.max(1));
    while let Some(left) = deadline.checked_duration_since(tokio::time::Instant::now()) {
        let frame = match tokio::time::timeout(left, ws::next_frame(&mut stream)).await {
            Err(_) => return Ok(()),
            Ok(None) => bail!("socket closed by the server"),
            Ok(Some(Err(error))) => bail!("frame error: {error}"),
            Ok(Some(Ok(frame))) => frame,
        };
        match (frame.reference.as_deref(), frame.reply()) {
            (Some(REF), Some(Reply::Ok(_))) => {
                println!("ok               {} accepted by grappa", command.event());
                return Ok(());
            }
            (Some(REF), Some(Reply::Error(payload))) => {
                let token = command::error_token(&payload).unwrap_or("(no token)");
                bail!("{token}: {}", verb_hint(token));
            }
            (Some("1"), Some(Reply::Error(payload))) => {
                bail!("the user topic was refused: {payload}")
            }
            _ => {}
        }
    }
    // No reply inside the window: for `client_closing` that is the contract.
    Ok(())
}

/// The network the verb applies to. One network is not a choice, so the slug is
/// optional there; more than one is a question only a human can answer.
fn pick_network<'a>(boot: &'a tazzina_core::wire::Boot, slug: Option<&str>) -> Result<&'a Network> {
    if let Some(slug) = slug {
        return boot
            .networks
            .iter()
            .find(|network| network.slug == slug)
            .with_context(|| {
                let known: Vec<&str> = boot.networks.iter().map(|n| n.slug.as_str()).collect();
                format!("no network `{slug}` on this account; known: {known:?}")
            });
    }
    match boot.networks.as_slice() {
        [only] => Ok(only),
        [] => bail!("the account has no network yet: add one in grappa, or pass --network"),
        several => {
            let known: Vec<&str> = several.iter().map(|n| n.slug.as_str()).collect();
            bail!("which network? pass --network with one of {known:?}")
        }
    }
}

/// Whether an event concerns one window: the row's own channel, or the channel
/// the state events (`window_counts`, `read_cursor_set`) name at their top level.
fn event_mentions(event: &Event, channel: &str) -> bool {
    let row_channel = event
        .data
        .get("message")
        .and_then(|row| row.get("channel"))
        .and_then(serde_json::Value::as_str);
    row_channel == Some(channel)
        || event.str("channel") == Some(channel)
        || event.str("window") == Some(channel)
}

/// What each documented refusal actually means for the person typing.
fn verb_hint(token: &str) -> &'static str {
    match token {
        "no_session" => "that network has no live IRC session: reconnect it first",
        "invalid_nick" => "the ircd will not accept that nick",
        "invalid_channel" => "not a channel name",
        "invalid_mask" => "not a ban mask",
        "invalid_line" => "the line was refused (CRLF or NUL in it)",
        "invalid_payload" => "the server refused the payload shape",
        "user_not_found" => "no such user on this grappa",
        "network_not_found" => "no such network for this account",
        // `resolve_userhost`: a miss is a fact about the cache, not a refusal
        // of the ask — the fix is a `whois`, which lands in the same cache.
        "not_cached" => "the session holds no host for that nick yet: whois it first",
        "not_explicit" => "the operation has to be explicit on this session",
        "forbidden" => "the server refuses this from here",
        "rate_limited" => "request budget exhausted",
        "unsupported_list_mode" => "this network publishes no such list: try b, e, I or another letter it advertises",
        // `recover` (#581), in the order a session meets them: nothing to give back,
        // already given back, and a sequence that is still running.
        "nothing_to_recover" => "this session holds no identity to recover",
        "already_identified" => "already identified to Services: there is nothing to recover",
        "recovery_in_progress" => "a recovery is already running on this session",
        // The server's catch-all for a verb this build of grappa does not have: the
        // answer is real, and what it says is that nothing is wrong on this side.
        "unknown_event" => "this grappa build does not know that verb: nothing was sent",
        _ => "refused by the server (unknown token: read the payload)",
    }
}

async fn authed(cli: &Cli, base: &Rest) -> Result<Rest> {
    let token = resolved_token(cli).context(
        "no token: mint a per-client token from a browser session and pass it with \
         --token, TAZZINA_TOKEN, or the token file",
    )?;
    Ok(base.clone().with_token(token.to_string()))
}

/// The account nick out of `GET /me`.
///
/// The body **is** the subject — `{"kind":"user","id":…,"name":"tazzina",…}`
/// beside the unread state — so the answer comes from `Subject`, the type that
/// already models it. The `/subject/nick` pointer this used to read is kept as a
/// fallback for a server that still answers the older envelope; reading only
/// the old shape is what made every verb fail on a current grappa with "cannot
/// find the account nick", a full /me body included in the message.
fn subject_nick(me: &serde_json::Value) -> Option<String> {
    if let Ok(subject) = serde_json::from_value::<Subject>(me.clone()) {
        match subject {
            Subject::User { name, .. } => return Some(name),
            // A visitor's topics are rooted at the visitor id, not at a nick.
            Subject::Visitor { id, .. } => return Some(id),
            Subject::Unknown => {}
        }
    }
    ["/subject/nick", "/subject/username", "/nick"]
        .iter()
        .find_map(|path| me.pointer(path).and_then(serde_json::Value::as_str))
        .map(str::to_string)
}

async fn account_from_me(rest: &Rest) -> Result<String> {
    let me = rest.me().await.map_err(hint)?;
    subject_nick(&me).with_context(|| {
        format!("cannot find the account nick in GET /me, pass --user <nick>. Body: {me}")
    })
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
    // The file is **created** at 0600, not created and then corrected: between a plain
    // write and a `chmod` the token is a file any local reader could open, and this one
    // file is the whole credential. `mode` only applies at creation, so the `chmod`
    // below stays for a file an older build (or another tool) left loose.
    let mut file = private_file(&path)?;
    file.write_all(token.as_bytes())?;
    file.flush()?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600))?;
    }
    Ok(path)
}

/// A file for its owner only, from the moment it exists.
///
/// `OpenOptions::mode` is the only way to have the mode right at creation: a `write`
/// followed by a `chmod` leaves the token (or the pickle key beside it) legible to the
/// whole machine for as long as the two calls are apart.
fn private_file(path: &std::path::Path) -> Result<std::fs::File> {
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    Ok(options.open(path)?)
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

#[cfg(test)]
mod tests {
    use super::*;

    /// The token is the whole credential, so the mode has to be right from the moment
    /// the file exists. A plain `fs::write` under the usual umask leaves 0644, and the
    /// `chmod` that used to follow it made the window small — not absent.
    #[test]
    fn a_fresh_token_file_belongs_to_its_owner_only() {
        let path = std::env::temp_dir().join(format!("tazzina-token-{}", uuid::Uuid::new_v4()));
        let mut file = private_file(&path).expect("a new file");
        file.write_all(b"un-token").expect("written");
        drop(file);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&path).expect("metadata").permissions().mode();
            assert_eq!(
                mode & 0o777,
                0o600,
                "the token file is for its owner only, from creation"
            );
        }
        assert_eq!(std::fs::read_to_string(&path).expect("read"), "un-token");
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn every_documented_refusal_has_its_own_sentence() {
        let generic = verb_hint("(not a token)");
        for token in command::ERROR_TOKENS {
            assert_ne!(
                verb_hint(token),
                generic,
                "`{token}` is documented but has no sentence of its own"
            );
        }
    }

    #[test]
    fn a_mode_row_says_what_changed_and_what_the_member_became() {
        // Verbatim from the local grappa (protocol 68): `/deop tazzina` on
        // #tazzina, where tazzina held voice and half-op.
        let event = Event::decode(&json!({
            "kind": "message",
            "message": {
                "body": null,
                "channel": "#tazzina",
                "id": 45,
                "kind": "mode",
                "meta": {"args": ["tazzina"], "member_modes": {"tazzina": ["+", "%"]}, "modes": "-o"},
                "network": "azzurra",
                "sender": "tazzina"
            }
        }))
        .expect("a message event decodes");
        let line = summary(&event);
        assert!(line.contains("MODE -o tazzina"), "{line}");
        assert!(
            line.contains("tazzina [+%]"),
            "the resulting prefixes: {line}"
        );
    }

    #[test]
    fn the_nickserv_verdict_reads_as_one_line() {
        let read = |payload: serde_json::Value| summary(&Event::decode(&payload).unwrap());
        assert_eq!(
            read(json!({"kind": "session_identity_changed", "network_id": 1,
                        "account": "tazzina", "identified": true})),
            "network 1 identified as tazzina"
        );
        assert_eq!(
            read(json!({"kind": "session_identity_changed", "network_id": 1,
                        "account": null, "identified": false})),
            "network 1 not identified"
        );
        // A server that says nothing about `identified` is not a `false`: the
        // third word exists so the CLI does not print «not identified» for a
        // frame that never said so.
        assert_eq!(
            read(json!({"kind": "session_identity_changed", "network_id": 1})),
            "network 1 identity unknown"
        );
    }

    #[test]
    fn a_full_tracking_list_says_so() {
        let event = Event::decode(&json!({
            "kind": "presence_error",
            "network_id": 1,
            "reason": "list_full",
            "detail": "monitor list full"
        }))
        .expect("a presence_error event decodes");
        assert_eq!(summary(&event), "network 1 monitor list full");
    }

    #[test]
    fn the_server_says_what_it_serves_and_what_it_keeps() {
        let read = |payload: serde_json::Value| summary(&Event::decode(&payload).unwrap());
        assert_eq!(
            read(json!({"kind": "bundle_hash", "hash": "mt4l20Fs", "version": "1.7.0"})),
            "1.7.0 (mt4l20Fs)"
        );
        assert_eq!(
            read(json!({"kind": "server_settings_changed", "auto_away": {"default_debounce_seconds": 600}})),
            "operator settings, auto-away 600 s"
        );
        assert_eq!(
            read(json!({"kind": "server_settings_changed", "upload": {}})),
            "operator settings"
        );
    }

    #[test]
    fn a_nick_nobody_holds_says_so() {
        // §4j: `{kind, network, nick}`, and nothing else — there is no channel
        // and no body, so the generic fallback would print `- nick`.
        let event = Event::decode(&json!({
            "kind": "no_such_nick",
            "network": "azzurra",
            "nick": "nessuno-cosi"
        }))
        .expect("a no_such_nick event decodes");
        assert_eq!(summary(&event), "azzurra nessuno-cosi is not on the network");
    }

    #[test]
    fn a_scan_reports_its_tally_its_total_or_its_reason() {
        // §9: three frames, one job, no rows. The readable one-liner is the
        // network and the number the frame carries.
        let read = |payload: serde_json::Value| summary(&Event::decode(&payload).unwrap());
        assert_eq!(
            read(json!({"kind": "directory_progress", "network": "azzurra", "count": 42})),
            "azzurra 42 so far"
        );
        assert_eq!(
            read(json!({"kind": "directory_complete", "network": "azzurra", "total": 42})),
            "azzurra 42 rows"
        );
        assert_eq!(
            read(json!({"kind": "directory_failed", "network": "azzurra", "reason": "timeout"})),
            "azzurra timeout"
        );
    }

    #[test]
    fn an_invite_ack_reads_as_the_pair_it_carries() {
        // §9: the frame is a notification with no row in it — `{network, channel,
        // peer}` — so the readable one-liner is the channel and the peer, and not
        // the `- -` the generic fallback would print for a body that is absent.
        let event = Event::decode(&json!({
            "kind": "invite_ack",
            "network": "azzurra",
            "channel": "#prova",
            "peer": "alice"
        }))
        .expect("an invite_ack event decodes");
        assert_eq!(summary(&event), "#prova alice");
    }

    #[test]
    fn a_privmsg_row_reads_as_the_line_it_is() {
        let event = Event::decode(&json!({
            "kind": "message",
            "message": {
                "body": "ciao a tutti",
                "channel": "#tazzina",
                "kind": "privmsg",
                "sender": "vjt"
            }
        }))
        .expect("a message event decodes");
        assert_eq!(summary(&event), "#tazzina vjt ciao a tutti");
        assert!(event_mentions(&event, "#tazzina"));
        assert!(!event_mentions(&event, "#rust"));
    }

    #[test]
    fn the_account_nick_is_the_subject_name_not_a_pointer_guess() {
        // Verbatim from a grappa 1.7.0 / protocol 68 `GET /me` (the fixture is
        // the live body, trimmed of the fields this test does not read).
        let me = json!({
            "badge_count": 0,
            "id": "ff3ef854-b2a1-4cdf-8eb1-cf6916b2807b",
            "is_admin": false,
            "kind": "user",
            "name": "tazzina",
            "read_cursors": {"azzurra": {"#tazzina": 42}},
            "unread_counts": {"azzurra": {"#tazzina": {"events": 0, "mentions": 0, "messages": 0}}}
        });
        assert_eq!(subject_nick(&me).as_deref(), Some("tazzina"));
    }

    #[test]
    fn an_older_me_envelope_still_names_the_account() {
        assert_eq!(
            subject_nick(&json!({"subject": {"nick": "kerd"}})).as_deref(),
            Some("kerd")
        );
        // A subject kind with no name is not a name: better no answer than a
        // topic rooted at the wrong string.
        assert_eq!(subject_nick(&json!({"kind": "user"})), None);
        assert_eq!(subject_nick(&json!({"kind": "robot", "name": "x"})), None);
    }

    #[test]
    fn a_network_that_is_not_there_is_named_not_guessed() {
        let boot = tazzina_core::wire::Boot::default();
        assert!(pick_network(&boot, Some("azzurra")).is_err());

        let one = tazzina_core::wire::Boot {
            networks: vec![Network {
                id: 4,
                slug: "azzurra".into(),
                nick: "kerd".into(),
                connection_state: None,
                connection_state_reason: None,
                connection: None,
            }],
            ..Default::default()
        };
        assert_eq!(pick_network(&one, None).unwrap().id, 4);
        assert_eq!(pick_network(&one, Some("azzurra")).unwrap().slug, "azzurra");
        assert!(pick_network(&one, Some("libera")).is_err());
    }
}
