//! The `watchlist` push, round-tripped against a grappa you own.
//!
//! Ignored by default, because it needs a live server. The harness in this repo
//! is one — `scripts/local-grappa.sh up` prints the account — so:
//!
//! ```sh
//! GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_watchlist -- --ignored --nocapture
//! ```
//!
//! `GRAPPA_SERVER` (default `http://localhost:4000`) and `GRAPPA_USER` (default
//! `tazzina`) say where and who. The token is minted in-process and kept in
//! memory: this test neither reads nor writes a token file, so it cannot
//! disturb a session somebody is using.
//!
//! What it proves, in the order the server answers: the push is accepted on the
//! user topic at all, `list` answers `{patterns}`, `add` answers the list with
//! the new word in it, `del` answers it without, and a `del` for a word that is
//! not there answers the server's own `not_found`. That is the whole contract
//! `watchlist.rs` was written against — until this runs, the shapes are read,
//! not measured.

use std::time::Duration;

use serde_json::json;
use tazzina_core::phoenix::Frame;
use tazzina_core::rest::{LoginStep, Rest};
use tazzina_core::watchlist::{answer, Action, Answer};
use tazzina_core::{event, ws};
use url::Url;

fn setting(name: &str, fallback: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| fallback.to_string())
}

/// The frame carrying `reference`, or a panic that says what happened instead.
async fn frame_for(frames: &mut ws::Stream, reference: &str) -> Frame {
    loop {
        let next = tokio::time::timeout(Duration::from_secs(10), ws::next_frame(frames))
            .await
            .unwrap_or_else(|_| panic!("no frame with ref `{reference}` within 10 s"));
        let Some(Ok(frame)) = next else {
            panic!("the socket closed while waiting for `{reference}`");
        };
        if frame.reference.as_deref() == Some(reference) {
            return frame;
        }
        // Joins, heartbeats and topic snapshots run ahead of the answer.
    }
}

/// The answer to `reference`, in the caller's vocabulary.
async fn reply_to(frames: &mut ws::Stream, reference: &str) -> Answer {
    let frame = frame_for(frames, reference).await;
    let Some(reply) = frame.reply() else {
        panic!("`{reference}` came back as a non-reply: {frame:?}");
    };
    answer(&reply)
}

/// Push one action, on the socket, under the caller's own ref.
async fn push(sink: &mut ws::Sink, topic: &str, reference: &str, action: &Action) {
    ws::send(sink, &action.frame(topic, reference))
        .await
        .expect("the push was refused");
}

#[tokio::test]
#[ignore = "needs a live grappa: see the file's own header"]
async fn the_highlight_list_answers_over_the_socket() {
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
        panic!("the account answered a TOTP challenge; this test has no second step");
    };

    let (mut sink, mut frames) = ws::connect(&ws::Connect {
        base: &base,
        token: &login.token,
        client_proto: None,
    })
    .await
    .expect("the socket upgrade was refused");

    // The list lives on the user topic, and a push before the join is a push to
    // nobody: the join's own reply is the moment it is safe to ask.
    let topic = event::user_topic(&user);
    ws::send(&mut sink, &Frame::join(topic.clone(), json!({})).with_ref("join-1"))
        .await
        .expect("the join was refused");
    let joined = frame_for(&mut frames, "join-1").await;
    assert!(
        joined.reply().is_some(),
        "the join answered no reply: {joined:?}"
    );

    push(&mut sink, &topic, "hi-1", &Action::List).await;
    let before = match reply_to(&mut frames, "hi-1").await {
        Answer::Patterns(patterns) => patterns,
        Answer::Refused(reason) => panic!("`list` was refused: {reason}"),
    };

    let word = format!("tazzina-live-{}", std::process::id());

    push(&mut sink, &topic, "hi-2", &Action::Add(word.clone())).await;
    let Answer::Patterns(added) = reply_to(&mut frames, "hi-2").await else {
        panic!("`add` was refused");
    };
    assert!(
        added.contains(&word),
        "`add` answers the whole list, with the new word in it: {added:?}"
    );
    if !before.contains(&word) {
        assert_eq!(
            added.first().map(String::as_str),
            Some(word.as_str()),
            "a new word is prepended, so it answers first: {added:?}"
        );
        assert_eq!(added.len(), before.len() + 1);
    }

    push(&mut sink, &topic, "hi-3", &Action::Del(word.clone())).await;
    let Answer::Patterns(removed) = reply_to(&mut frames, "hi-3").await else {
        panic!("`del` was refused");
    };
    assert!(
        !removed.contains(&word),
        "`del` answers the list without the word: {removed:?}"
    );
    assert_eq!(removed, before, "adding then removing leaves the list as it was");

    // A `del` for something that is not there is a refusal with a token, not a
    // silent success: a client that guesses has nothing to show the reader.
    push(&mut sink, &topic, "hi-4", &Action::Del(word)).await;
    assert_eq!(
        reply_to(&mut frames, "hi-4").await,
        Answer::Refused("not_found".into())
    );
}
