//! `oper`: the ircd's own OPER, sent through the relay.
//!
//! ```sh
//! GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_oper -- --ignored --nocapture
//! ```
//!
//! What it proves is the shape, not the O:line: `oper {network_id, name,
//! password}` is a verb the relay **accepts** (`{:ok, %{}}`), so both keys are
//! spelled the way the clause matches on. Whether the O:line exists is the
//! ircd's answer — a 381 up or a 464/491 refusal — and it arrives as a `$server`
//! numeric like any other, which is why a bogus pair is what this test sends: a
//! wrong name must not be able to change anything upstream.
//!
//! Nothing is left behind: a refused OPER is a refused line.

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

#[tokio::test]
#[ignore = "needs a live grappa: see the file's own header"]
async fn the_relay_accepts_an_oper_and_leaves_the_verdict_to_the_ircd() {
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

    // No O:line by that name exists anywhere, so the upstream answer is a
    // refusal — the point is that the relay took the line and said so.
    let oper = Command::Oper {
        network: mine.id,
        name: "tazzina-non-un-oper".into(),
        password: "nessuna-password".into(),
    };
    ws::send(&mut sink, &oper.frame(topic, "oper-1"))
        .await
        .expect("the ask was refused by the transport");

    let reply = loop {
        let next = tokio::time::timeout(Duration::from_secs(15), ws::next_frame(&mut frames))
            .await
            .expect("no reply to `oper` within 15 s");
        let Some(Ok(frame)) = next else {
            panic!("the socket closed while the oper was being answered");
        };
        if frame.reference.as_deref() == Some("oper-1") {
            break frame
                .reply()
                .unwrap_or_else(|| panic!("`oper-1` came back as a non-reply: {frame:?}"));
        }
    };

    match reply {
        Reply::Ok(payload) => println!("oper accepted on `{network}`, ircd has the last word: {payload}"),
        Reply::Error(payload) => panic!(
            "`oper` was refused by the relay itself, so the payload shape is wrong: {payload}"
        ),
    }
}
