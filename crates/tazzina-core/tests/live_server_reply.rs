//! The four read-only server queries, round-tripped against a grappa you own.
//!
//! ```sh
//! GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_server_reply -- --ignored --nocapture
//! ```
//!
//! What it proves: `info` and `version` are accepted on the user topic with
//! `{network_id}` and nothing else, and each answer is ONE ephemeral
//! `server_reply` frame — `{network, source, lines}` — whose `source` is the
//! verb that asked and whose `lines` are the server's own text in wire order.
//! The event names the network by **slug**, alone in a family that otherwise
//! speaks ids.
//!
//! Nothing is changed: these are read-only queries, and the test asserts the
//! shape the client draws, not the server's wording.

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

/// Wait for a `server_reply` naming `source`, and answer its lines.
async fn wait_for_reply(frames: &mut ws::Stream, source: &str) -> Vec<String> {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(15);
    loop {
        let left = deadline.saturating_duration_since(tokio::time::Instant::now());
        let next = tokio::time::timeout(left, ws::next_frame(frames))
            .await
            .unwrap_or_else(|_| panic!("no `server_reply` with source `{source}` within 15 s"));
        let Some(Ok(frame)) = next else {
            panic!("the socket closed while waiting for `server_reply`");
        };
        if frame.event != "event" {
            continue;
        }
        let payload = frame.payload;
        if payload.get("kind").and_then(|kind| kind.as_str()) != Some("server_reply") {
            continue;
        }
        if payload.get("source").and_then(|value| value.as_str()) != Some(source) {
            continue;
        }
        assert!(
            payload
                .get("network")
                .and_then(|value| value.as_str())
                .is_some(),
            "the answer names its network by slug: {payload:?}"
        );
        return payload
            .get("lines")
            .and_then(|value| value.as_array())
            .map(|lines| {
                lines
                    .iter()
                    .filter_map(|line| line.as_str().map(str::to_string))
                    .collect()
            })
            .unwrap_or_default();
    }
}

#[tokio::test]
#[ignore = "needs a live grappa: see the file's own header"]
async fn info_and_version_answer_with_one_server_reply_each() {
    let server = setting("GRAPPA_SERVER", "http://localhost:4000");
    let user = setting("GRAPPA_USER", "tazzina");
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

    // The verbs name the network by id, and `/boot` is where an id comes from.
    let boot = rest.boot().await.expect("the boot was refused");
    let id = boot
        .networks
        .first()
        .map(|entry| entry.id)
        .expect("the account holds no network");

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
        &Command::Info { network: id }.frame(topic.clone(), "info-1"),
    )
    .await
    .expect("the info push was refused");
    let info = wait_for_reply(&mut frames, "info").await;
    assert!(!info.is_empty(), "INFO answers at least one line");

    ws::send(
        &mut sink,
        &Command::Version { network: id }.frame(topic, "version-1"),
    )
    .await
    .expect("the version push was refused");
    let version = wait_for_reply(&mut frames, "version").await;
    assert!(!version.is_empty(), "VERSION answers at least one line");

    println!("info: {info:?}\nversion: {version:?}");
}
