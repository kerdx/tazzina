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

use serde_json::{json, Value};
use tazzina_core::rest::{Cursor, Login, LoginStep, Rest, RestError};
use tazzina_core::wire::Subject;
use url::Url;

pub mod boot_fold;
pub mod e2e_lines;
pub mod compose;
pub mod numerics;
pub mod room;
pub mod roster;
pub mod slash;
pub mod theme_model;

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

/// `GET /networks` — the rows the settings screen opens on: identity, profile,
/// keepnick and connection state of every network this subject holds.
pub async fn networks(server: &str, token: &str) -> Answer {
    let rest = client(server)?.with_token(token);
    let rows = rest.networks().await.map_err(|error| Refusal::rest(&error))?;
    serde_json::to_value(rows).map_err(|error| Refusal::blunt(error.to_string()))
}

/// `POST /networks/:slug/nick` — rename the **session**, not the credential.
///
/// The answer is `{ok: true}` and not a credential, so this is not on the
/// `network` door: the ircd decides, and the confirmation arrives later as the
/// `nick_change` event. `PATCH …/identity` is the other nick write — it stores a
/// nick and reconnects; this one changes the nick in use and reconnects nothing.
pub async fn nick(server: &str, token: &str, network: &str, nick: &str) -> Answer {
    let rest = client(server)?.with_token(token);
    rest.nick_set(network, nick)
        .await
        .map_err(|error| Refusal::rest(&error))
}

/// `POST /networks/:slug/channels` — the join door. `202` means "asked", not
/// "in": the window appears on the user topic.
pub async fn join(server: &str, token: &str, network: &str, channel: &str, key: Option<&str>) -> Answer {
    let rest = client(server)?.with_token(token);
    rest.join_channel(network, channel, key)
        .await
        .map_err(|error| Refusal::rest(&error))
}

/// `DELETE /networks/:slug/channels/:id` — the PART, and off the autojoin list.
pub async fn part(server: &str, token: &str, network: &str, channel: &str, reason: Option<&str>) -> Answer {
    let rest = client(server)?.with_token(token);
    rest.part_channel(network, channel, reason)
        .await
        .map_err(|error| Refusal::rest(&error))
}

/// Out of a channel and straight back into it — two requests, in this order.
///
/// Measured on the local grappa: `POST /networks/:slug/channels` for a channel
/// the session is *already* in is answered `202 {"ok":true}` and does nothing,
/// which is why the menu row looked like a button that is not connected. A PART
/// is answered `202` too, and the channel is gone from `/boot` by the time that
/// answer is read; the JOIN asked after it is back within 200 ms. Sent together
/// they race the ircd, and the reader ends up outside a channel they asked to
/// stay in.
///
/// The answer names the step that was refused instead of being one refusal: the
/// caller prints the server's words under its own sentence, and «non ti ho
/// fatto uscire» is different news from «non ti ho fatto rientrare».
pub async fn rejoin(
    server: &str,
    token: &str,
    network: &str,
    channel: &str,
    key: Option<&str>,
) -> Answer {
    let rest = client(server)?.with_token(token);
    if let Err(error) = rest.part_channel(network, channel, None).await {
        // Nothing was left, so nothing is asked back: one message, one request.
        let step = Refusal::rest(&error);
        return Ok(json!({ "ok": false, "step": "part", "text": step.message }));
    }
    if let Err(error) = rest.join_channel(network, channel, key).await {
        let step = Refusal::rest(&error);
        return Ok(json!({ "ok": false, "step": "join", "text": step.message }));
    }
    Ok(json!({ "ok": true }))
}

/// `DELETE /auth/logout` — revoke the session and close the socket.
///
/// 204 with no body, so the command answers `{ok: true}` of its own making
/// rather than decoding nothing. The upstream IRC link stays up for a registered
/// subject: that is «Esci», not «quit».
pub async fn logout(server: &str, token: &str) -> Answer {
    let rest = client(server)?.with_token(token);
    rest.logout().await.map_err(|error| Refusal::rest(&error))?;
    Ok(json!({ "ok": true }))
}

/// `GET /me`: the badge, the per-window counters and the read cursors.
pub async fn me(server: &str, token: &str) -> Answer {
    let rest = client(server)?.with_token(token);
    rest.me().await.map_err(|error| Refusal::rest(&error))
}

/// `GET /api/server-settings` — the operator's block, read-only: the auto-away
/// default, the upload caps, the host aliases.
pub async fn server_settings(server: &str, token: &str) -> Answer {
    let rest = client(server)?.with_token(token);
    let answer = rest.server_settings().await.map_err(|error| Refusal::rest(&error))?;
    // The facts a screen reads off a server's settings are the ones the push
    // already resolves (`digest::facts_of`): `ui/src/serverFacts.ts` was a second
    // copy of them, and the two had to be kept in step by hand.
    Ok(numerics::with_server_facts(answer))
}

/// `GET …/archive` — what a network keeps and no longer shows.
pub async fn archive(server: &str, token: &str, network: &str) -> Answer {
    let rest = client(server)?.with_token(token);
    let reply = rest.archive(network).await.map_err(|error| Refusal::rest(&error))?;
    serde_json::to_value(reply).map_err(|error| Refusal::blunt(error.to_string()))
}

/// `GET …/members`: `{members: [{nick, modes: ["@"]}]}`, seeded into the list the
/// socket then keeps honest.
pub async fn members(server: &str, token: &str, network: &str, channel: &str) -> Answer {
    let rest = client(server)?.with_token(token);
    let answer = rest
        .members(network, channel)
        .await
        .map_err(|error| Refusal::rest(&error))?;
    // This answer is a window's roster without the window: the cold start reads
    // it before any frame has arrived, and the column must already be ordered
    // and grouped. `with_roster` walks windows by their `id`, so one is lent for
    // the walk and taken back after it — the alternative is a second walker with
    // the same rules, which is the duplication this crate exists to end.
    Ok(borrowed_window(answer, roster::with_roster))
}

/// The account's own credential surfaces, one door.
///
/// Every kind here answers a per-client token `403 client_token_scope` and a
/// session bearer the truth (measured 2026-12-01), so the UI says that once and
/// this side only carries the request. Nothing is stored, and the two secrets the
/// server shows once — a minted token, a recovery-code list — travel back to the
/// webview and no further.
#[allow(clippy::too_many_arguments)]
pub async fn credentials(server: &str, token: &str, kind: &str, args: Option<Value>) -> Answer {
    let rest = client(server)?.with_token(token);
    // One `Value` rather than seven parameters: the fields differ per kind, and a
    // signature that lists all of them says nothing about which kind wants which.
    let args = args.unwrap_or_else(|| json!({}));
    let text = |key: &str| args.get(key).and_then(Value::as_str).map(str::to_string);
    match kind {
        "totp_status" => rest.me_totp().await.map_err(|error| Refusal::rest(&error)),
        "totp_enroll" => rest
            .totp_enroll(&text("password").ok_or_else(|| Refusal::blunt("arming a factor needs the account password"))?)
            .await
            .map_err(|error| Refusal::rest(&error)),
        "totp_confirm" => rest
            .totp_confirm(
                &text("enrollment_token").ok_or_else(|| Refusal::blunt("confirming needs the enrolment token"))?,
                &text("code").ok_or_else(|| Refusal::blunt("confirming needs the six-digit code"))?,
            )
            .await
            .map_err(|error| Refusal::rest(&error)),
        "totp_disable" => rest
            .totp_disable(&text("password").ok_or_else(|| Refusal::blunt("disarming needs the account password"))?)
            .await
            .map_err(|error| Refusal::rest(&error)),
        "client_tokens" => rest.client_tokens().await.map_err(|error| Refusal::rest(&error)),
        "client_token_create" => rest
            .client_token_create(
                &text("label").ok_or_else(|| Refusal::blunt("minting a token needs a label"))?,
                &text("password").ok_or_else(|| Refusal::blunt("minting a token needs the account password"))?,
            )
            .await
            .map_err(|error| Refusal::rest(&error)),
        "client_token_delete" => rest
            .client_token_delete(&text("handle").ok_or_else(|| Refusal::blunt("revoking needs a handle"))?)
            .await
            .map(|()| json!({ "ok": true }))
            .map_err(|error| Refusal::rest(&error)),
        "share_token" => rest.share_token_mint().await.map_err(|error| Refusal::rest(&error)),
        other => Err(Refusal::blunt(format!("kind sconosciuto: {other}"))),
    }
}

