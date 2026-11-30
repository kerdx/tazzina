//! `open_query_window` / `close_query_window`, round-tripped against a grappa
//! you own.
//!
//! ```sh
//! GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_query -- --ignored --nocapture
//! ```
//!
//! What it proves: both verbs are answered `{:reply, :ok}` on the user topic, and
//! the server's own `query_windows_list` says the row appeared and then went
//! away. That list is the truth every client draws from, so a close that only
//! edited this window would leave the conversation in everybody else's sidebar —
//! which is exactly the half-finished state PARITY called out.

use std::time::Duration;

use serde_json::json;
use tazzina_core::command::Command;
use tazzina_core::phoenix::Frame;
use tazzina_core::rest::{LoginStep, Rest};
use tazzina_core::{event, ws};
use url::Url;

fn setting(name: &str, fallback: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| fallback.to_string())
}
/// Wait for a `query_windows_list` that names `nick`, or for one that does not.
async fn wait_for_list(frames: &mut ws::Stream, nick: &str, present: bool) {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(15);
    loop {
        let left = deadline.saturating_duration_since(tokio::time::Instant::now());
        let next = tokio::time::timeout(left, ws::next_frame(frames))
            .await
            .unwrap_or_else(|_| {
                panic!(
                    "no `query_windows_list` with `{nick}` {} within 15 s",
                    if present { "in it" } else { "left out" }
                )
            });
        let Some(Ok(frame)) = next else {
            panic!("the socket closed while waiting for `query_windows_list`");
        };
        if frame.event != "event" {
            continue;
        }
        let payload = frame.payload;
        if payload.get("kind").and_then(|kind| kind.as_str()) != Some("query_windows_list") {
            continue;
        }
        let listed = payload
            .get("windows")
            .and_then(|windows| windows.as_object())
            .map(|networks| {
                networks
                    .values()
                    .filter_map(|entries| entries.as_array())
                    .flatten()
                    .any(|row| row.get("target_nick").and_then(|v| v.as_str()) == Some(nick))
            })
            .unwrap_or(false);
        if listed == present {
            return;
        }
    }
}

#[tokio::test]
#[ignore = "needs a live grappa: see the file's own header"]
async fn a_conversation_opens_and_closes_on_the_servers_own_list() {
    let server = setting("GRAPPA_SERVER", "http://localhost:4000");
    let user = setting("GRAPPA_USER", "tazzina");
    let network = setting("GRAPPA_NETWORK", "azzurra");
    let peer = setting("GRAPPA_PEER", "pippo");
    let password = std::env::var("GRAPPA_PASSWORD")
        .expect("GRAPPA_PASSWORD: the account's password, from the harness output");

    let base = Url::parse(&server).expect("GRAPPA_SERVER is not a URL");
    let rest = Rest::new(base.clone()).expect("a REST client");
    let LoginStep::Done(login) = rest
        .login_step(&user, &password)
        .await
        .expect("the login was refused")
    else {
        panic!("the account answered a TOTP challenge");
    };
    let rest = rest.with_token(login.token.clone());

    let boot = rest.boot().await.expect("the boot was refused");
    let id = boot
        .networks
        .iter()
        .find(|entry| entry.slug == network)
        .map(|entry| entry.id)
        .expect("the network is not in /boot");

    let (mut sink, mut frames) = ws::connect(&ws::Connect {
        base: &base,
        token: &login.token,
        client_proto: None,
    })
    .await
    .expect("the socket upgrade was refused");

    let topic = event::user_topic(&user);
    ws::send(
        &mut sink,
        &Frame::join(topic.clone(), json!({})).with_ref("join-1"),
    )
    .await
    .expect("the join was refused");

    ws::send(
        &mut sink,
        &Command::OpenQuery {
            network: id,
            nick: peer.clone(),
        }
        .frame(topic.clone(), "open-1"),
    )
    .await
    .expect("the open push was refused");
    wait_for_list(&mut frames, &peer, true).await;

    ws::send(
        &mut sink,
        &Command::CloseQuery {
            network: id,
            nick: peer.clone(),
        }
        .frame(topic, "close-1"),
    )
    .await
    .expect("the close push was refused");
    wait_for_list(&mut frames, &peer, false).await;
}
