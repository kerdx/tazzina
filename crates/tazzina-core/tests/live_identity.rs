//! `session_identity_changed`: the NickServ verdict for this account on one
//! network (`CLIENT_PROTOCOL.md` §4).
//!
//! ```sh
//! GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_identity -- --ignored --nocapture
//! ```
//!
//! What it proves: joining the user topic replays the verdict as
//! `{kind: "session_identity_changed", network_id, account, identified}` — the
//! three fields a header needs, and the boolean the **server** reads as its gate.
//! `account` is `null` when the nick carries no Services account, which is a
//! different fact from `identified: false` and is only readable because the field
//! is present and null rather than absent.
//!
//! Read-only: nothing is written, the verdict is the harness account's own.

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
async fn the_nickserv_verdict_rides_the_user_topic() {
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
    ws::send(&mut sink, &Frame::join(topic, serde_json::json!({})).with_ref("join-1"))
        .await
        .expect("the join was refused");

    let deadline = tokio::time::Instant::now() + Duration::from_secs(15);
    loop {
        let left = deadline.saturating_duration_since(tokio::time::Instant::now());
        let next = tokio::time::timeout(left, ws::next_frame(&mut frames)).await;
        let Ok(Some(Ok(frame))) = next else {
            panic!("no `session_identity_changed` within 15 s");
        };
        let kind = frame
            .payload
            .get("kind")
            .and_then(|value| value.as_str())
            .unwrap_or("");
        if kind != "session_identity_changed" {
            continue;
        }
        println!("{} {}", frame.topic, frame.payload);
        assert!(
            frame.payload.get("network_id").is_some_and(|id| id.is_i64()),
            "the verdict names the network by id: {}",
            frame.payload
        );
        // The key is present and may be null: `null` is «no account on this
        // nick», which is not the same as «not identified», and it is only
        // readable because the field is there and empty rather than missing.
        let account = frame
            .payload
            .get("account")
            .unwrap_or_else(|| panic!("`account` is present even when null: {}", frame.payload));
        assert!(
            account.is_null() || account.is_string(),
            "`account` is a name or null: {account}"
        );
        assert_eq!(
            frame.payload.get("identified").and_then(|value| value.as_bool()),
            Some(false),
            "the harness account logs into the ircd with no Services account, so the \
             verdict is the negative one: {}",
            frame.payload
        );
        return;
    }
}
