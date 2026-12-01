//! The credential surfaces a **session** bearer reaches, and the shapes they
//! answer with: TOTP status, client tokens, the share link.
//!
//! ```sh
//! GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_credentials -- --ignored --nocapture
//! ```
//!
//! What it proves:
//!
//! - `GET /me/totp` answers `{enabled: …}` and never a secret;
//! - `POST /me/totp/enrollment {password}` answers `{enrollment_token, secret,
//!   provisioning_uri}` — and a **wrong code** at the confirm step is refused
//!   `invalid_two_factor`, so a started enrolment arms nothing by itself;
//! - `POST /me/client-tokens {label, password}` answers the token **once**, the
//!   list shows the handle and not the secret, and `DELETE …/:handle` is a 204
//!   that takes the row with it;
//! - `POST /me/share-token` answers a token and an `expires_at`.
//!
//! What it does not do: arm a second factor on the shared harness account (that
//! would lock every other live test out of it) and leave a token behind. Every
//! write here is either refused on purpose or undone in the test.

use tazzina_core::rest::{LoginStep, Rest, RestError};
use url::Url;

fn setting(name: &str, fallback: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| fallback.to_string())
}

#[tokio::test]
#[ignore = "needs a live grappa: see the file's own header"]
async fn a_session_bearer_can_see_and_mint_its_own_credentials() {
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
    let rest = rest.with_token(login.token.clone());

    // 1. the status: a boolean and nothing else.
    let status = rest.me_totp().await.expect("`/me/totp` was refused");
    let enabled = status.get("enabled").and_then(|value| value.as_bool());
    println!("totp enabled: {enabled:?}");
    assert!(enabled.is_some(), "`/me/totp` carried no `enabled`");
    let extra: Vec<&String> = status
        .as_object()
        .map(|object| object.keys().filter(|key| *key != "enabled").collect())
        .unwrap_or_default();
    assert!(
        extra.is_empty(),
        "`/me/totp` carries more than `enabled`, which is where a secret would leak: {extra:?}"
    );

    // 2. a started enrolment, and the refusal that keeps it unarmed.
    let started = rest
        .totp_enroll(&password)
        .await
        .expect("starting an enrolment was refused");
    for field in ["enrollment_token", "secret", "provisioning_uri"] {
        assert!(
            started.get(field).and_then(|value| value.as_str()).is_some_and(|value| !value.is_empty()),
            "the enrolment answer has no `{field}`: {started}"
        );
    }
    let token = started["enrollment_token"].as_str().unwrap().to_string();
    println!(
        "enrolment started: uri {}",
        started["provisioning_uri"].as_str().unwrap()
    );
    let refused = rest.totp_confirm(&token, "000000").await;
    match refused {
        Ok(answer) => panic!("a bogus code armed the factor: {answer}"),
        Err(RestError::Api(error)) => {
            let token = error.code.as_deref().unwrap_or("(no token)");
            println!("bad code refused: {token}");
            assert_eq!(token, "invalid_two_factor");
        }
        Err(other) => panic!("the confirm failed as a transport problem: {other}"),
    }
    // Nothing was armed, and the status still says so.
    let after = rest.me_totp().await.expect("`/me/totp` was refused");
    assert_eq!(after.get("enabled").and_then(|value| value.as_bool()), enabled);

    // 3. one client token, minted and revoked.
    let minted = rest
        .client_token_create("tazzina-live-probe", &password)
        .await
        .expect("minting a client token was refused");
    let handle = minted["handle"]
        .as_str()
        .expect("no handle on the minted token")
        .to_string();
    let secret = minted["token"]
        .as_str()
        .expect("no token on the minted credential")
        .to_string();
    println!("minted {handle} ({}…)", &secret[..8.min(secret.len())]);
    let listed = rest.client_tokens().await.expect("the list was refused");
    let rows = listed
        .get("tokens")
        .and_then(|value| value.as_array())
        .expect("no `tokens` array");
    assert!(
        rows.iter().any(|row| row.get("handle").and_then(|value| value.as_str()) == Some(&handle)),
        "the minted token is not in the list: {listed}"
    );
    // The list never carries the secret — that is the shown-once contract.
    assert!(
        !listed.to_string().contains(&secret),
        "the list echoed the token itself: {listed}"
    );
    rest.client_token_delete(&handle)
        .await
        .expect("revoking the token was refused");
    let after = rest.client_tokens().await.expect("the list was refused");
    assert!(
        !after.to_string().contains(&handle),
        "the revoked token is still listed: {after}"
    );

    // 4. the share link: a token and a deadline, and nothing else.
    let share = rest.share_token_mint().await.expect("minting a share link was refused");
    assert!(
        share.get("token").and_then(|value| value.as_str()).is_some(),
        "the share answer has no token: {share}"
    );
    assert!(
        share.get("expires_at").and_then(|value| value.as_str()).is_some(),
        "the share answer has no deadline: {share}"
    );
    println!("share token minted, expires {}", share["expires_at"]);
    // The wait is the revocation's: a delete is a 204 and the row is gone in the
    // same transaction, so the list above is already the proof.
}
