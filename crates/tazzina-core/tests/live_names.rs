//! The `names` verb, round-tripped against a grappa you own.
//!
//! ```sh
//! GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_names -- --ignored --nocapture
//! ```
//!
//! What it proves: the verb is accepted on the **user** topic and answered with
//! one ephemeral `names_reply` — the frame `live.ts` folds back into the
//! window's roster. It names its network by **slug** (the verb's key is the id,
//! the answer's is not) and reuses `member/1`, so a row carries `nick`, `modes`
//! and `gender`, with `modes` as the **seals** the ircd put in front of the nick
//! (`@`, `+`, `%`) and never as MODE letters.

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

/// Wait for the `names_reply` about `channel`; the roster comes with it.
async fn wait_for_names(frames: &mut ws::Stream, channel: &str) -> serde_json::Value {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(20);
    loop {
        let left = deadline.saturating_duration_since(tokio::time::Instant::now());
        let next = tokio::time::timeout(left, ws::next_frame(frames))
            .await
            .unwrap_or_else(|_| panic!("no `names_reply` about `{channel}` within 20 s"));
        let Some(Ok(frame)) = next else {
            panic!("the socket closed while waiting for `names_reply`");
        };
        if frame.event != "event" {
            continue;
        }
        let payload = frame.payload;
        if payload.get("kind").and_then(|kind| kind.as_str()) != Some("names_reply") {
            continue;
        }
        if payload.get("channel").and_then(|value| value.as_str()) == Some(channel) {
            return payload;
        }
    }
}

#[tokio::test]
#[ignore = "needs a live grappa: see the file's own header"]
async fn the_names_verb_answers_with_the_channels_roster() {
    let server = setting("GRAPPA_SERVER", "http://localhost:4000");
    let user = setting("GRAPPA_USER", "tazzina");
    let network = setting("GRAPPA_NETWORK", "azzurra");
    let channel = setting("GRAPPA_CHANNEL", "#tazzina");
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

    // The verb rides the user topic: the modal it feeds is network-scoped, so
    // there is no `origin_window` to name and the ask is not a channel push.
    let topic = event::user_topic(&user);
    ws::send(
        &mut sink,
        &Frame::join(topic.clone(), json!({})).with_ref("join-1"),
    )
    .await
    .expect("the join was refused");

    ws::send(
        &mut sink,
        &Command::Names {
            network: id,
            channel: channel.clone(),
        }
        .frame(topic, "names-1"),
    )
    .await
    .expect("the names push was refused");

    let reply = wait_for_names(&mut frames, &channel).await;
    // The verb's key is the id; the answer's is the slug. A client that mixes
    // them finds no network to hang the roster on.
    assert_eq!(
        reply.get("network").and_then(|value| value.as_str()),
        Some(network.as_str()),
        "the reply names its network by slug: {reply}"
    );

    let members = reply
        .get("members")
        .and_then(|value| value.as_array())
        .unwrap_or_else(|| panic!("`members` is a list: {reply}"));
    for member in members {
        let nick = member.get("nick").and_then(|value| value.as_str());
        assert!(nick.is_some(), "every row names a nick: {member}");
        // The seals, not MODE letters: `@` and `+` are what a 353 carried.
        if let Some(modes) = member.get("modes") {
            for mode in modes.as_array().unwrap_or_else(|| {
                panic!("`modes` is a list of seals: {member}");
            }) {
                let mode = mode.as_str().unwrap_or_else(|| {
                    panic!("a seal is a string: {member}");
                });
                assert_eq!(mode.chars().count(), 1, "`{mode}` is one seal");
                assert!(
                    !mode.chars().next().unwrap().is_ascii_alphanumeric(),
                    "`{mode}` is a seal, not a MODE letter: {member}"
                );
            }
        }
        // `gender` is a field of `member/1`: present, and null is a real value
        // (the account has not set one).
        assert!(
            member.get("gender").is_some(),
            "every row carries `gender`, null included: {member}"
        );
    }

    let roster: Vec<&str> = members
        .iter()
        .filter_map(|member| member.get("nick").and_then(|value| value.as_str()))
        .collect();
    println!("{channel}: {} member(s) {roster:?}", roster.len());
    println!("first row: {:?}", members.first());
    // A channel the account is in answers with at least itself; an empty
    // roster would mean the ask never reached the ircd.
    assert!(
        !members.is_empty(),
        "`{channel}` answered with nobody — the NAMES never left: {reply}"
    );
}