/// `GET …/dcc_offers`, and the two answers beside it: accept (`202`, admitted and
/// started, never arrived) and refuse (`200`, and nothing is sent to the peer).
///
/// One command with a `kind`, because the three are one subject — an offer the
/// session is holding. The list is the **cold path** and not optional: an offer is
/// announced once, PubSub does not replay, so a client that was reloading loses
/// the banner while the hold keeps running.
#[allow(clippy::too_many_arguments)]
pub async fn dcc(server: &str, token: &str, network: &str, kind: &str, offer_id: Option<&str>) -> Answer {
    let rest = client(server)?.with_token(token);
    match kind {
        "list" => {
            let offers = rest
                .dcc_offers(network)
                .await
                .map_err(|error| Refusal::rest(&error))?;
            serde_json::to_value(offers).map_err(|error| Refusal::blunt(error.to_string()))
        }
        "accept" => {
            let handle = offer_id
                .ok_or_else(|| Refusal::blunt("offer_id is required to accept an offer"))?;
            rest.dcc_accept(network, handle)
                .await
                .map_err(|error| Refusal::rest(&error))
        }
        "refuse" => {
            let handle = offer_id
                .ok_or_else(|| Refusal::blunt("offer_id is required to refuse an offer"))?;
            rest.dcc_refuse(network, handle)
                .await
                .map_err(|error| Refusal::rest(&error))
        }
        other => Err(Refusal::blunt(format!("unknown dcc kind `{other}`: list, accept or refuse"))),
    }
}

/// `GET`/`PUT …/dcc-auto-accept` — the per-network opt-in of §4c.
///
/// `status` reads it, `apply` writes it and answers the stored value: the write is
/// a replacement, so a client that drew its own body would show a position the
/// server never took. `enabled: true` is «peers I already talk to on this
/// network», not «accept everything» — the server decides who qualifies.
pub async fn dcc_auto_accept(server: &str, token: &str, network: &str, kind: &str, enabled: Option<bool>) -> Answer {
    let rest = client(server)?.with_token(token);
    match kind {
        "status" => {
            let state = rest
                .dcc_auto_accept(network)
                .await
                .map_err(|error| Refusal::rest(&error))?;
            serde_json::to_value(state).map_err(|error| Refusal::blunt(error.to_string()))
        }
        "apply" => {
            let wanted = enabled.ok_or_else(|| Refusal::blunt("enabled is required to apply the switch"))?;
            let state = rest
                .dcc_auto_accept_set(network, wanted)
                .await
                .map_err(|error| Refusal::rest(&error))?;
            serde_json::to_value(state).map_err(|error| Refusal::blunt(error.to_string()))
        }
        other => Err(Refusal::blunt(format!("unknown dcc_auto_accept kind `{other}`: status or apply"))),
    }
}

/// `POST …/directory/refresh` — ask for a fresh LIST scan. `202` means asked:
/// the scan is a background job and the `directory_*` pushes are its report.
pub async fn directory_refresh(server: &str, token: &str, network: &str) -> Answer {
    let rest = client(server)?.with_token(token);
    rest.directory_refresh(network)
        .await
        .map_err(|error| Refusal::rest(&error))
}

/// `GET …/featured` — the channels the server recommends on one network.
pub async fn featured(server: &str, token: &str, network: &str) -> Answer {
    let rest = client(server)?.with_token(token);
    let reply = rest
        .featured(network)
        .await
        .map_err(|error| Refusal::rest(&error))?;
    serde_json::to_value(reply).map_err(|error| Refusal::blunt(error.to_string()))
}

/// `POST /networks/:slug/ignores {mask, text_pattern}` and the `DELETE` beside
/// it: one command for the pair, because the pair is the entry.
pub async fn ignore_set(server: &str, token: &str, network: &str, mask: &str, text_pattern: Option<&str>, watching: bool) -> Answer {
    let rest = client(server)?.with_token(token);
    let pattern = text_pattern;
    if watching {
        rest.ignore_remove(network, mask, pattern)
            .await
            .map_err(|error| Refusal::rest(&error))
    } else {
        rest.ignore_add(network, mask, pattern)
            .await
            .map_err(|error| Refusal::rest(&error))
    }
}

/// `GET /networks/:slug/ignores` — the mask rules of one network.
pub async fn ignores(server: &str, token: &str, network: &str) -> Answer {
    let rest = client(server)?.with_token(token);
    let reply = rest
        .ignores(network)
        .await
        .map_err(|error| Refusal::rest(&error))?;
    serde_json::to_value(reply).map_err(|error| Refusal::blunt(error.to_string()))
}

/// `DELETE …/invites/:channel` — refusing an invitation.
pub async fn invite_decline(server: &str, token: &str, network: &str, channel: &str) -> Answer {
    let rest = client(server)?.with_token(token);
    rest.invite_decline(network, channel)
        .await
        .map_err(|error| Refusal::rest(&error))
}

/// The installation's preferences, on the disk instead of in `localStorage`.
///
/// `read` answers the whole document; `merge` applies a patch (`null` deletes a key) and
/// answers the document after it; `replace` is the migration path and nothing else. The
/// values stay **text** end to end: a width written as `"04"` must not come back as `4`.
#[allow(clippy::too_many_arguments)]
pub async fn local_prefs(kind: &str, entries: Option<Value>) -> Answer {
    let prefs = tazzina_core::prefs::Prefs::config()
        .ok_or_else(|| Refusal::blunt("no XDG_CONFIG_HOME and no HOME: nowhere to keep the preferences"))?;
    let as_value = |map: std::collections::BTreeMap<String, String>| -> Value {
        Value::Object(
            map.into_iter()
                .map(|(key, value)| (key, Value::String(value)))
                .collect(),
        )
    };
    match kind {
        "read" => Ok(as_value(prefs.read().map_err(|error| Refusal::blunt(error.to_string()))?)),
        "merge" => {
            let patch = patch_of(entries)?;
            Ok(as_value(
                prefs.merge(&patch).map_err(|error| Refusal::blunt(error.to_string()))?,
            ))
        }
        "replace" => {
            let entries = entries
                .and_then(|value| value.as_object().cloned())
                .ok_or_else(|| Refusal::blunt("entries are required to replace the preferences"))?;
            let mut map = std::collections::BTreeMap::new();
            for (key, value) in entries {
                let text = value
                    .as_str()
                    .ok_or_else(|| Refusal::blunt(format!("preference `{key}` is not text")))?;
                map.insert(key, text.to_string());
            }
            prefs.replace(&map).map_err(|error| Refusal::blunt(error.to_string()))?;
            Ok(as_value(map))
        }
        other => Err(Refusal::blunt(format!("unknown prefs kind `{other}`: read, merge or replace"))),
    }
}

/// `POST …/messages` with `notice_target`: a NOTICE, drawn like any other row.
pub async fn notice(server: &str, token: &str, network: &str, channel: &str, target: &str, body: &str, nick: Option<&str>) -> Answer {
    let rest = client(server)?.with_token(token);
    let row = rest
        .send_notice(network, channel, target, body)
        .await
        .map_err(|error| Refusal::rest(&error))?;
    Ok(room::echo(
        nick,
        &format!("{network}/{channel}"),
        &row,
    ))
}

/// `POST /networks/:slug/notify {"nicks": […]}`.
pub async fn notify_add(server: &str, token: &str, network: &str, nicks: Vec<String>) -> Answer {
    let rest = client(server)?.with_token(token);
    rest.notify_add(network, &nicks)
        .await
        .map_err(|error| Refusal::rest(&error))
}

/// `GET /networks/:slug/notify` — the watch list and the presence the server
/// already knows; live updates ride the user topic.
pub async fn notify_list(server: &str, token: &str, network: &str) -> Answer {
    let rest = client(server)?.with_token(token);
    let reply = rest
        .notify_list(network)
        .await
        .map_err(|error| Refusal::rest(&error))?;
    serde_json::to_value(reply).map_err(|error| Refusal::blunt(error.to_string()))
}

/// `DELETE /networks/:slug/notify/:nick`, or the bare path to clear the list.
pub async fn notify_remove(server: &str, token: &str, network: &str, nick: Option<&str>) -> Answer {
    let rest = client(server)?.with_token(token);
    match nick {
        Some(nick) => rest
            .notify_remove(network, nick)
            .await
            .map_err(|error| Refusal::rest(&error)),
        None => rest
            .notify_clear(network)
            .await
            .map_err(|error| Refusal::rest(&error)),
    }
}

/// `GET …/peer_avatar/:slug` — a peer's cached avatar, bytes and all.
///
/// The route comes from the wire (`avatar_url`), so it is passed through
/// untouched: it names the network **id**, a spelling this shell does not
/// otherwise use and must not invent.
pub async fn peer_avatar(server: &str, token: &str, route: &str) -> Answer {
    let rest = client(server)?.with_token(token);
    let avatar = rest
        .peer_avatar(route)
        .await
        .map_err(|error| Refusal::rest(&error))?;
    Ok(json!(avatar))
}

