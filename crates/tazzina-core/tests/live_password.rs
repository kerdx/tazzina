//! The registration secret, round-tripped against a live grappa — and the one
//! write this file deliberately never makes.
//!
//! ```sh
//! GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_password -- --ignored --nocapture
//! ```
//!
//! What it proves:
//!
//! * `GET /networks/:slug/server_pass` answers `{server_pass_set: bool}` and
//!   **nothing else**: the secret is write-only, so a client that drew a value
//!   would be drawing something the server never sent.
//! * `PUT …/server_pass` with `""` is «none», which is a legal request whether or
//!   not one was stored — the answer is the same boolean, and it stays `false`.
//! * `PUT …/server_pass` with a string that is not a single wire token (`"a b"`
//!   carries a space, which would split `PASS` upstream) is a **422**: the
//!   server refuses to store something it could not send.
//!
//! What it refuses to do: set a real secret, and touch `PUT …/password` at all.
//! A stored `server_pass` is spent during registration on the **next** connect,
//! so leaving one behind would make every later live test fail to register; and
//! `PUT …/password` changes the account's own password, which would log the whole
//! live suite out. Both are proven by their shapes, not by a run.

use tazzina_core::rest::{LoginStep, Rest, RestError};
use url::Url;

fn setting(name: &str, fallback: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| fallback.to_string())
}

#[tokio::test]
#[ignore = "needs a live grappa: see the file's own header"]
async fn the_server_password_is_never_read_back_and_an_impossible_one_is_refused() {
    let server = setting("GRAPPA_SERVER", "http://localhost:4000");
    let user = setting("GRAPPA_USER", "tazzina");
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

    let rows = rest.networks().await.expect("the GET was refused");
    let slug = rows
        .iter()
        .find(|row| row.connection_state.as_deref() == Some("connected"))
        .or_else(|| rows.first())
        .map(|row| row.slug.clone())
        .expect("at least one network: this account has no credential");

    // The read: set-ness, and the type itself is the assertion — a body that
    // carried the secret would have no boolean to decode here.
    let stored = rest
        .server_pass(&slug)
        .await
        .expect("GET …/server_pass was refused");
    println!("{slug}: server_pass_set = {}", stored.server_pass_set);

    // `""` clears, and clearing what was never there is the same 200. The suite
    // relies on this being legal: it is how the pane's «Cancella» button answers
    // on a network that never had one.
    let cleared = rest
        .server_pass_set(&slug, "")
        .await
        .expect("PUT …/server_pass with an empty value was refused");
    assert!(
        !cleared.server_pass_set,
        "`\"\"` means «none», so the answer cannot say one is stored"
    );
    if stored.server_pass_set {
        println!("…and it was set before the run: this run cleared it, as the header says");
    }

    // A space would split `PASS <secret> <server>` on the wire, so the server
    // answers 422 rather than storing something it could never send.
    let refused = rest.server_pass_set(&slug, "a b").await;
    match refused {
        Err(RestError::Api(error)) => assert_eq!(
            error.status, 422,
            "a secret that is not one token is a validation error: {error:?}"
        ),
        Err(other) => panic!("expected a 422, got {other:?}"),
        Ok(answer) => panic!("«a b» is not one token and must be refused, got {answer:?}"),
    }

    // And the refusal changed nothing: the read still answers the same boolean.
    let after = rest
        .server_pass(&slug)
        .await
        .expect("the second GET was refused");
    assert!(
        !after.server_pass_set,
        "a refused write stores nothing: {after:?}"
    );
}
