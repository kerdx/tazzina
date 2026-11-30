//! Renaming the live session, round-tripped against a grappa you own.
//!
//! ```sh
//! GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_nick -- --ignored --nocapture
//! ```
//!
//! What it proves: `POST /networks/:slug/nick` takes `{"nick": "…"}` and answers
//! `202 {"ok": true}`, and that ack is only a promise — the ircd decides, and the
//! rename is visible in the next `GET /networks`, whose `nick` column is the
//! **live** one while a session is up. The push that confirms it is printed
//! rather than asserted by name: it is not this door's body, it is the session's
//! news.
//!
//! The account is left as it was found: the nick it starts from is read off the
//! rows and the last step renames back to it, which the closing read confirms.

use std::time::Duration;

use tazzina_core::phoenix::Frame;
use tazzina_core::rest::{LoginStep, Rest};
use tazzina_core::{event, ws};
use url::Url;

fn setting(name: &str, fallback: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| fallback.to_string())
}

#[tokio::test]
#[ignore = "needs a live grappa: see the file's own header"]
async fn a_rename_is_an_ack_and_the_live_row_is_what_says_it_happened() {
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

    let rows = rest.networks().await.expect("the GET was refused");
    let row = rows
        .iter()
        .find(|row| row.connection_state.as_deref() == Some("connected"))
        .expect("a connected network: park one first if this session has none");
    let slug = row.slug.clone();
    let stored = row
        .nick
        .clone()
        .expect("the row carries a nick while a session is up");
    let target = format!("{stored}_rn");

    // The socket first, so the confirmation cannot be missed between the write
    // and the join.
    let (mut sink, mut frames) = ws::connect(&ws::Connect {
        base: &base,
        token: &login.token,
        client_proto: None,
    })
    .await
    .expect("the socket upgrade was refused");
    ws::send(
        &mut sink,
        &Frame::join(event::user_topic(&user), serde_json::json!({})).with_ref("join-1"),
    )
    .await
    .expect("the join was refused");

    let ack = rest
        .nick_set(&slug, &target)
        .await
        .expect("POST …/nick was refused");
    assert_eq!(ack, serde_json::json!({ "ok": true }), "202 {{ok: true}}");

    // The confirmation: `own_nick_changed {network_id, nick}` on the user topic —
    // measured, and the event the settings pane's rename waits for.
    let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    loop {
        let left = deadline.saturating_duration_since(tokio::time::Instant::now());
        let next = tokio::time::timeout(left, ws::next_frame(&mut frames))
            .await
            .expect("no `own_nick_changed` arrived within 10 s");
        let Some(Ok(frame)) = next else {
            panic!("the socket closed while waiting for the rename");
        };
        if frame.event != "event" {
            continue;
        }
        let payload = frame.payload;
        if payload.get("kind").and_then(|kind| kind.as_str()) != Some("own_nick_changed") {
            continue;
        }
        assert_eq!(
            payload.get("nick").and_then(|nick| nick.as_str()),
            Some(target.as_str()),
            "the event names the nick we now are"
        );
        // By id, not by slug: the push carries what the session knows.
        assert!(
            payload
                .get("network_id")
                .and_then(|id| id.as_u64())
                .is_some(),
            "the event names the network by id"
        );
        println!("own_nick_changed: {payload}");
        break;
    }

    // And the read agrees: `GET /networks` carries the nick in use, not the one
    // the credential stores, which is why a rename stores nothing.
    let renamed = rest.networks().await.expect("the second GET was refused");
    let live = renamed
        .iter()
        .find(|entry| entry.slug == slug)
        .expect("the network is still there")
        .nick
        .clone();
    assert_eq!(
        live.as_deref(),
        Some(target.as_str()),
        "the row names the nick in use after the rename"
    );

    rest.nick_set(&slug, &stored)
        .await
        .expect("the rename back was refused");
    let back = rest.networks().await.expect("the third GET was refused");
    let restored = back
        .iter()
        .find(|entry| entry.slug == slug)
        .and_then(|entry| entry.nick.clone());
    assert_eq!(
        restored.as_deref(),
        Some(stored.as_str()),
        "the rename back is what leaves the account as it was found"
    );
    println!("{slug}: renamed to {target} and back to {stored}");
}
