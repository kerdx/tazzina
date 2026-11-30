//! `resolve_userhost`: the server's userhost cache, asked one nick at a time.
//!
//! ```sh
//! GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_userhost -- --ignored --nocapture
//! ```
//!
//! What it proves, and both halves matter:
//!
//! - a nick the session has never seen is **refused** with `not_cached` rather
//!   than answered with an empty host. That is the fail-closed signal the ban
//!   mask builder needs: the client shows «run /whois first» instead of banning
//!   `*!*@`;
//! - a nick whose prefix the session does hold — its own, from the JOIN it made
//!   when the bouncer brought the network up — answers `{user, host}`. If this
//!   harness's session never cached its own entry, the test fills the cache the
//!   way the contract says to (a `whois`, whose 311 lands in the same cache) and
//!   says in its output which of the two paths it took.
//!
//! Nothing is left behind: the ask is read-only.

use std::time::Duration;

use serde_json::json;
use tazzina_core::command::Command;
use tazzina_core::event;
use tazzina_core::phoenix::{Frame, Reply};
use tazzina_core::rest::{LoginStep, Rest};
use tazzina_core::userhost::{self, Ask};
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
            return frame
                .reply()
                .unwrap_or_else(|| panic!("`{reference}` came back as a non-reply: {frame:?}"));
        }
    }
}

#[tokio::test]
#[ignore = "needs a live grappa: see the file's own header"]
async fn an_unfamiliar_nick_is_a_refusal_and_a_known_one_is_a_host() {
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

    let boot = rest
        .with_token(login.token.clone())
        .boot()
        .await
        .expect("`/boot` was refused");
    let mine = boot
        .networks
        .iter()
        .find(|row| row.slug == network)
        .expect("no such network on this account");
    let my_nick = mine.nick.clone();
    let network_id = mine.id;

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

    // A nick nobody holds and this session never saw: the cache has nothing, and
    // «nothing» is said as `not_cached` — not as a host of ``.
    let ghost = Ask {
        network_id,
        nick: "nessunocosi".into(),
    };
    ws::send(&mut sink, &ghost.frame(&topic, "uh-1"))
        .await
        .expect("the ask was refused by the transport");
    let answer = userhost::answer(&reply_to(&mut frames, "uh-1").await);
    assert_eq!(
        answer.refusal(),
        Some("not_cached"),
        "an unseen nick must be refused, not answered: {answer:?}"
    );

    // Our own nick: the session made the JOIN that cached it, so this is the
    // warm path. Measured rather than assumed — if the harness's session has no
    // entry, the `whois` below fills it and the test says so.
    let own = Ask {
        network_id,
        nick: my_nick.clone(),
    };
    ws::send(&mut sink, &own.frame(&topic, "uh-2"))
        .await
        .expect("the ask was refused by the transport");
    let mut answer = userhost::answer(&reply_to(&mut frames, "uh-2").await);
    if answer.refusal() == Some("not_cached") {
        eprintln!("own entry was cold for `{my_nick}`: filling it with a whois, as the contract says");
        let whois = Command::Whois {
            network: network_id,
            nick: my_nick.clone(),
        };
        ws::send(&mut sink, &whois.frame(topic.clone(), "uh-3"))
            .await
            .expect("the whois was refused by the transport");
        // The 311 that fills the cache is folded into one ephemeral bundle on
        // this topic; waiting for it is waiting for the fill.
        loop {
            let next = tokio::time::timeout(Duration::from_secs(20), ws::next_frame(&mut frames))
                .await
                .expect("no whois bundle within 20 s");
            let Some(Ok(frame)) = next else {
                panic!("the socket closed while the whois was running");
            };
            let kind = frame.payload.get("kind").and_then(|kind| kind.as_str());
            if kind == Some("whois_bundle") {
                break;
            }
        }
        ws::send(&mut sink, &own.frame(&topic, "uh-4"))
            .await
            .expect("the ask was refused by the transport");
        answer = userhost::answer(&reply_to(&mut frames, "uh-4").await);
    }

    match &answer {
        userhost::Answer::Host { user, host } => {
            assert!(!user.is_empty(), "the user half came back empty");
            assert!(!host.is_empty(), "the host half came back empty");
            println!(
                "resolve_userhost {my_nick} → user `{user}` host `{host}` mask `{}`",
                userhost::host_mask(host)
            );
        }
        userhost::Answer::Refused(token) => {
            panic!("a cached nick was refused with `{token}`, which is not a host")
        }
    }
}
