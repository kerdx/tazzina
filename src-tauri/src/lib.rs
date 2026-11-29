//! The Tauri shell.
//!
//! Three commands and no state machine: the wire lives in `tazzina-core`, and
//! the webview only ever sees finished JSON. grappa sends no CORS headers, so
//! the network must not happen in the webview — this is the whole reason the
//! app is not a web page in a frame.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use serde::Serialize;
use serde_json::{json, Value};
use tauri::ipc::Channel;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::Manager;
use tauri::State;
use tauri_plugin_notification::NotificationExt;
use tazzina_core::rest::Rest;
use tazzina_core::wire::Subject;
use tazzina_core::{command, event, phoenix::Frame, ws};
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
    let config = rest.config().await.map_err(|error| error.to_string())?;
    Ok(Probe {
        server: config.server,
        version: config.version,
        protocol: config.protocol_version,
        floor: config.min_protocol_version,
        push: config.push_content_encoding,
    })
}

/// A per-client token (sent as the password, per the contract) or nick and
/// password. The reply's token is the bearer for every later call.
#[tauri::command(rename_all = "snake_case")]
async fn login(server: String, identifier: String, password: String) -> Result<LoginReply, String> {
    let rest = client(&server)?;
    let reply = rest
        .login(&identifier, &password)
        .await
        .map_err(|error| error.to_string())?;
    // Re-spelled, not serialised from the enum: the `unknown` fallback has no
    // JSON form worth inventing.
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
    Ok(LoginReply {
        token: reply.token,
        subject,
    })
}

/// Networks, channels and the newest page of each, in one request — the cold
/// boot that must not fan out per channel.
#[tauri::command(rename_all = "snake_case")]
async fn boot(server: String, token: String) -> Result<tazzina_core::wire::Boot, String> {
    let rest = client(&server)?.with_token(token);
    rest.boot().await.map_err(|error| error.to_string())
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
        .map_err(|error| error.to_string())?;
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
        .map_err(|error| error.to_string())?;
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
        .map_err(|error| error.to_string())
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
        .map_err(|error| error.to_string())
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
        .map_err(|error| error.to_string())
}

/// `GET /me`: the badge, the per-window counters and the read cursors.
#[tauri::command(rename_all = "snake_case")]
async fn me(server: String, token: String) -> Result<Value, String> {
    let rest = client(&server)?.with_token(token);
    rest.me().await.map_err(|error| error.to_string())
}

/// One page of scrollback, newest first. At most one cursor, like the server.
#[tauri::command(rename_all = "snake_case")]
async fn history(
    server: String,
    token: String,
    network: String,
    channel: String,
    before: Option<i64>,
    after: Option<i64>,
    limit: Option<u32>,
) -> Result<Value, String> {
    let rest = client(&server)?.with_token(token);
    let rows = rest
        .history(
            &network,
            &channel,
            tazzina_core::rest::Page {
                before,
                after,
                limit,
            },
        )
        .await
        .map_err(|error| error.to_string())?;
    Ok(json!(rows))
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
        .map_err(|error| error.to_string())
}

/// The session's socket, as seen by the webview: one at a time, because one
/// webview is one account.
/// What the webview can ask the socket to do: push a verb, or subscribe to a
/// window it just learned about.
enum Outgoing {
    Verb(command::Command),
    Open { network: String, window: String },
}

#[derive(Default)]
struct Live(Mutex<Option<mpsc::Sender<Outgoing>>>);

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
    let boot = rest.boot().await.map_err(|error| error.to_string())?;
    let base = Url::parse(server.trim()).map_err(|error| format!("indirizzo non valido: {error}"))?;

    let (upstream, frames) = ws::connect(&ws::Connect {
        base: &base,
        token: &token,
        client_proto: None,
    })
    .await
    .map_err(|error| format!("socket rifiutato: {error}"))?;

    let (tx, rx) = mpsc::channel::<Outgoing>(32);
    *live.0.lock().expect("the session lock was poisoned") = Some(tx);

    // The task owns the socket: a command pushes into `rx`, the socket's frames
    // come out of `frames`, and neither side blocks the other.
    tauri::async_runtime::spawn(relay(base, user, boot, upstream, frames, rx, on_line));
    Ok(())
}

