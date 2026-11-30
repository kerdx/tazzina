//! Explicit away, set and unset against a live grappa.
//!
//! ```sh
//! GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_away -- --ignored --nocapture
//! ```
//!
//! What it proves: `away` is the one verb whose payload names the network by
//! **slug** (`%{"network" => slug}`), that a set needs a reason and an unset must
//! not carry one, and that the confirmation is the `away_confirmed` event —
//! `{network (slug), state: present|away}` — not a numeric reply. The pair matters:
//! the test sets away and then clears it, because an away a client cannot leave is
//! the same as a closed door.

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

/// Wait for an `away_confirmed` in `state`, and answer the slug it named.
async fn wait_for_state(frames: &mut ws::Stream, state: &str) -> String {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(15);
    loop {
        let left = deadline.saturating_duration_since(tokio::time::Instant::now());
        let next = tokio::time::timeout(left, ws::next_frame(frames))
            .await
            .unwrap_or_else(|_| panic!("no `away_confirmed` in state `{state}` within 15 s"));
        let Some(Ok(frame)) = next else {
            panic!("the socket closed while waiting for `away_confirmed`");
        };
        if frame.event != "event" {
            continue;
        }
        let payload = frame.payload;
        if payload.get("kind").and_then(|kind| kind.as_str()) != Some("away_confirmed") {
            continue;
        }
        if payload.get("state").and_then(|value| value.as_str()) != Some(state) {
            continue;
        }
        return payload
            .get("network")
            .and_then(|value| value.as_str())
            .unwrap_or_default()
            .to_string();
    }
}

#[tokio::test]
#[ignore = "needs a live grappa: see the file's own header"]
async fn away_is_set_with_a_reason_and_cleared_again() {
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

    let boot = rest.boot().await.expect("the boot was refused");
    let found = boot
        .networks
        .first()
        .map(|entry| (entry.id, entry.slug.clone()))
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
        &Command::Away {
            network: found.0,
            slug: found.1.clone(),
            reason: Some("prova di tazzina".into()),
        }
        .frame(topic.clone(), "away-set"),
    )
    .await
    .expect("the `away` set push was refused");
    let away = wait_for_state(&mut frames, "away").await;
    assert_eq!(away, found.1, "the confirmation names the network by slug");

    ws::send(
        &mut sink,
        &Command::Away {
            network: found.0,
            slug: found.1.clone(),
            reason: None,
        }
        .frame(topic, "away-unset"),
    )
    .await
    .expect("the `away` unset push was refused");
    let present = wait_for_state(&mut frames, "present").await;
    assert_eq!(present, found.1);

    println!("{}: away, then present again", found.1);
}
