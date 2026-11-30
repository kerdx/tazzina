//! The ignore list, round-tripped against a grappa you own.
//!
//! ```sh
//! GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_ignores -- --ignored --nocapture
//! ```
//!
//! Same rule as `live_watchlist.rs`: the token is minted in-process and kept in
//! memory. What it proves is the part that cannot be read off the code — that
//! the pair really is a pair (a mask alone, and the same mask with a text
//! pattern, are two entries), that the `DELETE` really takes the pattern in the
//! query, and that the answer carries the resulting list either way.

use tazzina_core::rest::{LoginStep, Rest};
use url::Url;

fn setting(name: &str, fallback: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| fallback.to_string())
}

#[tokio::test]
#[ignore = "needs a live grappa: see the file's own header"]
async fn the_ignore_list_round_trips_over_rest() {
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

    let before = rest.ignores(&network).await.expect("the list was refused");
    let mask = format!("tazzina-live!*@{}", std::process::id());

    let added = rest
        .ignore_add(&network, &mask, None)
        .await
        .expect("the mask was refused");
    assert_eq!(added.get("outcome").and_then(|v| v.as_str()), Some("added"));

    let after = rest.ignores(&network).await.expect("the list was refused");
    assert!(
        after.entries.iter().any(|entry| entry.mask == mask),
        "the mask-less rule is in the list: {:?}",
        after.entries
    );

    // The same mask with a text pattern is a *second* rule, and the pair is what
    // the DELETE has to name: the pattern rides the query.
    let paired = rest
        .ignore_add(&network, &mask, Some("porca miseria"))
        .await
        .expect("the pair was refused");
    assert_eq!(paired.get("outcome").and_then(|v| v.as_str()), Some("added"));
    let both = rest.ignores(&network).await.expect("the list was refused");
    let matching = both
        .entries
        .iter()
        .filter(|entry| entry.mask == mask)
        .count();
    assert_eq!(matching, 2, "one mask, two rules: {:?}", both.entries);

    for pattern in [None, Some("porca miseria")] {
        let removed = rest
            .ignore_remove(&network, &mask, pattern)
            .await
            .expect("the removal was refused");
        assert_eq!(
            removed.get("outcome").and_then(|v| v.as_str()),
            Some("removed")
        );
    }

    let restored = rest.ignores(&network).await.expect("the list was refused");
    assert_eq!(
        restored
            .entries
            .iter()
            .filter(|entry| entry.mask == mask)
            .count(),
        0
    );
    assert_eq!(
        restored.entries.len(),
        before.entries.len(),
        "the list is as it was: {:?}",
        restored.entries
    );

    // A removal that removes nothing is not an error: the controller is
    // idempotent and answers `not_ignored`, which a client must render as
    // "there was nothing to remove", not as a failure.
    let nothing = rest
        .ignore_remove(&network, &mask, None)
        .await
        .expect("an idempotent removal is still a 200");
    assert_eq!(
        nothing.get("outcome").and_then(|v| v.as_str()),
        Some("not_ignored")
    );
}
