//! A channel's own mode set (`channel_modes_changed`), read off a live grappa.
//!
//! ```sh
//! GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_channel_modes -- --ignored --nocapture
//! ```
//!
//! What it proves: joining a **channel** topic replays the channel's mode
//! snapshot — `{network (slug), channel, modes: {modes: [letters], params: {letter:
//! value|null}}}` — which is the `324` after a JOIN and every later change. It is
//! the one event on the channel topic that names its network by **slug**, and an
//! empty letter list is a real answer (a modeless channel), not a missing one.
//!
//! Changes nothing: the test reads the snapshot and asserts its shape.

use std::time::Duration;

use serde_json::json;
use tazzina_core::phoenix::Frame;
use tazzina_core::rest::{LoginStep, Rest};
use tazzina_core::{event, ws};
use url::Url;

fn setting(name: &str, fallback: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| fallback.to_string())
}

#[tokio::test]
#[ignore = "needs a live grappa: see the file's own header"]
async fn joining_a_channel_topic_replays_its_mode_set() {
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

    let (mut sink, mut frames) = ws::connect(&ws::Connect {
        base: &base,
        token: &login.token,
        client_proto: None,
    })
    .await
    .expect("the socket upgrade was refused");

    let topic = event::channel_topic(&user, &network, &channel);
    ws::send(&mut sink, &Frame::join(topic, json!({})).with_ref("join-1"))
        .await
        .expect("the join was refused");

    let deadline = tokio::time::Instant::now() + Duration::from_secs(15);
    let payload = loop {
        let left = deadline.saturating_duration_since(tokio::time::Instant::now());
        let next = tokio::time::timeout(left, ws::next_frame(&mut frames))
            .await
            .unwrap_or_else(|_| panic!("no `channel_modes_changed` within 15 s"));
        let Some(Ok(frame)) = next else {
            panic!("the socket closed while waiting for `channel_modes_changed`");
        };
        if frame.event != "event" {
            continue;
        }
        if frame.payload.get("kind").and_then(|kind| kind.as_str()) == Some("channel_modes_changed")
        {
            break frame.payload;
        }
    };

    assert_eq!(
        payload.get("network").and_then(|value| value.as_str()),
        Some(network.as_str()),
        "the channel event names its network by slug: {payload:?}"
    );
    assert_eq!(
        payload.get("channel").and_then(|value| value.as_str()),
        Some(channel.as_str())
    );

    let modes = payload
        .get("modes")
        .and_then(|value| value.as_object())
        .unwrap_or_else(|| panic!("`modes` is a map: {payload:?}"));
    let letters = modes
        .get("modes")
        .and_then(|value| value.as_array())
        .unwrap_or_else(|| panic!("`modes.modes` is a list: {payload:?}"));
    let params = modes
        .get("params")
        .and_then(|value| value.as_object())
        .unwrap_or_else(|| panic!("`modes.params` is a map: {payload:?}"));
    for letter in letters {
        let letter = letter
            .as_str()
            .unwrap_or_else(|| panic!("every mode is a letter: {payload:?}"));
        assert_eq!(letter.chars().count(), 1, "`{letter}` is one letter");
        // A mode with a value carries it in `params`; a flag mode need not appear
        // there at all, and `null` is the honest value for a 324 that had none.
        if let Some(value) = params.get(letter) {
            assert!(
                value.is_null() || value.is_string(),
                "`{letter}` carries a string or null: {value:?}"
            );
        }
    }

    println!("{channel}: {letters:?} with params {params:?}");
}
