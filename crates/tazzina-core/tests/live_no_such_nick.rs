//! `no_such_nick`: the 401 the ircd gives a nick nobody holds, pushed on the
//! user topic (`CLIENT_PROTOCOL.md` §4j, v54).
//!
//! ```sh
//! GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_no_such_nick -- --ignored --nocapture
//! ```
//!
//! What it proves: a message to a nick that is not there is accepted by the REST
//! door (`201`, the row is stored) and the ircd's 401 comes back as a frame —
//! `{kind: "no_such_nick", network: <slug>, nick}` — on the **user** topic. The
//! nick is the spelling the 401 carries, which is the one that was written.
//!
//! Nothing to clean up: the row is stored in the sender's own scrollback, as any
//! message is, and the nick does not exist to be disturbed.

use std::time::Duration;

use tazzina_core::event;
use tazzina_core::phoenix::Frame;
use tazzina_core::rest::{LoginStep, Rest};
use tazzina_core::ws;
use url::Url;

fn setting(name: &str, fallback: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| fallback.to_string())
}

#[tokio::test]
#[ignore = "needs a live grappa: see the file's own header"]
async fn a_nick_nobody_holds_comes_back_as_a_push() {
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

    let (mut sink, mut frames) = ws::connect(&ws::Connect {
        base: &base,
        token: &login.token,
        client_proto: None,
    })
    .await
    .expect("the socket upgrade was refused");

    let topic = event::user_topic(&user);
    ws::send(&mut sink, &Frame::join(topic, serde_json::json!({})).with_ref("join-1"))
        .await
        .expect("the join was refused");
    // The join's own reply is the first moment the topic is really joined, so it
    // is the moment a push about this account can be heard.
    loop {
        let next = tokio::time::timeout(Duration::from_secs(15), ws::next_frame(&mut frames))
            .await
            .expect("no join reply within 15 s");
        let Some(Ok(frame)) = next else {
            panic!("the socket closed while the user topic was joining");
        };
        if frame.reference.as_deref() == Some("join-1") && frame.event == "phx_reply" {
            break;
        }
    }

    // A nick no account and no client holds, short enough for the 32 the 005
    // advertises.
    let ghost = "nessuno-cosi";
    rest.send_message(&network, ghost, "ci sei?")
        .await
        .expect("the message was refused up front");

    let deadline = tokio::time::Instant::now() + Duration::from_secs(20);
    loop {
        let left = deadline.saturating_duration_since(tokio::time::Instant::now());
        let next = tokio::time::timeout(left, ws::next_frame(&mut frames)).await;
        let Ok(Some(Ok(frame))) = next else {
            panic!("no `no_such_nick` within 20 s");
        };
        let kind = frame
            .payload
            .get("kind")
            .and_then(|value| value.as_str())
            .unwrap_or("");
        if kind != "no_such_nick" {
            continue;
        }
        println!("{} {}", frame.topic, frame.payload);
        assert_eq!(
            frame.payload.get("network").and_then(|value| value.as_str()),
            Some(network.as_str()),
            "the push names the network by slug: {}",
            frame.payload
        );
        assert_eq!(
            frame.payload.get("nick").and_then(|value| value.as_str()),
            Some(ghost),
            "the push names the nick as the 401 spelled it: {}",
            frame.payload
        );
        return;
    }
}
