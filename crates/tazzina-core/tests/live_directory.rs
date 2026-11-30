//! The channel directory and its refresh door, read off a live grappa.
//!
//! ```sh
//! GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_directory -- --ignored --nocapture
//! ```
//!
//! What it proves: `POST /networks/:slug/directory/refresh` takes no body and
//! answers `{}` — a `202`, and the `Rest` client treats any 2xx as an answer, so
//! the empty object *is* the whole reply. The scan behind it is a background job:
//! `GET …/directory` answers the snapshot with `status`, `total`, `entries` and
//! the `captured_at` the scan stamped, and that stamp is how a client can tell a
//! refresh really ran. The test reads the stamp before, asks for a refresh, then
//! waits for it to move.
//!
//! Nothing is created or destroyed: the scan reads the ircd's channel list, and
//! the account's own rows are untouched.

use std::time::Duration;

use tazzina_core::rest::{LoginStep, Rest};
use url::Url;

fn setting(name: &str, fallback: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| fallback.to_string())
}

#[tokio::test]
#[ignore = "needs a live grappa: see the file's own header"]
async fn a_refresh_is_asked_for_and_the_snapshot_says_it_ran() {
    let server = setting("GRAPPA_SERVER", "http://localhost:4000");
    let user = setting("GRAPPA_USER", "tazzina");
    let network = setting("GRAPPA_NETWORK", "azzurra");
    let password = std::env::var("GRAPPA_PASSWORD")
        .expect("GRAPPA_PASSWORD: the account's password, from the harness output");

    let base = Url::parse(&server).expect("GRAPPA_SERVER is not a URL");
    let rest = Rest::new(base).expect("a REST client");
    let LoginStep::Done(login) = rest
        .login_step(&user, &password)
        .await
        .expect("the login was refused")
    else {
        panic!("the account answered a TOTP challenge");
    };
    let rest = rest.with_token(login.token);

    let before = rest.directory(&network, Some(1), None).await.expect("the directory");
    assert!(
        !before.status.is_empty(),
        "`status` is a word, and an empty one would be a shape this client cannot read"
    );
    println!(
        "before: status={} total={} captured_at={:?}",
        before.status, before.total, before.captured_at
    );

    // The whole request: no body, and the answer is the empty object. A refusal
    // (a cancelled token, an unknown network) is a `RestError`, so reaching the
    // next line is the door being open.
    let asked = rest.directory_refresh(&network).await.expect("the refresh was refused");
    println!("POST …/directory/refresh -> {asked}");
    assert_eq!(asked, serde_json::json!({}), "the reply is the empty object");

    // The scan is a job, so the stamp moves when it finishes rather than when it
    // is asked for. Waited for, not slept on: a small network answers in
    // milliseconds and a busy one must not fail the test.
    let deadline = tokio::time::Instant::now() + Duration::from_secs(30);
    loop {
        let now = rest
            .directory(&network, Some(1), None)
            .await
            .expect("the directory, after the refresh");
        if now.captured_at.is_some() && now.captured_at != before.captured_at {
            println!(
                "after: status={} total={} captured_at={:?}",
                now.status, now.total, now.captured_at
            );
            assert!(now.total >= now.entries.len(), "the total counts the rows it has");
            return;
        }
        assert!(
            tokio::time::Instant::now() < deadline,
            "the scan never stamped the snapshot: {now:?}"
        );
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
}
