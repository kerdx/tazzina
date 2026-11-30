//! The two verbs about the socket itself: `visibility` and `client_closing`.
//!
//! ```sh
//! GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_presence -- --ignored --nocapture
//! ```
//!
//! What it proves. `visibility {visible: bool}` rides the **user** topic, names no
//! network, and answers `{:ok, %{}}`; a non-boolean is refused with
//! `invalid_payload`, which is the server being strict rather than lenient — the
//! test sends one on purpose to hear the refusal. `client_closing` answers
//! **nothing** (`{:noreply, socket}`), and the socket stays usable afterwards,
//! which is the half worth measuring: a hint that killed the connection would be
//! worse than the 30 s debounce it replaces.
//!
//! Nothing is left behind: both are per-transport state the socket takes with it.

use std::time::Duration;

use serde_json::json;
use tazzina_core::command::Command;
use tazzina_core::event;
use tazzina_core::phoenix::{Frame, Reply};
use tazzina_core::rest::{LoginStep, Rest};
use tazzina_core::ws;
use url::Url;

fn setting(name: &str, fallback: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| fallback.to_string())
}

/// The reply to `reference`, or a panic that says what came instead.
async fn reply_to(frames: &mut ws::Stream, reference: &str) -> Reply {
    loop {
        let next = tokio::time::timeout(Duration::from_secs(15), ws::next_frame(frames))
            .await
            .unwrap_or_else(|_| panic!("no frame with ref `{reference}` within 15 s"));
        let Some(Ok(frame)) = next else {
            panic!("the socket closed while waiting for `{reference}`");
        };
        if frame.reference.as_deref() == Some(reference) {
            return frame.reply().unwrap_or_else(|| {
                panic!("`{reference}` came back as a non-reply: {frame:?}")
            });
        }
    }
}

#[tokio::test]
#[ignore = "needs a live grappa: see the file's own header"]
async fn a_page_says_whether_it_is_in_front_and_when_it_leaves() {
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
    let topic = event::user_topic(&user);
    ws::send(&mut sink, &Frame::join(topic.clone(), json!({})).with_ref("join-1"))
        .await
        .expect("the join was refused");

    // Both states, on a verb that names no network at all: the two are the only
    // ones whose frame the client can build before `/boot` says anything.
    for (reference, visible) in [("vis-1", false), ("vis-2", true)] {
        ws::send(
            &mut sink,
            &Command::Visibility { visible }.frame(topic.clone(), reference),
        )
        .await
        .expect("the visibility line was refused");
        match reply_to(&mut frames, reference).await {
            Reply::Ok(response) => {
                println!("{reference} -> ok {response}");
                assert_eq!(
                    response,
                    json!({}),
                    "visibility answers the empty object, not a state"
                );
            }
            Reply::Error(payload) => panic!("`{reference}` was refused: {payload}"),
        }
    }

    // A non-boolean is a client bug and the server says so by name.
    let bad = Frame::new(
        topic.clone(),
        "visibility",
        json!({"visible": "yes"}),
    )
    .with_ref("vis-bad");
    ws::send(&mut sink, &bad).await.expect("the line was refused");
    match reply_to(&mut frames, "vis-bad").await {
        Reply::Error(payload) => {
            println!("vis-bad -> {payload}");
            assert_eq!(
                payload.get("error").and_then(|value| value.as_str()),
                Some("invalid_payload"),
                "a word where a boolean belongs is refused by name: {payload}"
            );
        }
        Reply::Ok(response) => panic!("a string `visible` was accepted: {response}"),
    }

    // `client_closing`: no reply at all, and the socket survives it.
    ws::send(
        &mut sink,
        &Command::ClientClosing.frame(topic.clone(), "close-1"),
    )
    .await
    .expect("the closing hint was refused");
    // A verb right after it, which *does* answer: the absence of a reply to
    // `close-1` is not a dead socket.
    ws::send(
        &mut sink,
        &Command::Visibility { visible: true }.frame(topic, "vis-3"),
    )
    .await
    .expect("the socket died on the closing hint");
    match reply_to(&mut frames, "vis-3").await {
        Reply::Ok(_) => {}
        Reply::Error(payload) => panic!("the socket survived but refused: {payload}"),
    }
    println!("client_closing: no reply, socket alive");
}