/// `GET /networks/:slug/perform`, and the `PUT` beside it when `save` is set:
/// the lines grappa runs server-side at 001, plus whether an oper password is
/// stored. `oper_pass` is leave-blank-to-keep, so `None` is «non toccarlo» and
/// `Some("")` is «cancellalo» — the two must not collapse into one.
pub async fn perform(server: &str, token: &str, network: &str, perform_list: Option<&str>, oper_pass: Option<&str>, save: Option<bool>) -> Answer {
    let rest = client(server)?.with_token(token);
    if save != Some(true) {
        let reply = rest
            .perform(network)
            .await
            .map_err(|error| Refusal::rest(&error))?;
        return serde_json::to_value(reply).map_err(|error| Refusal::blunt(error.to_string()));
    }
    let body = serde_json::to_value(tazzina_core::rest::PerformChange {
        perform_list: perform_list.map(str::to_string),
        oper_pass: oper_pass.map(str::to_string),
    })
    .map_err(|error| Refusal::blunt(error.to_string()))?;
    let reply = rest
        .perform_save(network, body)
        .await
        .map_err(|error| Refusal::rest(&error))?;
    serde_json::to_value(reply).map_err(|error| Refusal::blunt(error.to_string()))
}

/// The push surface a client token can reach: the VAPID key, the device roster,
/// the inline rename and the forget.
///
/// `vapid` needs no token (`/push/vapid-public-key` is unauthenticated by design),
/// the other three do. Registering a subscription is **not** here: it needs a real
/// endpoint and a P-256 keypair, which only a browser's `PushManager.subscribe`
/// produces.
#[allow(clippy::too_many_arguments)]
pub async fn push(server: &str, token: Option<&str>, kind: &str, id: Option<&str>, label: Option<Option<&str>>, endpoint: Option<&str>, p256dh: Option<&str>, auth: Option<&str>, provider: Option<&str>, supersedes: Option<&str>) -> Answer {
    if kind == "vapid" {
        let rest = client(server)?;
        let key = rest.vapid_public_key().await.map_err(|error| Refusal::rest(&error))?;
        return serde_json::to_value(key).map_err(|error| Refusal::blunt(error.to_string()));
    }
    let rest = client(server)?.with_token(token.unwrap_or_default());
    match kind {
        "list" => {
            let roster = rest.push_devices().await.map_err(|error| Refusal::rest(&error))?;
            serde_json::to_value(roster).map_err(|error| Refusal::blunt(error.to_string()))
        }
        "register" => {
            let endpoint = endpoint.ok_or_else(|| Refusal::blunt("endpoint is required to register a device"))?;
            let p256dh = p256dh.ok_or_else(|| Refusal::blunt("p256dh is required to register a device"))?;
            let auth = auth.ok_or_else(|| Refusal::blunt("auth is required to register a device"))?;
            let created = rest
                .push_subscription_add(
                    endpoint,
                    p256dh,
                    auth,
                    provider,
                    supersedes,
                )
                .await
                .map_err(|error| Refusal::rest(&error))?;
            serde_json::to_value(created).map_err(|error| Refusal::blunt(error.to_string()))
        }
        "rename" => {
            let handle = id.ok_or_else(|| Refusal::blunt("id is required to rename a device"))?;
            rest.push_device_rename(handle, label)
                .await
                .map_err(|error| Refusal::rest(&error))
        }
        "remove" => {
            let handle = id.ok_or_else(|| Refusal::blunt("id is required to forget a device"))?;
            rest.push_device_remove(handle)
                .await
                .map_err(|error| Refusal::rest(&error))
        }
        other => Err(Refusal::blunt(format!("unknown push kind `{other}`: vapid, list, register, rename or remove"))),
    }
}

/// `POST …/read-cursor`.
pub async fn read_cursor(server: &str, token: &str, network: &str, channel: &str, message_id: i64) -> Answer {
    let rest = client(server)?.with_token(token);
    rest.read_cursor(network, channel, message_id)
        .await
        .map_err(|error| Refusal::rest(&error))
}

/// `POST …/messages`. The echo comes back here *and* on the channel topic; the
/// socket is the authority on what the channel shows.
/// One typed line and the vocabulary Tab offers, from the crate that owns both.
///
/// `parse` answers what Enter should do; `commands` answers what Tab should
/// offer. They read the same table (`slash::WORDS`), so completion cannot name a
/// word the parser refuses — the divergence the webview used to keep by hand.
pub async fn slash(kind: &str, args: Value) -> Answer {
    match kind {
        "parse" => Ok(slash::parse_json(&args)),
        "commands" => Ok(json!({
            "commands": slash::commands(),
            "grants": slash::grants(),
        })),
        other => Err(Refusal::blunt(format!(
            "unknown slash kind `{other}`: parse or commands"
        ))),
    }
}

/// What the composer builds before a line leaves: a MODE line, a reply, an alias
/// expansion, a DCC fold, a user-mode line.
///
/// One door over seven kinds because they are one subject — the reader's own
/// input — and because each of them is a `*_json` function in `compose.rs`. What
/// comes back is a line to send, or `null` when nothing moved; nothing here can
/// fail, since an alias cycle is an error field and not a refusal.
pub async fn compose(kind: &str, args: Value) -> Answer {
    match kind {
        "alias" => Ok(compose::alias(&args)),
        "appendQuote" => Ok(compose::append_quote_json(&args)),
        "dccFold" => Ok(compose::fold_dcc(&args)),
        "dccMerge" => Ok(compose::merge_offers(&args)),
        "modeChange" => Ok(compose::mode_change(&args)),
        "quote" => Ok(compose::quote(&args)),
        "umodeChange" => Ok(compose::umode_change(&args)),
        other => Err(Refusal::blunt(format!(
            "unknown compose kind `{other}`: alias, appendQuote, dccFold, dccMerge, modeChange, quote or umodeChange"
        ))),
    }
}

pub async fn send(server: &str, token: &str, network: &str, channel: &str, body: &str, nick: Option<&str>) -> Answer {
    let rest = client(server)?.with_token(token);
    let row = rest
        .send_message(network, channel, body)
        .await
        .map_err(|error| Refusal::rest(&error))?;
    // Wrapped in `row`, exactly as the dev shell's `/dev/send` answers: the UI reads one
    // shape for both transports. The row is shaped here (`room::echo`) because `own` is a
    // comparison with the session's nick, and only this side is handed it — a shell that
    // compared it again would be a second copy of the rule.
    Ok(room::echo(
        nick,
        &format!("{network}/{channel}"),
        &row,
    ))
}

/// `POST /session/networks` — attach an additional network to this subject.
///
/// The server answers **204 with no body**; the ack here says the request was
/// accepted and nothing more. What makes it real is the next `/boot`, which is
/// what the app re-reads when this succeeds. The slug must be on the operator's
/// self-serve allowlist: `403 network_not_visitor_enabled` and `409
/// already_attached` are ordinary answers, and they travel with the server's own
/// words.
pub async fn session_attach(server: &str, token: &str, network: &str) -> Answer {
    let rest = client(server)?.with_token(token);
    rest.session_attach(network)
        .await
        .map_err(|error| Refusal::rest(&error))?;
    Ok(serde_json::json!({ "ok": true }))
}

/// `POST /api/uploads` — the file travels as base64 in JSON so the webview and
/// the dev shell send one shape. 201 `{url, slug, expires_at}`; a 413/415 is
/// an Err the door can print.
pub async fn upload(server: &str, token: &str, filename: &str, mime: Option<&str>, data_b64: &str, expire: Option<u64>) -> Answer {
    let rest = client(server)?.with_token(token);
    let reply = rest
        .upload_b64(filename, mime, data_b64, expire)
        .await
        .map_err(|error| Refusal::rest(&error))?;
    serde_json::to_value(reply).map_err(|error| Refusal::blunt(error.to_string()))
}

/// `POST /api/uploads/encrypted` — the same base64 shape as `upload`, for
/// ciphertext the server never decrypts: no MIME is sent (the stored type is the
/// marker), and the answer's `url` carries no extension.
pub async fn upload_encrypted(server: &str, token: &str, filename: &str, data_b64: &str, expire: Option<u64>) -> Answer {
    let rest = client(server)?.with_token(token);
    let reply = rest
        .upload_encrypted_b64(filename, data_b64, expire)
        .await
        .map_err(|error| Refusal::rest(&error))?;
    serde_json::to_value(reply).map_err(|error| Refusal::blunt(error.to_string()))
}

