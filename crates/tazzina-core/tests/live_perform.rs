//! The perform surface, round-tripped against a grappa you own.
//!
//! ```sh
//! GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_perform -- --ignored --nocapture
//! ```
//!
//! What it proves: `GET …/perform` answers `{perform_list, oper_pass_set}` and
//! `PUT` takes the same two keys back — the list is ONE newline-separated string,
//! the secret is write-only, and omitting `oper_nick`/`oper_pass` keeps the stored
//! one. The test puts the list it found back, so a run leaves the account as it
//! was.

use serde_json::json;
use tazzina_core::rest::{LoginStep, PerformChange, Rest};
use url::Url;

fn setting(name: &str, fallback: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| fallback.to_string())
}

#[tokio::test]
#[ignore = "needs a live grappa: see the file's own header"]
async fn the_perform_list_is_one_string_the_server_gives_back() {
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

    let before = rest.perform(&network).await.expect("the GET was refused");
    // The GET decoding at all is half the proof: `perform_list` is one string
    // (`null` when nothing is stored) and `oper_pass_set` a boolean — a server
    // that answered a list of commands would have failed to deserialize above.

    let line = "/join #tazzina";
    let written = rest
        .perform_save(
            &network,
            serde_json::to_value(PerformChange {
                perform_list: Some(line.to_string()),
                // Omitted, not empty: the stored secret (if any) is kept.
                oper_pass: None,
            })
            .unwrap(),
        )
        .await
        .expect("the PUT was refused");
    assert_eq!(written.perform_list.as_deref(), Some(line));

    // And it is stored, not merely echoed: a fresh GET says the same.
    let after = rest
        .perform(&network)
        .await
        .expect("the second GET was refused");
    assert_eq!(after.perform_list.as_deref(), Some(line));

    // Put back what was there (or clear it), so the harness stays as it was.
    rest.perform_save(
        &network,
        json!({ "perform_list": before.perform_list.unwrap_or_default() }),
    )
    .await
    .expect("the restore was refused");
}
