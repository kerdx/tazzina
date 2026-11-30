//! The `links` verb and its topology bundle, against a grappa you own.
//!
//! ```sh
//! GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_links -- --ignored --nocapture
//! ```
//!
//! What this measures, and what it deliberately does NOT claim: the verb is
//! accepted on the user topic (a `phx_reply` with `status: ok` and an empty
//! response, which is the door's answer — not the bundle). Whether the ircd then
//! sends `364`/`365` depends on the network: the local Ergo answers `LINKS` only
//! to operators and stays silent for this account, so **no bundle is observed
//! here**. The shape of the bundle is read off `Wire.links_bundle/2` and the
//! fold is unit-tested (`live.test.ts`); if a deployment's ircd does answer, this
//! test validates the same fields instead of failing.
//!
//! That is the honest split: a test that timed out waiting for a frame the
//! network never sends would not make the client more correct, it would only
//! make the suite's green mean less.

use std::time::Duration;

use serde_json::json;
use tazzina_core::command::Command;
use tazzina_core::phoenix::Frame;
use tazzina_core::rest::{LoginStep, Rest};
use tazzina_core::{event, ws};
use url::Url;

fn setting(name: &str, fallback: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| fallback.to_string())
}

fn ok_reply(frame: &Frame, reference: &str) -> bool {
    frame.event == "phx_reply"
        && frame.payload.get("response").is_some()
        && frame.payload.get("status").and_then(|s| s.as_str()) == Some("ok")
        && frame.reference.as_deref() == Some(reference)
}

#[tokio::test]
#[ignore = "needs a live grappa: see the file's own header"]
async fn the_links_verb_is_accepted_and_an_answering_network_gives_a_bundle() {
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

    let boot = rest.boot().await.expect("the boot was refused");
    let id = boot
        .networks
        .first()
        .map(|entry| entry.id)
        .expect("the account holds no network");
    let slug = boot
        .networks
        .first()
        .map(|entry| entry.slug.clone())
        .expect("the account holds no network");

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
        &Frame::join(topic.clone(), json!({})).with_ref("join-1"),
    )
    .await
    .expect("the join was refused");

    ws::send(
        &mut sink,
        &Command::Links {
            network: id,
            mask: None,
        }
        .frame(topic, "links-1"),
    )
    .await
    .expect("the links push was refused");

    // First the door's own answer: the verb exists and was taken.
    let mut accepted = false;
    // Then, if the network answers at all, its bundle.
    let mut bundle: Option<serde_json::Value> = None;
    let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    while tokio::time::Instant::now() < deadline && !accepted {
        let left = deadline.saturating_duration_since(tokio::time::Instant::now());
        let Ok(next) = tokio::time::timeout(left, ws::next_frame(&mut frames)).await else {
            break;
        };
        let Some(Ok(frame)) = next else {
            break;
        };
        if ok_reply(&frame, "links-1") {
            accepted = true;
            continue;
        }
        if frame.event == "event"
            && frame.payload.get("kind").and_then(|kind| kind.as_str()) == Some("links_bundle")
        {
            bundle = Some(frame.payload);
        }
    }
    assert!(
        accepted,
        "the `links` verb was not accepted on the user topic"
    );

    // How long we wait for the burst is a guess about the network, not about the
    // client: two seconds is enough for a 364/365 pair on a local ircd.
    if bundle.is_none() {
        let left = Duration::from_secs(2);
        let until = tokio::time::Instant::now() + left;
        while tokio::time::Instant::now() < until {
            let remaining = until.saturating_duration_since(tokio::time::Instant::now());
            let Ok(next) = tokio::time::timeout(remaining, ws::next_frame(&mut frames)).await
            else {
                break;
            };
            let Some(Ok(frame)) = next else {
                break;
            };
            if frame.event == "event"
                && frame.payload.get("kind").and_then(|kind| kind.as_str()) == Some("links_bundle")
            {
                bundle = Some(frame.payload);
                break;
            }
        }
    }

    match bundle {
        None => println!(
            "{slug}: the verb was accepted and this ircd sends no 364/365 to this account \
             (Ergo answers LINKS to operators only) — bundle shape not observed here"
        ),
        Some(payload) => {
            assert_eq!(
                payload.get("network").and_then(|value| value.as_str()),
                Some(slug.as_str()),
                "the bundle names its network by slug: {payload:?}"
            );
            let entries = payload
                .get("entries")
                .and_then(|value| value.as_array())
                .unwrap_or_else(|| panic!("`entries` is a list: {payload:?}"));
            for entry in entries {
                assert!(
                    entry
                        .get("server")
                        .and_then(|value| value.as_str())
                        .is_some(),
                    "every entry names a server: {entry:?}"
                );
                for field in ["linked_to", "hopcount", "description"] {
                    assert!(
                        entry.get(field).is_some(),
                        "`{field}` is present even when it holds null: {entry:?}"
                    );
                }
            }
            println!("{} nodes: {entries:?}", entries.len());
        }
    }
}
