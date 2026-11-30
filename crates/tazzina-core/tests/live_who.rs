//! The `who` verb, round-tripped against a grappa you own.
//!
//! ```sh
//! GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_who -- --ignored --nocapture
//! ```
//!
//! What it proves: the verb is accepted on the user topic and answered with one
//! `who_reply` — the frame `live.ts` draws — carrying `target` and a roster of
//! objects with the eight fields `wire.ex` projects. The target is the account's
//! own nick, which every ircd can answer for (a channel would need a join, and a
//! network with no channel in common answers with nobody).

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

/// Wait for the `who_reply` about `target`, and hand back its roster.
async fn wait_for_who(frames: &mut ws::Stream, target: &str) -> Vec<serde_json::Value> {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(15);
    loop {
        let left = deadline.saturating_duration_since(tokio::time::Instant::now());
        let next = tokio::time::timeout(left, ws::next_frame(frames))
            .await
            .unwrap_or_else(|_| panic!("no `who_reply` about `{target}` within 15 s"));
        let Some(Ok(frame)) = next else {
            panic!("the socket closed while waiting for `who_reply`");
        };
        if frame.event != "event" {
            continue;
        }
        let payload = frame.payload;
        if payload.get("kind").and_then(|kind| kind.as_str()) != Some("who_reply") {
            continue;
        }
        if payload.get("target").and_then(|value| value.as_str()) != Some(target) {
            continue;
        }
        return payload
            .get("users")
            .and_then(|users| users.as_array())
            .cloned()
            .unwrap_or_default();
    }
}

#[tokio::test]
#[ignore = "needs a live grappa: see the file's own header"]
async fn the_who_verb_answers_with_a_roster_of_objects() {
    let server = setting("GRAPPA_SERVER", "http://localhost:4000");
    let user = setting("GRAPPA_USER", "tazzina");
    let network = setting("GRAPPA_NETWORK", "azzurra");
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
        &Command::Who {
            network: id,
            target: user.clone(),
        }
        .frame(topic, "who-1"),
    )
    .await
    .expect("the who push was refused");

    let users = wait_for_who(&mut frames, &user).await;
    assert!(
        !users.is_empty(),
        "a who about a nick that is here names at least that nick"
    );
    let first = &users[0];
    // The eight fields `who_user/1` projects: the roster is data, not a sentence.
    for field in ["nick", "user", "host", "server", "modes", "channel"] {
        assert!(
            first.get(field).and_then(|value| value.as_str()).is_some(),
            "`{field}` is a string in every roster row: {first}"
        );
    }
    assert!(
        first
            .get("hops")
            .map(|hops| hops.is_u64() || hops.is_null())
            .unwrap_or(false),
        "`hops` is a number (or null): {first}"
    );
}
