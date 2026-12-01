//! `recover` (#581): «recover my identity», the one action path behind both
//! `/recover` and the home button.
//!
//! ```sh
//! GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_recover -- --ignored --nocapture
//! ```
//!
//! What it proves, and what it cannot. The verb is `{network_id}` on the user
//! topic and it answers the caller — `{:ok, %{}}` when the sequence starts, or a
//! token from the credential gate. This harness's account has **no Services
//! password stored**, so the measured answer is the refusal `forbidden`: the door
//! is there and reachable, and this account may not walk through it. The test
//! asserts the refusal is a token the CLI knows (`command::ERROR_TOKENS`) rather
//! than a shape nobody can read, and prints which one it was.
//!
//! The sequence itself (`recover_progress` per step, then `recover_result`) needs
//! a registered nick to walk, so it is read off the channel's clauses and the
//! event types rather than measured here — the fold that draws those rows is
//! covered by `ui/src/recover.test.ts`.
//!
//! Nothing is left behind: a refused ask changes nothing.

use std::time::Duration;

use serde_json::json;
use tazzina_core::command::{self, Command};
use tazzina_core::event;
use tazzina_core::phoenix::{Frame, Reply};
use tazzina_core::rest::{LoginStep, Rest};
use tazzina_core::ws;
use url::Url;

fn setting(name: &str, fallback: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| fallback.to_string())
}

#[tokio::test]
#[ignore = "needs a live grappa: see the file's own header"]
async fn the_recover_door_answers_the_caller_whatever_it_decides() {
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

    let recover = Command::Recover { network: mine.id };
    ws::send(&mut sink, &recover.frame(topic, "rec-1"))
        .await
        .expect("the ask was refused by the transport");

    let reply = loop {
        let next = tokio::time::timeout(Duration::from_secs(15), ws::next_frame(&mut frames))
            .await
            .expect("no reply to `recover` within 15 s");
        let Some(Ok(frame)) = next else {
            panic!("the socket closed while the recover was being answered");
        };
        if frame.reference.as_deref() == Some("rec-1") {
            break frame
                .reply()
                .unwrap_or_else(|| panic!("`rec-1` came back as a non-reply: {frame:?}"));
        }
    };

    match reply {
        Reply::Ok(payload) => {
            println!("recover accepted on `{network}`: {payload}");
        }
        Reply::Error(payload) => {
            // A refusal is a token, and every token this server uses for a verb
            // is in the CLI's list: a new one is a line missing from that list,
            // not a surprise for the reader.
            let wrapped = json!({ "response": &payload });
            let token = command::error_token(&wrapped).expect("a refusal with no `error` token");
            println!("recover refused on `{network}`: {token}");
            assert!(
                command::ERROR_TOKENS.contains(&token),
                "`{token}` is a refusal the CLI has no sentence for: {:?}",
                command::ERROR_TOKENS
            );
        }
    }
}
