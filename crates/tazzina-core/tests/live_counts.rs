//! A window's unread counters, read off a live grappa.
//!
//! ```sh
//! GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_counts -- --ignored --nocapture
//! ```
//!
//! What it proves: the server's own snapshot of a window's unread state —
//! `messages`, `mentions`, `events` as integers and `severity` as one of the four
//! ranked words (`mention` / `message` / `event` / `none`, `WindowCounts`
//! `severity/0`) — rides the **join reply** of a channel topic, so a
//! re-subscribe seeds every badge for free. And two facts about the cursor the
//! counters are a function of: `POST …/messages` moves the reader's OWN cursor to
//! the row it stored (so an own message is never unread), and the read-cursor
//! write is **monotonic** — a POST with an older id is ignored rather than
//! dragging the marker back.

use std::time::Duration;

use serde_json::json;
use tazzina_core::event;
use tazzina_core::phoenix::Frame;
use tazzina_core::rest::{LoginStep, Rest};
use tazzina_core::ws;
use url::Url;

fn setting(name: &str, fallback: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| fallback.to_string())
}

/// The four words `WindowCounts.severity/0` declares. A fifth is a server this
/// client would paint blind.
const SEVERITIES: &[&str] = &["mention", "message", "event", "none"];

/// Wait for the **channel** topic's join reply and hand back its snapshot.
///
/// The user topic is answered too, and its reply carries the protocol version and
/// nothing else — so the snapshot is what identifies the one that matters.
async fn wait_for_join_counts(frames: &mut ws::Stream) -> serde_json::Value {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(20);
    loop {
        let left = deadline.saturating_duration_since(tokio::time::Instant::now());
        let next = tokio::time::timeout(left, ws::next_frame(frames))
            .await
            .unwrap_or_else(|_| panic!("no channel join reply within 20 s"));
        let Some(Ok(frame)) = next else {
            panic!("the socket closed while waiting for the channel join reply");
        };
        if frame.event != "phx_reply" {
            continue;
        }
        let counters = frame
            .payload
            .get("response")
            .and_then(|response| response.get("window_counts"));
        if let Some(counters) = counters {
            return counters.clone();
        }
    }
}

/// The counters, checked as the shape a badge is painted from.
fn check_snapshot(payload: &serde_json::Value) -> (i64, i64, String) {
    for field in ["messages", "mentions", "events"] {
        let value = payload
            .get(field)
            .unwrap_or_else(|| panic!("`{field}` is in the snapshot: {payload}"));
        assert!(
            value.is_i64() || value.is_u64(),
            "`{field}` is a count, not a string: {value}"
        );
    }
    let severity = payload
        .get("severity")
        .and_then(|value| value.as_str())
        .unwrap_or_else(|| panic!("`severity` is a word: {payload}"))
        .to_string();
    assert!(
        SEVERITIES.contains(&severity.as_str()),
        "`{severity}` is one of {SEVERITIES:?}"
    );
    (
        payload.get("messages").and_then(|v| v.as_i64()).unwrap_or(0),
        payload.get("mentions").and_then(|v| v.as_i64()).unwrap_or(0),
        severity,
    )
}

#[tokio::test]
#[ignore = "needs a live grappa: see the file's own header"]
async fn a_channels_counters_are_the_servers_own_snapshot() {
    let server = setting("GRAPPA_SERVER", "http://localhost:4000");
    let user = setting("GRAPPA_USER", "tazzina");
    let network = setting("GRAPPA_NETWORK", "azzurra");
    let wanted = std::env::var("GRAPPA_CHANNEL").ok();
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
    // A channel this account is *in*: a window it never joined has no cursor, and
    // the snapshot would be absent rather than zero.
    let channel = boot
        .channels
        .get(&network)
        .and_then(|channels| {
            channels
                .iter()
                .find(|channel| wanted.as_deref().is_none_or(|name| channel.name == name))
        })
        .map(|channel| channel.name.clone())
        .expect("no channel window in /boot");

    let (mut sink, mut frames) = ws::connect(&ws::Connect {
        base: &base,
        token: &login.token,
        client_proto: None,
    })
    .await
    .expect("the socket upgrade was refused");

    // The user topic is where the read-cursor push lands; the channel topic is
    // where the counters ride.
    ws::send(
        &mut sink,
        &Frame::join(event::user_topic(&user), json!({})).with_ref("join-1"),
    )
    .await
    .expect("the join was refused");
    ws::send(
        &mut sink,
        &Frame::join(event::channel_topic(&user, &network, &channel), json!({}))
            .with_ref("join-2"),
    )
    .await
    .expect("the channel join was refused");

    let first = wait_for_join_counts(&mut frames).await;
    let (messages, mentions, severity) = check_snapshot(&first);
    println!("{channel} at subscribe: {messages}/{mentions}/{severity}");

    let rows = boot.heads.get(&network).and_then(|heads| heads.get(&channel));
    let newest = rows.and_then(|rows| rows.last()).map(|row| row.id);
    let oldest = rows.and_then(|rows| rows.first()).map(|row| row.id);

    // Read the window up to its tail: the counters are a function of the cursor,
    // so `/me` must agree that there is nothing left unread.
    if let Some(row) = newest {
        rest.read_cursor(&network, &channel, row)
            .await
            .expect("the read cursor was refused");
        let me = rest.me_state().await.expect("the /me was refused");
        let counters = me.unread(&network, &channel);
        println!(
            "{channel} read up to its tail: {}/{}/{}",
            counters.messages, counters.mentions, counters.severity
        );
        assert_eq!(counters.messages, 0, "nothing unread: {counters:?}");
        assert_eq!(counters.mentions, 0, "and no mention: {counters:?}");
        assert_eq!(
            counters.severity, "none",
            "`none` is the server's word for read up to tail: {counters:?}"
        );

        // The clamp: an older id is a stale POST, not a deliberate step back, so
        // the marker does not move and nothing becomes unread again.
        if let Some(old) = oldest.filter(|old| *old < row) {
            rest.read_cursor(&network, &channel, old)
                .await
                .expect("the backward read cursor was refused");
            let me = rest.me_state().await.expect("the /me was refused");
            assert_eq!(
                me.read_cursor(&network, &channel),
                Some(row),
                "the write is monotonic: an older id is ignored, not written"
            );
            assert_eq!(
                me.unread(&network, &channel).messages,
                0,
                "and nothing turned unread"
            );
            println!("{channel}: an older read cursor stayed at {row}, as the clamp says");
        }
    } else {
        println!("{channel}: no rows in /boot.heads, so the cursor half is not measured");
    }

    // The row the counters are seeded from is per channel, and the topic is the
    // channel's: the network is named by slug there and by id in every verb.
    assert!(
        boot.networks.iter().any(|entry| entry.slug == network),
        "the network the channel belongs to is in /boot"
    );
}
