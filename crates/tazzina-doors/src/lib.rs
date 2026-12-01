//! The doors both shells answer, written once.
//!
//! `src-tauri` and `tazzina-serve` are **transports**: the first speaks Tauri's
//! IPC to a webview, the second HTTP to a browser. Everything between the
//! arguments and the answer — which `rest.rs` call, under which spelling, in
//! which reply shape — used to live in both, and the copies drifted. A door here
//! is a plain `async fn` from owned arguments to `Value`, so a shell's job
//! shrinks to deserializing into those arguments and mapping the error into its
//! own vocabulary.
//!
//! The rule for what belongs here: if the fact is the wire's or the session's,
//! it is Rust and it is here. What only a browser can do — a WebAuthn ceremony,
//! a push subscription, the clipboard — stays in the webview, because no amount
//! of Rust can call it.

use serde_json::Value;
use tazzina_core::rest::{Login, LoginStep, Rest, RestError};
use tazzina_core::wire::Subject;
use url::Url;

/// A door's refusal: the sentence the reader sees, and the status the dev shell
/// answers with. The Tauri transport has no statuses and uses the sentence
/// alone; the HTTP one would otherwise have to guess, and a guess turns «your
/// password is wrong» (401) into «the address is broken» (502).
#[derive(Debug, Clone)]
pub struct Refusal {
    pub status: u16,
    pub message: String,
}

impl Refusal {
    pub fn new(status: u16, message: impl Into<String>) -> Self {
        Self { status, message: message.into() }
    }

    /// 400: the request was this client's to get right.
    pub fn blunt(message: impl Into<String>) -> Self {
        Self::new(400, message)
    }

    /// A `RestError` keeps the status the server chose when it named one — a
    /// 401 stays a 401 — and is a 502 otherwise, because the failure is then
    /// between this client and a server that answered badly.
    pub fn rest(error: &RestError) -> Self {
        match error {
            RestError::Api(api) => Self::new(api.status, error.detail()),
            _ => Self::new(502, error.detail()),
        }
    }
}

/// A door's answer: JSON on success, a refusal that carries its own status.
pub type Answer = Result<Value, Refusal>;

/// One installation id for the whole run of the app, and the address parsed.
///
/// A TOTP challenge is bound to the client id that asked for it, so a fresh id
/// per command would make `totp_verify` answer a challenge it never saw.
pub fn client(server: &str) -> Result<Rest, Refusal> {
    let base = Url::parse(server.trim())
        .map_err(|error| Refusal::blunt(format!("indirizzo non valido: {error}")))?;
    Rest::new(base)
        .map(|rest| rest.with_client_id(tazzina_core::rest::installation_id()))
        .map_err(|error| Refusal::rest(&error))
}

/// The login reply as the webview reads it. The subject is re-spelled, not
/// serialised from the enum: the `unknown` fallback has no JSON form worth
/// inventing.
pub fn login_json(reply: &Login) -> Value {
    let subject = match &reply.subject {
        Some(Subject::User { id, name }) => serde_json::json!({"kind": "user", "id": id, "name": name}),
        Some(Subject::Visitor {
            id,
            registered,
            incognito,
        }) => serde_json::json!({
            "kind": "visitor",
            "id": id,
            "registered": registered,
            "incognito": incognito,
        }),
        _ => Value::Null,
    };
    serde_json::json!({ "token": reply.token, "subject": subject })
}

/// `POST /auth/login`: a per-client token (sent as the password, per the
/// contract) or nick and password; a blank password is a guest. A TOTP account
/// gets `{"challenge_token": …}` instead of a login, and a passkey account the
/// same 202 with `passkey_options`, which only the webview can spend.
pub async fn login(
    server: &str,
    identifier: &str,
    password: &str,
    incognito: bool,
) -> Answer {
    let rest = client(server)?;
    match rest
        .login_step_with(identifier, password, incognito)
        .await
        .map_err(|error| Refusal::rest(&error))?
    {
        LoginStep::Done(reply) => Ok(login_json(&reply)),
        LoginStep::Totp { challenge_token } => Ok(serde_json::json!({ "challenge_token": challenge_token })),
        LoginStep::Passkey { options } => Ok(serde_json::json!({ "passkey_options": options })),
    }
}

/// `GET /networks/:slug/server_pass` and the `PUT` beside it: the registration
/// secret, as the wire reports it — **set-ness only**, never the value.
///
/// Absent `secret` is the read; `""` clears it; a value sets it. It is one door
/// because it is one resource, and because the two halves are told apart by the
/// presence of a key rather than by a verb on the client's side.
pub async fn server_pass(
    server: &str,
    token: &str,
    network: &str,
    secret: Option<&str>,
) -> Answer {
    let rest = client(server)?.with_token(token);
    let reply = match secret {
        Some(secret) => rest.server_pass_set(network, secret).await,
        None => rest.server_pass(network).await,
    }
    .map_err(|error| Refusal::rest(&error))?;
    serde_json::to_value(reply).map_err(|error| Refusal::blunt(error.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use tazzina_core::rest::ApiError;

    /// The one thing a transport cannot work out for itself: which number a
    /// refusal deserves. A 401 is the server saying «not you», a failure to
    /// reach it at all is a 502, and only the door knows the difference.
    #[test]
    fn a_refusal_keeps_the_status_the_server_chose() {
        let api = RestError::Api(ApiError {
            status: 401,
            code: Some("invalid_credentials".to_string()),
            body: serde_json::json!({"error": "invalid_credentials"}),
            retry_after_ms: None,
        });
        assert_eq!(Refusal::rest(&api).status, 401);

        // Nothing answered: the address is unparseable, which is between this
        // client and a server that never heard the question.
        let broken = RestError::Url(Url::parse("::").unwrap_err());
        assert_eq!(Refusal::rest(&broken).status, 502);

        assert_eq!(Refusal::blunt("block is required").status, 400);
    }
}
