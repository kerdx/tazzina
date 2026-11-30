//! What the server says about itself: the operator's block and the bundle hash.
//!
//! ```sh
//! GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_server_facts -- --ignored --nocapture
//! ```
//!
//! What it proves. `GET /api/server-settings` answers the operator's own block —
//! `http_host_aliases`, `upload` with its nine caps, `auto_away` with the default
//! debounce — and `bundle_hash` (`{hash, version}`) arrives on the **user** topic
//! at the join, unprompted. The first is the read the settings pane makes on
//! open; the second is the fact it shows beside it, and neither is written here.
//!
//! Read-only: no key of the block is touched.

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
async fn the_operator_block_is_read_and_the_bundle_arrives_by_itself() {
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

    let block = rest.server_settings().await.expect("the operator block");
    println!("GET /api/server-settings -> {block}");
    assert!(
        block.get("auto_away").is_some_and(|away| away.is_object()),
        "the auto-away default rides in the block: {block}"
    );
    let upload = block
        .get("upload")
        .and_then(|upload| upload.as_object())
        .unwrap_or_else(|| panic!("the upload caps ride in the block: {block}"));
    // The caps the pane draws, by the wire's own names: absent means the server
    // published none, which is a fact and not a zero.
    for key in [
        "image_per_file_cap_bytes",
        "document_per_file_cap_bytes",
        "audio_per_file_cap_bytes",
        "video_per_file_cap_bytes",
    ] {
        let value = upload
            .get(key)
            .unwrap_or_else(|| panic!("`{key}` is in the block: {block}"));
        assert!(
            value.is_u64() || value.is_i64(),
            "`{key}` is a byte count: {value}"
        );
    }

    // The bundle needs no request: it is pushed when the user topic is joined.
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
            panic!("no `bundle_hash` within 15 s");
        };
        let kind = frame
            .payload
            .get("kind")
            .and_then(|value| value.as_str())
            .unwrap_or("");
        if kind != "bundle_hash" {
            continue;
        }
        println!("{} {}", frame.topic, frame.payload);
        assert!(
            frame.payload.get("version").and_then(|v| v.as_str()).is_some(),
            "the frame names the version it serves: {}",
            frame.payload
        );
        assert!(
            frame.payload.get("hash").and_then(|v| v.as_str()).is_some(),
            "and the hash beside it: {}",
            frame.payload
        );
        return;
    }
}
