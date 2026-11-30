//! The `lusers` verb, round-tripped against a grappa you own.
//!
//! ```sh
//! GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_lusers -- --ignored --nocapture
//! ```
//!
//! What it proves: the verb is accepted on the user topic and answered with one
//! `lusers_bundle` whose counts are numbers — the snapshot `live.ts` folds into
//! three rows. The bundle also arrives unsolicited at connect, so the wait
//! accepts the first one that carries a `total_users`: both are the same frame,
//! and the point of the test is the shape, not who asked.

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

/// The twelve integers `lusers_bundle_payload/0` declares, minus the optional
/// 253 one: a server that never sends it leaves the field out or nil.
const COUNTS: &[&str] = &[
    "total_users",
    "invisible",
    "servers",
    "operators",
    "channels_formed",
    "local_clients",
    "local_servers",
    "current_local",
    "max_local",
    "current_global",
    "max_global",
];

/// Wait for a `lusers_bundle` that carries a total.
async fn wait_for_lusers(frames: &mut ws::Stream) -> serde_json::Value {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(15);
    loop {
        let left = deadline.saturating_duration_since(tokio::time::Instant::now());
        let next = tokio::time::timeout(left, ws::next_frame(frames))
            .await
            .unwrap_or_else(|_| panic!("no `lusers_bundle` within 15 s"));
        let Some(Ok(frame)) = next else {
            panic!("the socket closed while waiting for `lusers_bundle`");
        };
        if frame.event != "event" {
            continue;
        }
        let payload = frame.payload;
        if payload.get("kind").and_then(|kind| kind.as_str()) != Some("lusers_bundle") {
            continue;
        }
        if payload
            .get("total_users")
            .and_then(|value| value.as_i64())
            .is_some()
        {
            return payload;
        }
    }
}

#[tokio::test]
#[ignore = "needs a live grappa: see the file's own header"]
async fn the_lusers_verb_answers_with_the_networks_tally() {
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
        &Command::Lusers {
            network: id,
            mask: None,
            server: None,
        }
        .frame(topic, "lusers-1"),
    )
    .await
    .expect("the lusers push was refused");

    let bundle = wait_for_lusers(&mut frames).await;
    // The network is the slug, not the id: the verb's key is the id, the
    // answer's is the slug, and a client that mixes them finds no network.
    assert_eq!(
        bundle.get("network").and_then(|value| value.as_str()),
        Some(network.as_str())
    );
    for field in COUNTS {
        match bundle.get(*field) {
            Some(serde_json::Value::Null) | None => {}
            Some(value) => assert!(
                value.is_i64() || value.is_u64(),
                "`{field}` is a count, not a string: {value}"
            ),
        }
    }
    // At least one real number: a bundle of nothing but nils would pass the
    // loop above and still be useless.
    let numbers = COUNTS
        .iter()
        .filter(|field| {
            bundle
                .get(**field)
                .map(|value| value.is_i64() || value.is_u64())
                .unwrap_or(false)
        })
        .count();
    assert!(numbers > 0, "the tally carries numbers: {bundle}");
}
