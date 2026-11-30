//! The alias map, round-tripped against a grappa you own.
//!
//! ```sh
//! GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_aliases -- --ignored --nocapture
//! ```
//!
//! What it proves: `GET /me/settings/aliases` answers `{aliases: {…}}` —
//! `name → expansion`, an empty map for an account that never defined one — and
//! `PUT` replaces the whole map, **normalising** it server-side (lower-cased name,
//! trimmed expansion). It is the shape tazzina's own expander (`alias.ts`) reads,
//! so the two cannot drift silently. The test restores the map it found.

use std::collections::BTreeMap;

use tazzina_core::rest::{LoginStep, Rest};
use url::Url;

fn setting(name: &str, fallback: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| fallback.to_string())
}

#[tokio::test]
#[ignore = "needs a live grappa: see the file's own header"]
async fn the_alias_map_comes_back_normalised() {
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

    let before = rest.aliases().await.expect("the GET was refused");

    // Deliberately unnormalised input: an upper-case name and a padded expansion
    // are exactly what a settings field submits.
    let mut written = BTreeMap::new();
    written.insert("W".to_string(), "  whois  ".to_string());
    let after = rest
        .aliases_save(written)
        .await
        .expect("the PUT was refused");
    assert_eq!(
        after.aliases.get("w").map(String::as_str),
        Some("whois"),
        "the server lower-cases the name and trims the expansion: {:?}",
        after.aliases
    );

    // Stored, not merely echoed.
    let read_back = rest.aliases().await.expect("the second GET was refused");
    assert_eq!(read_back.aliases, after.aliases);

    // Put back what was there — an empty map clears every alias, which is why the
    // restore always sends a map and never omits the field.
    rest.aliases_save(before.aliases)
        .await
        .expect("the restore was refused");
}
