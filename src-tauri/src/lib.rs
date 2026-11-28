//! The Tauri shell.
//!
//! Three commands and no state machine: the wire lives in `tazzina-core`, and
//! the webview only ever sees finished JSON. grappa sends no CORS headers, so
//! the network must not happen in the webview — this is the whole reason the
//! app is not a web page in a frame.

use serde::Serialize;
use serde_json::Value;
use tazzina_core::rest::Rest;
use tazzina_core::wire::Subject;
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

/// Build the identity, protocol floor and push capability — the first call of
/// any client, and the one that tells the user they typed the right address.
#[tauri::command]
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
#[tauri::command]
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
#[tauri::command]
async fn boot(server: String, token: String) -> Result<tazzina_core::wire::Boot, String> {
    let rest = client(&server)?.with_token(token);
    rest.boot().await.map_err(|error| error.to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![probe, login, boot])
        .run(tauri::generate_context!())
        .expect("tazzina: the shell failed to start");
}

fn client(server: &str) -> Result<Rest, String> {
    let base = Url::parse(server.trim()).map_err(|error| format!("indirizzo non valido: {error}"))?;
    Rest::new(base).map_err(|error| error.to_string())
}