#[allow(clippy::too_many_arguments)]
async fn relay(
    base: Url,
    user: String,
    boot: tazzina_core::wire::Boot,
    mut upstream: ws::Sink,
    mut frames: ws::Stream,
    mut commands: mpsc::Receiver<Outgoing>,
    on_line: Channel<String>,
) {
    let _ = base; // the socket is already opened; the URL only built it
    let mut next_ref = 1usize;
    let mut joins: Vec<String> = vec![event::user_topic(&user)];
    // What is drawn, not what `/boot` calls a channel: a DM lives only in
    // `heads`, and `$server` is where a connection hears about itself.
    let mut slugs: Vec<String> = boot.networks.iter().map(|n| n.slug.clone()).collect();
    for slug in boot.channels.keys().chain(boot.heads.keys()) {
        if !slugs.contains(slug) {
            slugs.push(slug.clone());
        }
    }
    for slug in slugs {
        joins.push(event::channel_topic(&user, &slug, "$server"));
        let mut wanted: Vec<String> = boot
            .channels
            .get(&slug)
            .map(|channels| channels.iter().map(|c| c.name.clone()).collect())
            .unwrap_or_default();
        if let Some(history) = boot.heads.get(&slug) {
            for name in history.keys() {
                if !wanted.contains(name) {
                    wanted.push(name.clone());
                }
            }
        }
        for name in wanted {
            joins.push(event::channel_topic(&user, &slug, &name));
        }
    }
    for topic in joins {
        if ws::send(
            &mut upstream,
            &Frame::join(topic, json!({})).with_ref(next_ref.to_string()),
        )
        .await
        .is_err()
        {
            let _ = on_line.send(json!({"type": "error", "message": "socket chiuso in apertura"}).to_string());
            return;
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
                if on_line.send(line.to_string()).is_err() {
                    break;
                }
            }
            command = commands.recv() => {
                let Some(command) = command else { break };
                let reference = next_ref.to_string();
                next_ref += 1;
                let frame = match command {
                    Outgoing::Verb(verb) => verb.frame(event::user_topic(&user), reference),
                    Outgoing::Open { network, window } => Frame::join(
                        event::channel_topic(&user, &network, &window),
                        json!({}),
                    )
                    .with_ref(reference),
                };
                if ws::send(&mut upstream, &frame).await.is_err() {
                    break;
                }
            }
        }
    }
    let _ = on_line.send(json!({"type": "closed"}).to_string());
}

/// Ask the socket to subscribe to a window that was not in `/boot` (a join, an
/// invite). Without it a freshly joined channel never carries a message: the
/// relay only joined the topics it knew at connect time.
#[tauri::command(rename_all = "snake_case")]
async fn open(network: String, window: String, live: State<'_, Live>) -> Result<(), String> {
    let sender = live.0.lock().expect("the session lock was poisoned").clone();
    let Some(sender) = sender else {
        return Err("nessun socket aperto".into());
    };
    sender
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
    let Some(sender) = sender else {
        return Err("nessun socket aperto".into());
    };
    sender
        .send(Outgoing::Verb(command))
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
    let _ = app
        .notification()
        .builder()
        .title(title)
        .body(body)
        .show();
    Ok(())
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
        .invoke_handler(tauri::generate_handler![
            probe,
            login,
            boot,
            send,
            notice,
            notify,
            set_locale,
            members,
            me,
            history,
            join,
            part,
            open,
            read_cursor,
            socket_start,
            verb,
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
    Rest::new(base).map_err(|error| error.to_string())
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use super::{no_dmabuf, tray_labels};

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
        assert_eq!(commands.len(), 17, "the handler list changed size");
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