/// `PUT /networks/:slug/avatar` (multipart `file`) and the `DELETE` beside it —
/// the credential's own avatar, answered as the stored credential. Bytes travel
/// base64 so the two shells share one shape; `mime` is required on a PUT because
/// grappa accepts only an image there.
#[allow(clippy::too_many_arguments)]
pub async fn avatar(server: &str, token: &str, network: &str, data: Option<&str>, mime: Option<&str>, filename: Option<&str>) -> Answer {
    let rest = client(server)?.with_token(token);
    let reply = match (data, mime) {
        (Some(data), Some(mime)) => {
            let filename = filename.unwrap_or("avatar");
            rest.avatar_put(network, filename, mime, data).await
        }
        (None, None) => rest.avatar_delete(network).await,
        _ => {
            return Err(Refusal::blunt(
                "an avatar PUT needs both `data` and `mime`, a DELETE needs neither",
            ))
        }
    }
    .map_err(|error| Refusal::rest(&error))?;
    serde_json::to_value(reply).map_err(|error| Refusal::blunt(error.to_string()))
}

/// `GET …/directory?limit=&cursor=` — the cached LIST scan of one network.
#[allow(clippy::too_many_arguments)]
pub async fn directory(server: &str, token: &str, network: &str, limit: Option<u32>, cursor: Option<&str>) -> Answer {
    let rest = client(server)?.with_token(token);
    let reply = rest
        .directory(network, limit, cursor)
        .await
        .map_err(|error| Refusal::rest(&error))?;
    serde_json::to_value(reply).map_err(|error| Refusal::blunt(error.to_string()))
}

/// One page of scrollback, newest first. At most one cursor, like the server.
#[allow(clippy::too_many_arguments)]
pub async fn history(server: &str, token: &str, network: &str, channel: &str, before: Option<i64>, after: Option<i64>, around: Option<i64>, before_time: Option<i64>, after_time: Option<i64>, around_time: Option<i64>, limit: Option<u32>, nick: Option<&str>) -> Answer {
    let rest = client(server)?.with_token(token);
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
            return Err(Refusal::blunt(
                "one cursor at a time (before, after, around, before_time, after_time, around_time)",
            ))
        }
    };
    let rows = rest
        .history(
            network,
            channel,
            tazzina_core::rest::Page { cursor, limit },
        )
        .await
        .map_err(|error| Refusal::rest(&error))?;
    // A page of rows becomes a page of messages where the room lives: the order a thread
    // reads in, the rows that are not rows, and the runs of the bodies are all decided here.
    let rows = serde_json::to_value(&rows).map_err(|error| Refusal::blunt(error.to_string()))?;
    let page = rows.as_array().cloned().unwrap_or_default();
    Ok(room::page(
        nick,
        &format!("{network}/{channel}"),
        &page,
    ))
}

/// `GET …/messages/count` (§5e): the gap probe, with or without a cap.
pub async fn message_count(server: &str, token: &str, network: &str, channel: &str, after: i64, cap: Option<u32>) -> Answer {
    let rest = client(server)?.with_token(token);
    let counted = rest
        .message_count(network, channel, after, cap)
        .await
        .map_err(|error| Refusal::rest(&error))?;
    Ok(json!(counted))
}

/// `GET /me/settings/vhost`, and the `PUT` beside it when `selection` is set:
/// what this identity may bind, and what it chose. Not per network — a vhost is
/// a property of the subject, and `Some([])` is «nessuno», a real choice.
pub async fn vhost(server: &str, token: &str, selection: Option<Vec<String>>) -> Answer {
    let rest = client(server)?.with_token(token);
    let reply = match selection {
        Some(selection) => rest.vhost_set(selection).await,
        None => rest.vhost().await,
    }
    .map_err(|error| Refusal::rest(&error))?;
    serde_json::to_value(reply).map_err(|error| Refusal::blunt(error.to_string()))
}


/// A preference patch: `null` clears a key, a string sets it, anything else is a
/// request this client should not have sent.
fn patch_of(entries: Option<Value>) -> Result<std::collections::BTreeMap<String, Option<String>>, Refusal> {
    let entries = entries
        .and_then(|value| value.as_object().cloned())
        .ok_or_else(|| Refusal::blunt("entries are required to merge the preferences"))?;
    let mut patch = std::collections::BTreeMap::new();
    for (key, value) in entries {
        match value {
            Value::Null => {
                patch.insert(key, None);
            }
            Value::String(text) => {
                patch.insert(key, Some(text));
            }
            other => {
                return Err(Refusal::blunt(format!(
                    "preference `{key}` is not text: {other}"
                )))
            }
        }
    }
    Ok(patch)
}

/// The consent table of an encrypted chat (`CLIENT_PROTOCOL.md` §4i): the table,
/// the asking, and the three ways to answer or drop one.
///
/// One command with a `kind`. A refuse and a dismissal may go bodiless, and that is
/// a real choice rather than a shortcut: grappa then answers from `*` for the user,
/// which is the only answer an account with no device can give.
#[allow(clippy::too_many_arguments)]
pub async fn e2e_requests(server: &str, token: &str, network: &str, kind: &str, id: Option<i64>, target: Option<&str>, from: Option<&str>, payload: Option<&str>) -> Answer {
    let rest = client(server)?.with_token(token);
    match kind {
        "list" => serde_json::to_value(
            rest.e2e_requests(network)
                .await
                .map_err(|error| Refusal::rest(&error))?,
        )
        .map_err(|error| Refusal::blunt(error.to_string()))
        .map(e2e_lines::with_consent),
        "ask" => {
            let target = target.ok_or_else(|| Refusal::blunt("asking needs a `target`"))?;
            let from = from.ok_or_else(|| Refusal::blunt("asking needs a `from` device"))?;
            let payload = payload.unwrap_or(e2e_lines::CONSENT_PAYLOAD);
            serde_json::to_value(
                rest.e2e_request_ask(network, target, from, payload)
                    .await
                    .map_err(|error| Refusal::rest(&error))?,
            )
            .map_err(|error| Refusal::blunt(error.to_string()))
            .map(e2e_lines::with_consent)
        }
        "accept" => {
            let wanted = id.ok_or_else(|| Refusal::blunt("accepting needs an `id`"))?;
            let from = from.ok_or_else(|| Refusal::blunt("accepting needs a `from` device"))?;
            let payload = payload.unwrap_or(e2e_lines::CONSENT_PAYLOAD);
            rest.e2e_request_accept(network, wanted, from, payload)
                .await
                .map_err(|error| Refusal::rest(&error))
                .map(e2e_lines::with_consent)
        }
        "refuse" => {
            let wanted = id.ok_or_else(|| Refusal::blunt("refusing needs an `id`"))?;
            // A refusal that names a device is a line from it, so it carries the pair
            // like `ask`/`accept` do; one that names none goes from `*` for the user,
            // bodiless, which is the only answer an account with no device can give.
            let body = e2e_lines::refusal(from, payload);
            let (from, payload) = match &body {
                Some((from, payload)) => (Some(from.as_str()), Some(payload.as_str())),
                None => (None, None),
            };
            rest.e2e_request_refuse(network, wanted, from, payload)
                .await
                .map_err(|error| Refusal::rest(&error))
                .map(e2e_lines::with_consent)
        }
        "dismiss" => {
            let wanted = id.ok_or_else(|| Refusal::blunt("dismissing needs an `id`"))?;
            // A dismissal that names a device is a CANCEL — a line to the peer — and one
            // that names none is a plain dismissal of an answer or a lapsed asking. The
            // body is completed here (`e2e_lines::dismissal`) because `from` alone used
            // to travel as *no body at all*, which the wire reads as the second call:
            // the row went and the peer was never told.
            let body = e2e_lines::dismissal(from, payload);
            let (from, payload) = match &body {
                Some((from, payload)) => (Some(from.as_str()), Some(payload.as_str())),
                None => (None, None),
            };
            rest.e2e_request_dismiss(network, wanted, from, payload)
                .await
                .map_err(|error| Refusal::rest(&error))
                .map(e2e_lines::with_consent)
        }
        other => Err(Refusal::blunt(format!("unknown e2e_requests kind `{other}`: list, ask, accept, refuse or dismiss"))),
    }
}

