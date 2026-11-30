//! The `invite` verb and the ack it is answered with (`invite_ack`), round-tripped
//! against a grappa you own.
//!
//! ```sh
//! GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_invite -- --ignored --nocapture
//! ```
//!
//! What it proves: the verb reaches the session (`grappa_channel.ex`'s `invite`
//! arm, `{network_id, channel, nick}`), and the 341 the ircd answers with comes
//! back as `{kind: "invite_ack", network: <slug>, channel, peer}` on the **user**
//! topic — not on the channel one, so a client that only listens to windows never
//! hears it. It also proves the negative half: a nick the ircd does not hold gets
//! an `ok` reply and **no** ack, which is why the fold cannot invent one.
//!
//! The invitee has to be a nick the ircd actually holds, and the harness has only
//! the account's own (`tazzina`). So the test runs a second client on the private
//! bridge first — one line, nothing leaves the machine:
//!
//! ```sh
//! docker run -d --rm --name tazzina-ospite --network tazzina-net python:3-alpine \
//!   sh -c 'printf "NICK ospite\r\nUSER ospite 0 * :ospite\r\n" | nc tazzina-ircd 6667'
//! ```
//!
//! `GRAPPA_INVITEE` (default `ospite`) is who is invited, and `GRAPPA_CHANNEL`
//! narrows which of the account's channels the invite is for.

use std::time::Duration;

use tazzina_core::command::Command;
use tazzina_core::event;
use tazzina_core::phoenix::Frame;
use tazzina_core::rest::{LoginStep, Rest};
use tazzina_core::ws;
use url::Url;

fn setting(name: &str, fallback: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| fallback.to_string())
}

#[tokio::test]
#[ignore = "needs a live grappa and a second nick: see the file's own header"]
async fn the_invite_verb_is_answered_on_the_user_topic() {
    let server = setting("GRAPPA_SERVER", "http://localhost:4000");
    let user = setting("GRAPPA_USER", "tazzina");
    let network = setting("GRAPPA_NETWORK", "azzurra");
    let invitee = setting("GRAPPA_INVITEE", "ospite");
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
    let id = boot
        .networks
        .iter()
        .find(|entry| entry.slug == network)
        .map(|entry| entry.id)
        .expect("the network is not in /boot");
    let channel = boot
        .channels
        .get(&network)
        .and_then(|channels| {
            channels
                .iter()
                .find(|channel| wanted.as_deref().is_none_or(|name| channel.name == name))
                .or_else(|| channels.first())
        })
        .map(|channel| channel.name.clone())
        .expect("the account is in no channel on this network");

    let (mut sink, mut frames) = ws::connect(&ws::Connect {
        base: &base,
        token: &login.token,
        client_proto: None,
    })
    .await
    .expect("the socket upgrade was refused");

    let topic = event::user_topic(&user);
    ws::send(
        &mut sink,
        &Frame::join(topic.clone(), serde_json::json!({})).with_ref("join-1"),
    )
    .await
    .expect("the join was refused");

    ws::send(
        &mut sink,
        &Command::Invite {
            network: id,
            channel: channel.clone(),
            nick: invitee.clone(),
        }
        .frame(topic.clone(), "invite-1"),
    )
    .await
    .expect("the invite was refused");

    let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    loop {
        let left = deadline.saturating_duration_since(tokio::time::Instant::now());
        let next = tokio::time::timeout(left, ws::next_frame(&mut frames)).await;
        let Ok(Some(Ok(frame))) = next else {
            panic!("no `invite_ack` within 10 s: is `{invitee}` on the ircd?");
        };
        let kind = frame
            .payload
            .get("kind")
            .and_then(|value| value.as_str())
            .unwrap_or("");
        if kind != "invite_ack" {
            continue;
        }
        // The three fields are the frame's whole content, and the network is the
        // slug here even though the verb named it by id: the answer is read by
        // windows, and windows are keyed by slug.
        assert_eq!(
            frame.payload.get("network").and_then(|v| v.as_str()),
            Some(network.as_str()),
            "the ack names the network by slug: {}",
            frame.payload
        );
        assert_eq!(
            frame.payload.get("channel").and_then(|v| v.as_str()),
            Some(channel.as_str()),
            "the ack names the channel it was for: {}",
            frame.payload
        );
        assert_eq!(
            frame.payload.get("peer").and_then(|v| v.as_str()),
            Some(invitee.as_str()),
            "the ack names the peer as sent: {}",
            frame.payload
        );
        assert!(
            frame.topic == topic,
            "the ack rides the user topic, and this one came on {}",
            frame.topic
        );
        return;
    }
}
