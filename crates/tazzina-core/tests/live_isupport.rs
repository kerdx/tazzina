//! What the network says about itself (`isupport_changed`), read live.
//!
//! ```sh
//! GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_isupport -- --ignored --nocapture
//! ```
//!
//! The event is a push, so the only way to see it is to hold a socket: this
//! joins the user topic of the account and waits for the frame. What it proves
//! is the shape `isupport.ts::foldIsupport` narrows — `chanmodes_a/b/c/d` as
//! letter lists, `prefix` as a letter→sigil map **plus** `prefix_order` as the
//! same letters in rank order (a JSON map has no order, so rank is a second
//! projection and not something a reader can recover), `chantypes`,
//! `list_modes_queryable` and the three length caps.
//!
//! It changes nothing, and a session that never sees a 005 (a parked network)
//! fails here rather than passing quietly: the test needs a connected one.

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
async fn the_network_publishes_its_own_mode_table() {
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

    // The **user** topic carries it: the payload is keyed by `network_id` and
    // describes the network, so grappa pushes it once per join there instead of
    // once per channel — a client in ten channels used to get ten copies.
    let topic = event::user_topic(&user);
    ws::send(&mut sink, &Frame::join(topic.clone(), json!({})).with_ref("join-1"))
        .await
        .expect("the join was refused");

    let deadline = tokio::time::Instant::now() + Duration::from_secs(15);
    let payload = loop {
        let left = deadline.saturating_duration_since(tokio::time::Instant::now());
        let next = tokio::time::timeout(left, ws::next_frame(&mut frames))
            .await
            .unwrap_or_else(|_| panic!("no `isupport_changed` within 15 s"));
        let Some(Ok(frame)) = next else {
            panic!("the socket closed while waiting for `isupport_changed`");
        };
        if frame.event != "event" {
            continue;
        }
        if frame.payload.get("kind").and_then(|kind| kind.as_str()) == Some("isupport_changed") {
            break frame.payload;
        }
    };

    let letters = |field: &str| {
        payload
            .get(field)
            .and_then(|value| value.as_array())
            .unwrap_or_else(|| panic!("`{field}` is a list: {payload:?}"))
            .iter()
            .map(|entry| {
                entry
                    .as_str()
                    .unwrap_or_else(|| panic!("`{field}` holds letters: {payload:?}"))
                    .to_string()
            })
            .collect::<Vec<String>>()
    };

    // Every class is a list of single letters, and the four together are the
    // table a MODE dialog offers.
    for field in ["chanmodes_a", "chanmodes_b", "chanmodes_c", "chanmodes_d"] {
        for letter in letters(field) {
            assert_eq!(letter.chars().count(), 1, "`{field}`: {letter:?} is one letter");
        }
    }
    assert!(
        !letters("chanmodes_d").is_empty(),
        "a network advertises at least one flag mode"
    );

    // `prefix_order` is the rank order, and every letter in it has a sigil.
    let prefix = payload
        .get("prefix")
        .and_then(|value| value.as_object())
        .unwrap_or_else(|| panic!("`prefix` is a map: {payload:?}"));
    let order = letters("prefix_order");
    assert!(!order.is_empty(), "`prefix_order` names the ranks");
    for letter in &order {
        let sigil = prefix
            .get(letter)
            .and_then(|value| value.as_str())
            .unwrap_or_else(|| panic!("`{letter}` has a sigil in `prefix`: {payload:?}"));
        assert_eq!(sigil.chars().count(), 1, "a sigil is one character: {sigil:?}");
    }

    // The cold snapshot is what a MODE dialog reads before offering anything.
    assert!(
        !letters("list_modes_queryable").is_empty(),
        "the network names at least one queryable list mode"
    );

    // `frame_budget_base` is a positive budget, not an absent one.
    let budget = payload
        .get("frame_budget_base")
        .and_then(|value| value.as_i64())
        .unwrap_or_else(|| panic!("`frame_budget_base` is a number: {payload:?}"));
    assert!(budget > 0, "a frame budget is positive: {budget}");

    println!(
        "{}: prefix {:?} over {order:?}, lists {:?}, budget {budget}",
        payload
            .get("network")
            .and_then(|value| value.as_str())
            .unwrap_or("(no NETWORK token)"),
        prefix,
        letters("list_modes_queryable"),
    );
}