/// One door for the network's settings writes — park/connect, identity, profile,
/// keepnick — because they are one family and every answer is the credential the
/// server saved. `kind` says which body is meant.
#[allow(clippy::too_many_arguments)]
pub async fn network(server: &str, token: &str, network: &str, kind: &str, connection_state: Option<&str>, reason: Option<&str>, nick: Option<&str>, ident: Option<&str>, realname: Option<&str>, age: Option<&str>, gender: Option<&str>, location: Option<&str>, languages: Option<&str>, custom: Option<&str>, keep_nick: Option<bool>, password: Option<&str>) -> Answer {
    use tazzina_core::rest::{ConnectionState, IdentityChange, ProfileChange};
    let rest = client(server)?.with_token(token);
    let reply = match kind {
        "state" => {
            let state = match connection_state {
                Some("parked") => ConnectionState::Parked,
                Some("connected") => ConnectionState::Connected,
                _ => return Err(Refusal::blunt("connection_state must be connected or parked")),
            };
            rest.network_state(network, state, reason.map(str::to_string)).await
        }
        "identity" => {
            rest.network_identity(
                network,
                IdentityChange {
                    nick: nick.map(str::to_string),
                    ident: ident.map(str::to_string),
                    realname: realname.map(str::to_string),
                },
            )
                .await
        }
        "profile" => {
            rest.network_profile(
                network,
                ProfileChange {
                    age: age.map(str::to_string),
                    gender: gender.map(str::to_string),
                    location: location.map(str::to_string),
                    languages: languages.map(str::to_string),
                    custom: custom.map(str::to_string),
                },
            )
            .await
        }
        "keep_nick" => {
            let keep = keep_nick
                .ok_or_else(|| Refusal::blunt("keep_nick is required: silence is not «off»"))?;
            rest.network_keep_nick(network, keep).await
        }
        "password" => {
            let password = password
                .filter(|password| !password.is_empty())
                .ok_or_else(|| {
                    Refusal::blunt("password is required: a blank one is not «clear it»")
                })?;
            rest.password_set(network, password).await
        }
        other => {
            return Err(Refusal::blunt(format!("unknown network write `{other}`: state, identity, profile, keep_nick or password")))
        }
    }
    .map_err(|error| Refusal::rest(&error))?;
    serde_json::to_value(reply).map_err(|error| Refusal::blunt(error.to_string()))
}

/// The E2E identity surface (`docs/E2E_PROTOCOL.md` §3): the devices grappa holds
/// for this account on one network, their registration, the signed list, the inbox
/// and the drop.
///
/// One command with a `kind`, because the seven are one subject — one identity per
/// network. Nothing here seals or opens a message: the Olm half is vodozemac and
/// belongs to the client's own engine, not to a REST door.
#[allow(clippy::too_many_arguments)]
pub async fn e2e(server: &str, token: &str, network: &str, kind: &str, did: Option<&str>, block: Option<Value>, list: Option<Value>, message: Option<Value>, ids: Option<Vec<i64>>, after: Option<i64>) -> Answer {
    let rest = client(server)?.with_token(token);
    match kind {
        "devices" => {
            let devices = rest
                .e2e_devices(network)
                .await
                .map_err(|error| Refusal::rest(&error))?;
            serde_json::to_value(devices)
                .map_err(|error| Refusal::blunt(error.to_string()))
                .map(e2e_lines::with_e2e_devices)
        }
        "register" => {
            let block = block.ok_or_else(|| Refusal::blunt("block is required to register a device"))?;
            rest.e2e_device_add(network, block)
                .await
                .map_err(|error| Refusal::rest(&error))
        }
        "remove" => {
            let handle = did.ok_or_else(|| Refusal::blunt("did is required to remove a device"))?;
            rest.e2e_device_remove(network, handle)
                .await
                .map_err(|error| Refusal::rest(&error))
        }
        "list" => rest
            .e2e_list(network)
            .await
            .map_err(|error| Refusal::rest(&error)),
        "list_put" => {
            let list = list.ok_or_else(|| Refusal::blunt("list is required to put a list"))?;
            rest.e2e_list_put(network, list)
                .await
                .map_err(|error| Refusal::rest(&error))
        }
        "inbox" => {
            let handle = did.ok_or_else(|| Refusal::blunt("did is required to read an inbox"))?;
            let inbox = rest
                .e2e_inbox(network, handle, after)
                .await
                .map_err(|error| Refusal::rest(&error))?;
            serde_json::to_value(inbox).map_err(|error| Refusal::blunt(error.to_string()))
        }
        "ack" => {
            let handle = did.ok_or_else(|| Refusal::blunt("did is required to ack an inbox"))?;
            let ids = ids.ok_or_else(|| Refusal::blunt("ids is required to ack an inbox"))?;
            rest.e2e_inbox_ack(network, handle, &ids)
                .await
                .map_err(|error| Refusal::rest(&error))
        }
        "send" => {
            let message = message.ok_or_else(|| Refusal::blunt("message is required to send"))?;
            rest.e2e_send(network, message)
                .await
                .map_err(|error| Refusal::rest(&error))
        }
        "drop" => rest
            .e2e_keys_drop(network)
            .await
            .map_err(|error| Refusal::rest(&error)),
        other => Err(Refusal::blunt(format!("unknown e2e kind `{other}`: devices, register, remove, list, list_put, inbox, ack, send or drop"))),
    }
}

/// The E2E **engine** door: what arrived, folded into rows a screen can draw.
///
/// The crypto is `tazzina_core::e2e_engine`, not this shell: the frames come from the
/// UI's own socket, the engine opens them, and this side does the three things that
/// need a token — ack the rows that were read, post the `nack`s the others owe, and
/// write the ratchet back to the disk it came from.
pub async fn e2e_engine(server: &str, token: &str, network: &str, account: Option<&str>, frames: Vec<Value>) -> Answer {
    use tazzina_core::e2e_engine::Inbound;

    let profile = e2e_lines::profile_of(server, account, network);
    let rest = client(server)?.with_token(token);
    let (mut engine, store) =
        tazzina_core::e2e_engine::Engine::open(&profile).map_err(|error| Refusal::blunt(error.to_string()))?;
    let did = engine.device.did.clone();

    // The queue is the only retry a message has: a push is a copy of a row and is never
    // replayed, so a pass that failed — the store would not open, the app was closed, the
    // socket dropped — is picked up here or nowhere. `frames` may be empty: that is a
    // drain, and it is what a shell asks for on connect.
    let queued: Vec<Inbound> = match rest.e2e_inbox(network, &did, None).await {
        Ok(inbox) => inbox
            .messages
            .iter()
            .filter_map(|row| Inbound::from_e2e_row(row, network))
            .collect(),
        // A device grappa has never heard of has no inbox yet: a 404 is the answer to a
        // first pass, not a failure. Anything else is worth saying and not worth failing
        // over — the pushed frames are still real, and the next drain asks again.
        Err(RestError::Api(api)) if api.status == 404 => Vec::new(),
        Err(error) => {
            eprintln!("inbox not read for {did}: {error}");
            Vec::new()
        }
    };
    // A push and its queue row are **one** message. The row wins, because it is the one
    // that can be acked; the pushed copy is folded only when the queue did not name it.
    let mut seen: std::collections::HashSet<String> =
        queued.iter().filter_map(Inbound::key).collect();
    let mut inbound = queued;
    for value in &frames {
        let Some(frame) = Inbound::from_value(value) else {
            continue;
        };
        if let Some(key) = frame.key() {
            if !seen.insert(key) {
                continue;
            }
        }
        inbound.push(frame);
    }

    let pass = engine.pass(&inbound);
    // Save **before** the ack, and in the order `Engine::save` keeps. The ack drains the
    // queue, so a ratchet that never reached the disk is a message nothing can open
    // again; this way a failed write answers with a refusal, the rows are still queued,
    // and the next pass — or the next drain — tries again.
    engine
        .save(&store, &profile)
        .map_err(|error| Refusal::blunt(error.to_string()))?;
    if !pass.acks.is_empty() {
        if let Err(error) = rest.e2e_inbox_ack(network, &did, &pass.acks).await {
            // A failed ack costs a second read and nothing else: the rows are still
            // queued, and the ledger makes the repeat an ack instead of a second fold.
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
        if let Err(error) = rest.e2e_send(network, body).await {
            eprintln!("nack refused for {}: {error}", refusal.target);
        }
    }
    serde_json::to_value(&pass)
        .map_err(|error| Refusal::blunt(error.to_string()))
        .map(e2e_lines::with_e2e_pass)
}

/// What a reader may do with the pins: the four actions of the trust page.
///
/// A pin is the only thing standing between a peer and an impostor, and every one of
/// these four is a decision the **user** takes — nothing here is inferred from the wire.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TrustAction {
    /// List the pins. Touches nothing.
    Read,
    /// Trust the master an alarm carried, in place of the one that changed. Trusted, and
    /// **not** verified: a re-pin answers an alarm, it does not check a key in person.
    Repin,
    /// The in-person half: the reader compared the key on the other device, so this
    /// master is marked verified wherever it is pinned.
    Verify,
    /// Drop a pin. The exit a wrong pin and a peer that is gone both need.
    Forget,
}

