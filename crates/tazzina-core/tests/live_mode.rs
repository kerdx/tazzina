//! A channel mode, set and cleared through the `mode` verb, against a live
//! grappa.
//!
//! ```sh
//! GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_mode -- --ignored --nocapture
//! ```
//!
//! What it proves, and why it is the pair and not one order: `+m` is accepted and
//! the channel's authoritative snapshot comes back with `m` in it, `-m` takes it
//! out again. The second half is the point — a mode the client sets and cannot
//! clear is not a mode dialog, it is a trap — and the test therefore restores what
//! it changed.
//!
//! The snapshot is `channel_modes_changed` on the **channel** topic, which is the
//! same event the 324 after a JOIN arrives as: one shape for «what the channel is»
//! and for «what it became».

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

/// Wait for a `channel_modes_changed` about `channel` where `letter` is (or is
/// not) set, and answer the whole letter list.
async fn wait_for_mode(
    frames: &mut ws::Stream,
    channel: &str,
    letter: &str,
    present: bool,
) -> Vec<String> {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(15);
    loop {
        let left = deadline.saturating_duration_since(tokio::time::Instant::now());
        let next = tokio::time::timeout(left, ws::next_frame(frames))
            .await
            .unwrap_or_else(|_| panic!("no `channel_modes_changed` naming `{letter}` in 15 s"));
        let Some(Ok(frame)) = next else {
            panic!("the socket closed while waiting for `channel_modes_changed`");
        };
        if frame.event != "event" {
            continue;
        }
        let payload = frame.payload;
        if payload.get("kind").and_then(|kind| kind.as_str()) != Some("channel_modes_changed") {
            continue;
        }
        if payload.get("channel").and_then(|value| value.as_str()) != Some(channel) {
            continue;
        }
        let modes = payload
            .get("modes")
            .and_then(|value| value.get("modes"))
            .and_then(|value| value.as_array())
            .map(|letters| {
                letters
                    .iter()
                    .filter_map(|one| one.as_str().map(str::to_string))
                    .collect::<Vec<String>>()
            })
            .unwrap_or_default();
        if modes.iter().any(|one| one == letter) == present {
            return modes;
        }
    }
}

#[tokio::test]
#[ignore = "needs a live grappa: see the file's own header"]
async fn a_channel_mode_can_be_set_and_cleared() {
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

    let user_topic = event::user_topic(&user);
    ws::send(
        &mut sink,
        &Frame::join(user_topic.clone(), json!({})).with_ref("join-user"),
    )
    .await
    .expect("the user-topic join was refused");

    // The snapshot rides the channel topic; the verb rides the user one.
    let channel_topic = event::channel_topic(&user, &network, &channel);
    ws::send(
        &mut sink,
        &Frame::join(channel_topic, json!({})).with_ref("join-channel"),
    )
    .await
    .expect("the channel-topic join was refused");

    // `m` is moderated conversation: visible, reversible, and needs no argument.
    ws::send(
        &mut sink,
        &Command::Mode {
            network: id,
            target: channel.clone(),
            modes: "+m".into(),
            params: Vec::new(),
        }
        .frame(user_topic.clone(), "mode-on"),
    )
    .await
    .expect("the `+m` push was refused");
    let set = wait_for_mode(&mut frames, &channel, "m", true).await;

    ws::send(
        &mut sink,
        &Command::Mode {
            network: id,
            target: channel.clone(),
            modes: "-m".into(),
            params: Vec::new(),
        }
        .frame(user_topic, "mode-off"),
    )
    .await
    .expect("the `-m` push was refused");
    let cleared = wait_for_mode(&mut frames, &channel, "m", false).await;

    assert!(set.iter().any(|one| one == "m"), "`+m` set it: {set:?}");
    assert!(
        !cleared.iter().any(|one| one == "m"),
        "`-m` took it off again: {cleared:?}"
    );

    println!("{channel}: set {set:?}, cleared {cleared:?}");
}
