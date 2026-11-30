//! The `umode` verb, round-tripped against a grappa you own.
//!
//! ```sh
//! GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_umode -- --ignored --nocapture
//! ```
//!
//! What it proves: the verb is accepted on the user topic at all, the server
//! turns it into `MODE own_nick …`, and the answer comes back as
//! `umode_changed` — the event `live.ts` draws. It sets `+i` and then takes it
//! off again, so a failed run leaves the account as it found it when it can.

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

/// Wait for an `umode_changed` whose set does (or does not) carry `letter`.
async fn wait_for_mode(frames: &mut ws::Stream, letter: &str, present: bool) -> Vec<String> {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    loop {
        let left = deadline.saturating_duration_since(tokio::time::Instant::now());
        let next = tokio::time::timeout(left, ws::next_frame(frames))
            .await
            .unwrap_or_else(|_| panic!("no `umode_changed` naming `{letter}` within 10 s"));
        let Some(Ok(frame)) = next else {
            panic!("the socket closed while waiting for `umode_changed`");
        };
        if frame.event != "event" {
            continue;
        }
        let payload = frame.payload;
        if payload.get("kind").and_then(|kind| kind.as_str()) != Some("umode_changed") {
            continue;
        }
        let modes: Vec<String> = payload
            .get("modes")
            .and_then(|modes| modes.as_array())
            .map(|modes| {
                modes
                    .iter()
                    .filter_map(|mode| mode.as_str().map(str::to_string))
                    .collect()
            })
            .unwrap_or_default();
        if modes.iter().any(|mode| mode == letter) == present {
            return modes;
        }
    }
}

#[tokio::test]
#[ignore = "needs a live grappa: see the file's own header"]
async fn the_umode_verb_sets_and_clears_a_mode() {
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

    // The verb names the network by **id**, and `/boot` is where an id comes from.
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
    ws::send(&mut sink, &Frame::join(topic.clone(), json!({})).with_ref("join-1"))
        .await
        .expect("the join was refused");

    ws::send(
        &mut sink,
        &Command::Umode {
            network: id,
            modes: "+i".into(),
        }
        .frame(topic.clone(), "umode-1"),
    )
    .await
    .expect("the umode push was refused");
    let set = wait_for_mode(&mut frames, "i", true).await;
    assert!(set.contains(&"i".to_string()), "`+i` is set: {set:?}");

    ws::send(
        &mut sink,
        &Command::Umode {
            network: id,
            modes: "-i".into(),
        }
        .frame(topic, "umode-2"),
    )
    .await
    .expect("the second umode push was refused");
    let cleared = wait_for_mode(&mut frames, "i", false).await;
    assert!(
        !cleared.contains(&"i".to_string()),
        "`-i` takes it off again: {cleared:?}"
    );
}

/// The other input the umode dialog reads: which letters this ircd accepts.
///
/// `supported_umodes_changed` is a **snapshot**, so it arrives on the subscribe
/// that opens the user topic — a window drawn after the socket opened still has
/// its switches. The test joins and waits for it without asking anything, which is
/// the fact the dialog depends on.
#[tokio::test]
#[ignore = "needs a live grappa: see the file's own header"]
async fn the_supported_letters_arrive_on_the_snapshot() {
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

    let (mut sink, mut frames) = ws::connect(&ws::Connect {
        base: &base,
        token: &login.token,
        client_proto: None,
    })
    .await
    .expect("the socket upgrade was refused");

    ws::send(
        &mut sink,
        &Frame::join(event::user_topic(&user), json!({})).with_ref("join-1"),
    )
    .await
    .expect("the join was refused");

    let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    let letters: Vec<String> = loop {
        let left = deadline.saturating_duration_since(tokio::time::Instant::now());
        let next = tokio::time::timeout(left, ws::next_frame(&mut frames))
            .await
            .expect("no `supported_umodes_changed` within 10 s");
        let Some(Ok(frame)) = next else {
            panic!("the socket closed while waiting for the supported letters");
        };
        if frame.event != "event" {
            continue;
        }
        let payload = frame.payload;
        if payload.get("kind").and_then(|kind| kind.as_str())
            != Some("supported_umodes_changed")
        {
            continue;
        }
        break payload
            .get("modes")
            .and_then(|modes| modes.as_array())
            .map(|modes| {
                modes
                    .iter()
                    .filter_map(|mode| mode.as_str().map(str::to_string))
                    .collect()
            })
            .unwrap_or_default();
    };

    println!("supported user modes: +{}", letters.join(""));
    assert!(
        !letters.is_empty(),
        "a network with no user modes offers no switches, which is not what a real ircd says"
    );
    assert!(
        letters.iter().all(|letter| letter.len() == 1),
        "the list is one letter per entry: {letters:?}"
    );
}