/// The trust page's arguments, checked before a store is opened.
///
/// The peer comes back trimmed and as the pane sent it; the engine folds it, because
/// the fold is the protocol's and one copy of it is enough. `master` is only ever text
/// here: the canonical encoding is parsed in the engine, where vodozemac lives.
pub fn trust_action(
    action: &str,
    peer: Option<&str>,
    master: Option<&str>,
) -> Result<(TrustAction, String, Option<String>), Refusal> {
    let asked = action.trim();
    let peer = peer.unwrap_or_default().trim().to_string();
    let master = master.map(str::trim).filter(|key| !key.is_empty()).map(str::to_string);
    let named = |what: &str| -> Result<String, Refusal> {
        if peer.is_empty() {
            return Err(Refusal::blunt(format!("{what} richiede il nick")));
        }
        Ok(peer.clone())
    };
    match asked {
        "read" => Ok((TrustAction::Read, peer, master)),
        "repin" => {
            let who = named("rifidarsi")?;
            let key = master.ok_or_else(|| {
                Refusal::blunt("rifidarsi richiede la chiave che l'avviso ha mostrato")
            })?;
            Ok((TrustAction::Repin, who, Some(key)))
        }
        "verify" => Ok((TrustAction::Verify, named("la verifica")?, master)),
        "forget" => Ok((TrustAction::Forget, named("dimenticare un pin")?, master)),
        other => Err(Refusal::blunt(format!(
            "azione sconosciuta `{other}`: read, repin, verify o forget"
        ))),
    }
}

/// The **trust** door: the pins of one identity, and the three decisions a reader can
/// take about them.
///
/// It is here rather than in the webview because the pins are file state under the
/// config directory, and a page that edited its copy would be a second source of truth.
/// `token` is taken and not used: no REST route is asked — the signed list a pin is
/// checked against arrived with the peer's keys and is already on the disk — and
/// keeping the argument means the four transports keep one shape.
pub async fn e2e_trust(
    server: &str,
    _token: &str,
    network: &str,
    account: Option<&str>,
    peer: Option<&str>,
    master: Option<&str>,
    action: &str,
) -> Answer {
    let (action, peer, master) = trust_action(action, peer, master)?;
    let profile = e2e_lines::profile_of(server, account, network);
    // `open` writes a fresh device for a profile that has none, so even a listing can be
    // the first thing a shell asks for.
    let (mut engine, store) = tazzina_core::e2e_engine::Engine::open(&profile)
        .map_err(|error| Refusal::blunt(error.to_string()))?;
    let saved = |engine: &tazzina_core::e2e_engine::Engine| -> Answer {
        engine
            .save(&store, &profile)
            .map_err(|error| Refusal::blunt(error.to_string()))?;
        Ok(engine.pins_json())
    };
    match action {
        TrustAction::Read => {}
        TrustAction::Repin => {
            let key = master.unwrap_or_default();
            engine
                .repin(&peer, &key)
                .map_err(|error| Refusal::blunt(error.to_string()))?;
            return saved(&engine);
        }
        TrustAction::Verify => {
            // Nothing pinned is not a successful verification: there is no key to mark,
            // and answering «fatto» would tell the reader a peer is checked that is not.
            if engine.pins.get(&peer).is_none() {
                return Err(Refusal::new(404, format!("nessun pin per {peer}")));
            }
            engine.pins.verify(&peer);
            return saved(&engine);
        }
        TrustAction::Forget => {
            if engine.pins.forget(&peer).is_none() {
                return Err(Refusal::new(404, format!("nessun pin per {peer}")));
            }
            return saved(&engine);
        }
    }
    Ok(engine.pins_json())
}

/// `GET /me/settings/aliases`, and the `PUT` beside it when `aliases` is set:
/// the identity's command aliases. `Some({})` is «cancellali tutti» — the body is
/// wrapped under an `aliases` key precisely so an empty map is a request.
pub async fn aliases(server: &str, token: &str, aliases: Option<std::collections::BTreeMap<String, String>>) -> Answer {
    let rest = client(server)?.with_token(token);
    let reply = match aliases {
        Some(aliases) => rest.aliases_save(aliases).await,
        None => rest.aliases().await,
    }
    .map_err(|error| Refusal::rest(&error))?;
    serde_json::to_value(reply).map_err(|error| Refusal::blunt(error.to_string()))
}

/// The per-identity switches of `/me/settings/*` a client can act on: the upload
/// TTL, the pre-upload confirm, the peer-profile opt-in, and the display map.
///
/// One command with a `kind`, like the network's own writes. The read/write split
/// follows the body: for the two booleans an absent key **reads** and a present
/// one writes; for the TTL an absent key reads, `null` clears back to the host's
/// default and a number pins it — so that field is a raw `Value` here and not an
/// `Option<u32>`, because «absent» and «null» are different requests.
#[allow(clippy::too_many_arguments)]
pub async fn prefs(server: &str, token: &str, kind: &str, upload_ttl_seconds: Option<Option<Value>>, show_peer_profiles: Option<bool>, upload_confirm_enabled: Option<bool>, display_prefs: Option<tazzina_core::rest::DisplayPrefs>, setting: Option<&str>, value: Option<Value>, verb: Option<&str>) -> Answer {
    let rest = client(server)?.with_token(token);
    match kind {
        "ttl" => {
            // Three requests, not two: an absent field reads, `null` clears back to the
            // host's default, a number pins it. `Option<Value>` answered the first for
            // both of the first two (serde reads a JSON `null` as the same absence a
            // missing key gives), so the ladder's first rung — «Come decide il server» —
            // sent a read and the panel reported the value it already held as saved.
            let answer = match upload_ttl_seconds {
                None => rest.upload_ttl().await,
                Some(None) => rest.upload_ttl_set(None).await,
                Some(Some(value)) => {
                    let seconds = value
                        .as_u64()
                        .and_then(|count| u32::try_from(count).ok())
                        .ok_or_else(|| Refusal::blunt("upload_ttl_seconds is a positive integer or null"))?;
                    rest.upload_ttl_set(Some(seconds)).await
                }
            }
            .map_err(|error| Refusal::rest(&error))?;
            serde_json::to_value(answer).map_err(|error| Refusal::blunt(error.to_string()))
        }
        "peer_profiles" => {
            let answer = match show_peer_profiles {
                None => rest.peer_profiles().await,
                Some(enabled) => rest.peer_profiles_set(enabled).await,
            }
            .map_err(|error| Refusal::rest(&error))?;
            serde_json::to_value(answer).map_err(|error| Refusal::blunt(error.to_string()))
        }
        "upload_confirm" => {
            let answer = match upload_confirm_enabled {
                None => rest.upload_confirm().await,
                Some(enabled) => rest.upload_confirm_set(enabled).await,
            }
            .map_err(|error| Refusal::rest(&error))?;
            serde_json::to_value(answer).map_err(|error| Refusal::blunt(error.to_string()))
        }
        "display_prefs" => {
            let answer = match &display_prefs {
                None => rest.display_prefs().await,
                Some(prefs) => rest.display_prefs_set(prefs).await,
            }
            .map_err(|error| Refusal::rest(&error))?;
            serde_json::to_value(answer).map_err(|error| Refusal::blunt(error.to_string()))
        }
        // The six per-key doors of `/me/settings/*`, one arm: the shape is the
        // same and only the path/field spelling differs (`rest::Setting` has
        // both, so a shell cannot derive one from the other).
        "setting" => {
            let name = setting.ok_or_else(|| Refusal::blunt("a setting needs a `setting` name"))?;
            let which = tazzina_core::rest::Setting::from_name(name).ok_or_else(|| Refusal::blunt(format!("unknown setting `{name}`: ban_mask_form, auto_away_debounce, auto_away_reason, \
                     away_nick_suffix, quit_part_reason or notification_prefs")))?;
            let answer = match value {
                None => rest.setting(which).await,
                Some(value) => rest.setting_set(which, value).await,
            }
            .map_err(|error| Refusal::rest(&error))?;
            Ok(answer)
        }
        // `POST /me/settings/command-counts`: a different verb, a different
        // answer (`{command_counts: {verb: n}}`).
        "command_count" => {
            let verb = verb.ok_or_else(|| Refusal::blunt("a command_count needs a `verb`"))?;
            rest.command_count(verb)
                .await
                .map_err(|error| Refusal::rest(&error))
        }
        other => Err(Refusal::blunt(format!("unknown prefs kind `{other}`: ttl, peer_profiles, upload_confirm, display_prefs, setting or command_count"))),
    }
}

/// `GET /boot` — windows, rows and the snapshot a cold start reads. Returned as
/// JSON: the shell has no type of its own to add to it.
pub async fn boot(server: &str, token: &str) -> Answer {
    let rest = client(server)?.with_token(token);
    let reply = rest.boot().await.map_err(|error| Refusal::rest(&error))?;
    let value = serde_json::to_value(reply).map_err(|error| Refusal::blunt(error.to_string()))?;
    // Assembled where it enters: the row's codes are resolved and the window walk
    // is done once, on the trip the cold start already pays for.
    Ok(boot_fold::with_boot(with_mirc(value)))
}

