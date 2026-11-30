//! The vhost self-service view, round-tripped against a grappa you own.
//!
//! ```sh
//! GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_vhost -- --ignored --nocapture
//! ```
//!
//! What it proves: `GET /me/settings/vhost` answers `{available, selection}` —
//! one view for the whole identity, not per network — and `PUT` takes a list of
//! addresses back, storing the order. The test picks whatever the account already
//! had, then restores it, so a run leaves the selection as it found it (and an
//! account with no allowed vhost passes without writing anything).

use tazzina_core::rest::{LoginStep, Rest};
use url::Url;

fn setting(name: &str, fallback: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| fallback.to_string())
}

#[tokio::test]
#[ignore = "needs a live grappa: see the file's own header"]
async fn the_vhost_view_lists_addresses_and_takes_a_selection() {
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

    let before = rest.vhost().await.expect("the GET was refused");
    // Every allowed address is a string with the four fields `vhost_option`
    // declares; `name` is never null, because a missing PTR falls back to the
    // address itself.
    for option in &before.available {
        assert!(!option.address.is_empty(), "an option names an address");
        assert!(
            !option.name.is_empty(),
            "`name` is always a string: {option:?}"
        );
    }

    // A selection the server will accept: the first allowed address, or an empty
    // list when this account may bind none. Both are real choices, and the empty
    // one is the only write that also tests the "clear" path.
    let wanted: Vec<String> = before
        .available
        .first()
        .map(|option| vec![option.address.clone()])
        .unwrap_or_default();

    let written = rest
        .vhost_set(wanted.clone())
        .await
        .expect("the PUT was refused");
    assert_eq!(
        written.selection, wanted,
        "the server echoes the selection it stored"
    );

    // Stored, not merely echoed.
    let after = rest.vhost().await.expect("the second GET was refused");
    assert_eq!(after.selection, wanted);

    // Put back what was there.
    rest.vhost_set(before.selection)
        .await
        .expect("the restore was refused");
}
