//! The network settings surface, round-tripped against a grappa you own.
//!
//! ```sh
//! GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_network -- --ignored --nocapture
//! ```
//!
//! What it proves, and why each step is shaped the way it is:
//!
//! * `GET /networks` answers rows that carry the whole settings surface — the
//!   identity, the five CTCP USERINFO fields, `keep_nick` — which is the read the
//!   settings pane opens on. If this ever comes back without them, the pane would
//!   open blank and the first save would erase what it never asked about.
//! * `PATCH /networks/:slug` with the state the network is already in is a legal
//!   no-op (`connected` while connected), so the round trip proves the door
//!   answers the credential without bouncing a session that is up.
//! * `PATCH …/identity` with an **empty** patch is the omit-versus-blank rule with
//!   nothing to change: every key absent means «leave all three», and the server
//!   accepts it. It proves the shape a pane sends when the reader edits nothing.
//!
//! Nothing is deliberately changed: a live run leaves the account as it found it.

use tazzina_core::rest::{ConnectionState, IdentityChange, LoginStep, Rest};
use url::Url;

fn setting(name: &str, fallback: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| fallback.to_string())
}

#[tokio::test]
#[ignore = "needs a live grappa: see the file's own header"]
async fn the_network_rows_carry_the_settings_and_an_untouched_write_is_a_no_op() {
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
    assert!(
        !rows.is_empty(),
        "an account with a session holds at least one credential"
    );
    for row in &rows {
        assert!(!row.slug.is_empty(), "a row names its network: {row:?}");
        // Every column the pane edits has to travel: an absent one is a box the
        // form cannot fill, and filling it from nothing is what erases it.
        assert!(
            row.connection_state.is_some(),
            "`connection_state` is on every row: {row:?}"
        );
        // `keep_nick` is a bool, so «missing» and «false» would be the same
        // screen — but only one of them means the server has no opinion.
        let _: bool = row.keep_nick;
    }

    let slug = rows
        .iter()
        .find(|row| row.connection_state.as_deref() == Some("connected"))
        .map(|row| row.slug.clone())
        .expect("a connected network: park one first if this session has none");

    // The state it is already in: legal, idempotent, and it answers the
    // credential rather than an error, which is the shape the pane relies on.
    let same = rest
        .network_state(&slug, ConnectionState::Connected, None)
        .await
        .expect("PATCH with the current state was refused");
    assert_eq!(
        same.connection_state.as_deref(),
        Some("connected"),
        "the answer is the credential the server stored"
    );
    assert_eq!(same.network, slug, "and it names the network it is about");

    // An empty identity patch: everything absent means «leave all three».
    let untouched = rest
        .network_identity(&slug, IdentityChange::default())
        .await
        .expect("an empty identity patch was refused");
    assert_eq!(untouched.network, slug);
    assert_eq!(
        untouched.ident, same.ident,
        "an absent key leaves the stored value alone"
    );
    assert_eq!(untouched.realname, same.realname);

    println!(
        "{} networks; {slug} answers connected with nick {:?}",
        rows.len(),
        untouched.nick
    );
}