/// `GET /api/config` — the three numbers the shell gates on, under the names the
/// door chip prints.
pub async fn probe(server: &str) -> Answer {
    let rest = client(server)?;
    let config = rest.config().await.map_err(|error| Refusal::rest(&error))?;
    Ok(json!({
        "server": config.server,
        "version": config.version,
        "protocol": config.protocol_version,
        "floor": config.min_protocol_version,
        "push": config.push_content_encoding,
    }))
}

/// `POST /auth/totp/verify` — the code against a login's challenge. The answer is
/// the login envelope, the same one `login` hands back.
pub async fn totp_verify(server: &str, challenge_token: &str, code: &str) -> Answer {
    let rest = client(server)?;
    let reply = rest
        .totp_verify(challenge_token, code)
        .await
        .map_err(|error| Refusal::rest(&error))?;
    Ok(login_json(&reply))
}

/// `POST /auth/passkeys/options` — the WebAuthn options for a passwordless
/// account, passed through untouched for `navigator.credentials.get`.
pub async fn passkey_options(server: &str, identifier: &str) -> Answer {
    let rest = client(server)?;
    let options = rest
        .passkey_options(identifier)
        .await
        .map_err(|error| Refusal::rest(&error))?;
    Ok(json!({ "options": options }))
}

/// `POST /auth/passkeys/verify` — the assertion back from the device.
pub async fn passkey_verify(server: &str, assertion: Value) -> Answer {
    let rest = client(server)?;
    let reply = rest
        .passkey_verify(assertion)
        .await
        .map_err(|error| Refusal::rest(&error))?;
    Ok(login_json(&reply))
}

/// `POST /auth/passkeys/second-factor` — the same assertion, for an account whose
/// second factor is the device rather than a code.
pub async fn passkey_second_factor(server: &str, assertion: Value) -> Answer {
    let rest = client(server)?;
    let reply = rest
        .passkey_second_factor(assertion)
        .await
        .map_err(|error| Refusal::rest(&error))?;
    Ok(login_json(&reply))
}

/// `POST /auth/passkeys/recover` — the recovery code, spent once, against the
/// account the identifier names.
pub async fn passkey_recover(server: &str, identifier: &str, recovery_code: &str) -> Answer {
    let rest = client(server)?;
    let reply = rest
        .passkey_recover(identifier, recovery_code)
        .await
        .map_err(|error| Refusal::rest(&error))?;
    Ok(login_json(&reply))
}

/// `POST /auth/share/consume` — the visitor's half of a share: the token in, the
/// login envelope out.
pub async fn share_consume(server: &str, token: &str) -> Answer {
    let rest = client(server)?;
    let reply = rest
        .share_consume(token)
        .await
        .map_err(|error| Refusal::rest(&error))?;
    Ok(login_json(&reply))
}

/// `DELETE /archive/:target` — destructive and irreversible; the pane asks first.
pub async fn archive_purge(server: &str, token: &str, network: &str, target: &str) -> Answer {
    let rest = client(server)?.with_token(token);
    rest.archive_purge(network, target)
        .await
        .map_err(|error| Refusal::rest(&error))?;
    Ok(Value::Null)
}

/// `GET /themes`, `GET /me/theme`, `PUT /me/theme` — the gallery and the pick —
/// plus the author's half (`create`/`update`) and the two background doors, which
/// is why the argument list is long: they are one family behind one `kind`.
#[allow(clippy::too_many_arguments)]
pub async fn theme(server: &str, token: &str, kind: &str, light: Option<i64>, dark: Option<i64>, id: Option<i64>, name: Option<&str>, payload: Option<Value>, url: Option<&str>, filename: Option<&str>, mime: Option<&str>, data_b64: Option<&str>) -> Answer {
    let rest = client(server)?.with_token(token);
    match kind {
        "list" => serde_json::to_value(rest.themes().await.map_err(|error| Refusal::rest(&error))?)
            .map_err(|error| Refusal::blunt(error.to_string()))
            .map(theme_model::with_theme_model),
        "active" => serde_json::to_value(rest.me_theme().await.map_err(|error| Refusal::rest(&error))?)
            .map_err(|error| Refusal::blunt(error.to_string()))
            .map(theme_model::with_theme_model),
        "apply" => {
            let light = light.ok_or_else(|| Refusal::blunt("applying a theme needs a `light` id"))?;
            serde_json::to_value(
                rest.me_theme_set(light, dark)
                    .await
                    .map_err(|error| Refusal::rest(&error))?,
            )
            .map_err(|error| Refusal::blunt(error.to_string()))
        }
        "mine" => {
            let answer = rest.my_themes().await.map_err(|error| Refusal::rest(&error))?;
            serde_json::to_value(answer)
                .map_err(|error| Refusal::blunt(error.to_string()))
                .map(theme_model::with_theme_model)
        }
        "copy" => {
            let wanted = id.ok_or_else(|| Refusal::blunt("copying a theme needs an `id`"))?;
            let answer = rest
                .theme_copy(wanted)
                .await
                .map_err(|error| Refusal::rest(&error))?;
            serde_json::to_value(answer)
                .map_err(|error| Refusal::blunt(error.to_string()))
                .map(theme_model::with_theme_model)
        }
        "publish" => {
            let wanted = id.ok_or_else(|| Refusal::blunt("publishing a theme needs an `id`"))?;
            let answer = rest
                .theme_publish(wanted)
                .await
                .map_err(|error| Refusal::rest(&error))?;
            serde_json::to_value(answer).map_err(|error| Refusal::blunt(error.to_string()))
        }
        "unpublish" => {
            let wanted = id.ok_or_else(|| Refusal::blunt("unpublishing a theme needs an `id`"))?;
            let answer = rest
                .theme_unpublish(wanted)
                .await
                .map_err(|error| Refusal::rest(&error))?;
            serde_json::to_value(answer).map_err(|error| Refusal::blunt(error.to_string()))
        }
        "delete" => {
            let wanted = id.ok_or_else(|| Refusal::blunt("deleting a theme needs an `id`"))?;
            let reply = rest
                .theme_delete(wanted)
                .await
                .map_err(|error| Refusal::rest(&error))?;
            serde_json::to_value(reply).map_err(|error| Refusal::blunt(error.to_string()))
        }
        "create" => {
            let wanted = name.ok_or_else(|| Refusal::blunt("creating a theme needs a `name`"))?;
            let tokens = payload.ok_or_else(|| Refusal::blunt("creating a theme needs a `payload`"))?;
            // The server takes the whole token model or none, and answers its
            // refusal with a 422 that names no field: the check is here so the
            // reader is told which one.
            let tokens = theme_model::sanitize(wanted, &tokens)
                .map_err(|problem| Refusal::blunt(problem.code()))?;
            let answer = rest
                .theme_create(wanted, tokens)
                .await
                .map_err(|error| Refusal::rest(&error))?;
            serde_json::to_value(answer)
                .map_err(|error| Refusal::blunt(error.to_string()))
                .map(theme_model::with_theme_model)
        }
        "update" => {
            let wanted = id.ok_or_else(|| Refusal::blunt("updating a theme needs an `id`"))?;
            let renamed = name.ok_or_else(|| Refusal::blunt("updating a theme needs a `name`"))?;
            let tokens = payload.ok_or_else(|| Refusal::blunt("updating a theme needs a `payload`"))?;
            let tokens = theme_model::sanitize(renamed, &tokens)
                .map_err(|problem| Refusal::blunt(problem.code()))?;
            let answer = rest
                .theme_update(wanted, renamed, tokens)
                .await
                .map_err(|error| Refusal::rest(&error))?;
            serde_json::to_value(answer)
                .map_err(|error| Refusal::blunt(error.to_string()))
                .map(theme_model::with_theme_model)
        }
        "backgrounds" => {
            let answer = rest.theme_backgrounds().await.map_err(|error| Refusal::rest(&error))?;
            Ok(theme_model::with_theme_model(answer))
        }
        "background_url" => {
            let address = url.ok_or_else(|| Refusal::blunt("re-hosting a background needs a `url`"))?;
            let answer = rest
                .theme_background_url(address)
                .await
                .map_err(|error| Refusal::rest(&error))?;
            serde_json::to_value(answer).map_err(|error| Refusal::blunt(error.to_string()))
        }
        "background_file" => {
            let file = filename.ok_or_else(|| Refusal::blunt("uploading a background needs a `filename`"))?;
            let bytes = data_b64.ok_or_else(|| Refusal::blunt("uploading a background needs `data_b64`"))?;
            let answer = rest
                .theme_background_b64(file, mime, bytes)
                .await
                .map_err(|error| Refusal::rest(&error))?;
            serde_json::to_value(answer).map_err(|error| Refusal::blunt(error.to_string()))
        }
        other => Err(Refusal::blunt(format!("unknown theme kind `{other}`: list, active, apply, mine, copy, publish, unpublish, delete, create, update, backgrounds, background_url or background_file"))),
    }
}

