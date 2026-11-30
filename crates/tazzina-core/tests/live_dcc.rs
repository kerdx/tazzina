//! The per-network DCC auto-accept switch, round-tripped against a grappa you own.
//!
//! ```sh
//! GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_dcc -- --ignored --nocapture
//! ```
//!
//! What it proves, and cannot be read off the code: the route exists at all (an
//! older server 404s it, so a green run is also a `protocol_version >= 22`
//! measurement), the read answers `{enabled: bool}` on a network that never set
//! it, and the write is a **replacement whose answer is the stored value** — a
//! client that drew its own body instead of the reply would show a position the
//! server never took.
//!
//! The switch is put back where the test found it: enabling it changes what the
//! *account* does with inbound offers, and every other live test shares that
//! account.

use tazzina_core::rest::{LoginStep, Rest};
use url::Url;

fn setting(name: &str, fallback: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| fallback.to_string())
}

#[tokio::test]
#[ignore = "needs a live grappa: see the file's own header"]
async fn the_auto_accept_switch_round_trips() {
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

    let before = rest
        .dcc_auto_accept(&network)
        .await
        .expect("`GET …/dcc-auto-accept` was refused");
    println!("before: enabled = {}", before.enabled);

    // The write answers the stored value, and it is the opposite of what is there
    // — so a server that echoed the request would look identical and a server that
    // stored nothing would not.
    let turned_on = rest
        .dcc_auto_accept_set(&network, true)
        .await
        .expect("`PUT …/dcc-auto-accept {enabled: true}` was refused");
    assert!(
        turned_on.enabled,
        "the write answered a value the body did not ask for: {turned_on:?}"
    );
    let read_back = rest
        .dcc_auto_accept(&network)
        .await
        .expect("the second read was refused");
    assert_eq!(
        read_back, turned_on,
        "the read after the write disagrees with the answer to the write"
    );
    println!("after `PUT true`: enabled = {}", read_back.enabled);

    let cleared = rest
        .dcc_auto_accept_set(&network, false)
        .await
        .expect("`PUT …/dcc-auto-accept {enabled: false}` was refused");
    assert!(!cleared.enabled, "false did not take: {cleared:?}");

    // Back where it was found: `false` is the seeded default, but the box is
    // shared and `true` would be a behaviour change nobody asked for.
    let restored = rest
        .dcc_auto_accept_set(&network, before.enabled)
        .await
        .expect("restoring the switch was refused");
    assert_eq!(restored.enabled, before.enabled);
    println!("restored: enabled = {}", restored.enabled);
}