/// The two things every row must carry so the webview never parses mIRC codes:
/// the **runs** (attributes resolved, colours already `#rrggbb`) and the **plain**
/// text (codes gone, for copy and quote).
///
/// The seam is here because both shells hand rows through this crate: the boot
/// door below, and the `applied` value each socket loop forwards. A row is an
/// object with a `kind` and a `body`; nothing else in the wire has that pair.
/// Every frame a shell hands to a screen, dressed once: rows resolved (`mirc`),
/// the 005 read, and the roster ordered and grouped.
///
/// The two walks are chained here and not left to each transport, so a shell
/// cannot dress a frame with one and forget the other.
pub fn dress(value: Value) -> Value {
    compose::with_mode_rows(numerics::with_numerics(roster::with_roster(with_mirc(value))))
}

/// Lends an `id` to an answer that is a window's contents without the window, so
/// a window-walking seam can visit it, and takes the loan back.
fn borrowed_window(answer: Value, walk: impl FnOnce(Value) -> Value) -> Value {
    let Value::Object(mut map) = answer else {
        return answer;
    };
    if map.contains_key("id") {
        return walk(Value::Object(map));
    }
    map.insert("id".to_string(), json!(0));
    let mut walked = walk(Value::Object(map));
    if let Value::Object(inner) = &mut walked {
        inner.remove("id");
    }
    walked
}

pub fn with_mirc(value: Value) -> Value {
    match value {
        Value::Object(mut map) => {
            if let Some(Value::String(body)) = map.get("body").cloned() {
                if map.contains_key("kind") {
                    map.insert("plain".into(), Value::String(tazzina_core::mirc::plain(&body)));
                    map.insert(
                        "runs".into(),
                        serde_json::to_value(tazzina_core::mirc::parse(&body))
                            .unwrap_or(Value::Null),
                    );
                }
            }
            // A window that has heard the network's 005 gets the two things the
            // screen derives from it, resolved here: the ranks (highest first) and
            // the mode letters with their kind and whether they take a parameter.
            // Readers that re-derive them in the webview are the duplication this
            // crate exists to end.
            if let Some(isupport) = map.get("isupport").cloned() {
                if let Ok(table) = serde_json::from_value::<tazzina_core::isupport::Isupport>(isupport) {
                    let ranks = tazzina_core::isupport::ranks_of(Some(&table));
                    let modes: Vec<Value> = tazzina_core::isupport::channel_modes(Some(&table))
                        .into_iter()
                        .map(|(letter, kind)| {
                            let takes = tazzina_core::isupport::takes_argument(Some(&table), &letter);
                            json!({"letter": letter, "kind": kind, "takesArgument": takes})
                        })
                        .collect();
                    map.insert("ranks".into(), serde_json::to_value(ranks).unwrap_or(Value::Null));
                    map.insert("modes".into(), Value::Array(modes));
                }
            }
            // A window's topic is drawn with the same renderer, so it gets the same
            // two fields under its own names.
            if let Some(Value::String(topic)) = map.get("topic").cloned() {
                map.insert(
                    "topicPlain".into(),
                    Value::String(tazzina_core::mirc::plain(&topic)),
                );
                map.insert(
                    "topicRuns".into(),
                    serde_json::to_value(tazzina_core::mirc::parse(&topic)).unwrap_or(Value::Null),
                );
            }
            let walked: serde_json::Map<String, Value> = map
                .into_iter()
                .map(|(key, value)| (key, with_mirc(value)))
                .collect();
            Value::Object(walked)
        }
        Value::Array(items) => Value::Array(items.into_iter().map(with_mirc).collect()),
        other => other,
    }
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

    /// The trust page's four actions, and every argument each of them cannot do without.
    /// Checked here because the check needs no store: a `repin` with no key must be a
    /// refusal before anything is opened, never a pin of the empty string.
    #[test]
    fn the_trust_actions_ask_for_what_they_need() {
        assert_eq!(
            trust_action(" read ", None, None).unwrap(),
            (TrustAction::Read, String::new(), None)
        );
        assert_eq!(
            trust_action("repin", Some(" vjt "), Some(" aa ")).unwrap(),
            (TrustAction::Repin, "vjt".to_string(), Some("aa".to_string()))
        );
        assert_eq!(
            trust_action("verify", Some("vjt"), None).unwrap(),
            (TrustAction::Verify, "vjt".to_string(), None)
        );
        assert_eq!(
            trust_action("forget", Some("vjt"), None).unwrap(),
            (TrustAction::Forget, "vjt".to_string(), None)
        );

        // A re-pin with no key is the alarm's decision without the alarm's key.
        let nameless = trust_action("repin", Some("vjt"), None).unwrap_err();
        assert_eq!(nameless.status, 400);
        assert_eq!(trust_action("repin", Some("vjt"), Some("  ")).unwrap_err().status, 400);
        // Nothing to act on: no nick.
        for action in ["repin", "verify", "forget"] {
            let refused = trust_action(action, Some("   "), Some("aa")).unwrap_err();
            assert_eq!(refused.status, 400, "{action} with no nick");
        }
        assert_eq!(trust_action("verify", None, None).unwrap_err().status, 400);
        // An action nobody defined is said, with the four that exist.
        let unknown = trust_action("trust", Some("vjt"), Some("aa")).unwrap_err();
        assert_eq!(unknown.status, 400);
        assert!(unknown.message.contains("read, repin, verify o forget"), "{}", unknown.message);
    }

    /// The one seam the webview relies on: a row arrives with its runs already
    /// resolved, and its topic too. If this stops decorating, every body on screen
    /// goes back to being parsed in the browser — silently, because a raw body still
    /// draws, just without the attributes the sender chose.
    #[test]
    fn a_row_and_a_topic_arrive_with_their_runs() {
        let payload = json!({
            "windows": [{
                "id": "azzurra/#tazzina",
                "topic": "\u{2}benvenuti\u{2}",
                "rows": [{"kind": "privmsg", "sender": "pippo", "body": "\u{2}forte\u{2} e \u{3}4rosso"}]
            }]
        });
        let decorated = with_mirc(payload);
        let window = &decorated["windows"][0];
        let row = &window["rows"][0];

        assert_eq!(row["plain"], json!("forte e rosso"));
        let runs = row["runs"].as_array().expect("runs are an array");
        assert_eq!(runs.iter().map(|r| r["text"].as_str().unwrap()).collect::<String>(), "forte e rosso");
        assert_eq!(runs[0]["bold"], json!(true));
        // The colour is resolved to a hex the renderer can paint, not to an index.
        assert_eq!(runs.last().unwrap()["fg"], json!("#ff0000"));

        assert_eq!(window["topicPlain"], json!("benvenuti"));
        assert_eq!(window["topicRuns"][0]["bold"], json!(true));
    }

    /// The window's derivations, resolved where the 005 is already parsed: ranks in
    /// the network's own order, and every channel-mode letter with its kind and
    /// whether it takes a parameter. The webview used to walk the table for these on
    /// every row it drew.
    #[test]
    fn a_window_that_heard_the_005_carries_its_ranks_and_modes() {
        let payload = json!({
            "windows": [{
                "id": "azzurra/#tazzina",
                "isupport": {
                    "chanmodes": {"a": ["b"], "b": ["k"], "c": ["l"], "d": ["i", "t"]},
                    "prefix": {"q": "~", "o": "@", "v": "+"},
                    "prefixOrder": ["q", "o", "v"],
                    "chantypes": ["#"],
                    "listModesQueryable": ["b"],
                    "maxlist": {},
                    "nicklen": null,
                    "channellen": null,
                    "topiclen": null,
                    "casemapping": "ascii",
                    "frameBudgetBase": null,
                    "network": "Azzurra"
                }
            }]
        });
        let window = &with_mirc(payload)["windows"][0];

        assert_eq!(window["ranks"], json!(["~", "@", "+"]));
        let modes = window["modes"].as_array().expect("modes are an array");
        assert_eq!(modes.len(), 5);
        // `b` is a list mode, `k` always takes a value, `l` only when it is set, and
        // `i`/`t` are switches.
        assert_eq!(modes[0], json!({"letter": "b", "kind": "a", "takesArgument": true}));
        assert_eq!(modes[2], json!({"letter": "l", "kind": "c", "takesArgument": true}));
        assert_eq!(modes[4], json!({"letter": "t", "kind": "d", "takesArgument": false}));
    }

}
