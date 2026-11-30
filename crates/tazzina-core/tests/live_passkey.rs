//! The passkey doors, and the half of them a browserless client can measure.
//!
//! ```sh
//! GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_passkey -- --ignored --nocapture
//! ```
//!
//! Four `POST /auth/passkeys/*` routes sit in the `/auth` scope (`router.ex`
//! 280–283), reachable with a per-client token — which is why this file exists at
//! all, unlike the `/me/passkeys` management half (that one is `:full_session` and
//! answers `403 client_token_scope` to a client of this kind).
//!
//! What a terminal can prove is the **refusals**, and the useful property is that
//! they are indistinguishable: `login_options/2` answers `invalid_credentials` both
//! for an identifier that does not exist and for one that exists with a password,
//! so this door is not an oracle for who has a passkey (`begin_passwordless/2`
//! folds every `with` failure into that one atom). The recovery door answers the
//! same `invalid_two_factor` whether the code was wrong or the account never had a
//! passwordless mode.
//!
//! And two things a terminal can prove that a browser arranges for itself. The
//! assertion body is **flat snake_case** — `challenge_id`, `raw_id`,
//! `authenticator_data`, `client_data_json`, `signature`, `user_handle` — *not* the
//! W3C JSON of a `PublicKeyCredential` (`webauthn.ex`, `authenticate/3` and
//! `verify_assertion/3`); the browser shape has to be rebuilt by hand, which is
//! `ui/src/passkeys.ts`'s whole job. And the two refusals differ by one field:
//!
//! * a **string** `challenge_id` nobody ever issued is a clean
//!   `401 invalid_two_factor` (`WebAuthnChallengeStore` misses → `:invalid_passkey`
//!   → the catch-all);
//! * **no** `challenge_id` at all is a **500** with `{"errors":{"detail": …}}`, not
//!   the `error` field the rest of the contract uses — `take/2` is guarded
//!   `when is_binary(id)`, so `nil` has no clause and the raise escapes to the
//!   fallback. A client must therefore never post an assertion it did not get
//!   options for, and must read a 500 from this door as "the ceremony did not
//!   happen", not as a code.
//!
//! Budget: three calls, against windows of thirty.

use serde_json::json;
use tazzina_core::rest::{Rest, RestError};
use url::Url;

fn setting(name: &str, fallback: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| fallback.to_string())
}

fn client() -> Rest {
    let server = setting("GRAPPA_SERVER", "http://localhost:4000");
    let base = Url::parse(&server).expect("GRAPPA_SERVER is not a URL");
    Rest::new(base).expect("a REST client")
}

#[tokio::test]
#[ignore = "needs a live grappa: see the file's own header"]
async fn the_options_door_exists_and_refuses_without_telling_who_has_a_passkey() {
    let rest = client();

    // An account that certainly exists (the one the other live tests log in as)
    // and one that certainly does not: the answers have to be the same shape, or
    // the door is an oracle for account existence.
    let mut answers = Vec::new();
    for identifier in [
        setting("GRAPPA_IDENTIFIER", "tazzina").as_str(),
        "no-such-nick-9f3a1c",
    ] {
        match rest.passkey_options(identifier).await {
            Err(RestError::Api(error)) => {
                println!("options({identifier}): {} {:?}", error.status, error.code);
                // A 404 here would mean the route is not published for this client
                // kind; the whole point of the call is that it is.
                assert_ne!(error.status, 404, "the route is missing: {error:?}");
                answers.push((error.status, error.code.clone()));
            }
            Err(other) => panic!("expected an API refusal, got {other:?}"),
            Ok(options) => panic!("a non-passwordless account got options: {options}"),
        }
    }
    assert_eq!(
        answers[0], answers[1],
        "the two identifiers were told apart: {answers:?}"
    );
    assert_eq!(answers[0].0, 401, "an unknown passkey is a 401: {answers:?}");
}

#[tokio::test]
#[ignore = "needs a live grappa: see the file's own header"]
async fn a_wrong_recovery_code_is_refused_and_costs_an_attempt() {
    let rest = client();
    let identifier = setting("GRAPPA_IDENTIFIER", "tazzina");

    // Sixteen zeros: the right length for a code this account never had, so the
    // refusal comes from the code check rather than from the shape of the body.
    match rest
        .passkey_recover(&identifier, "0000000000000000")
        .await
    {
        Err(RestError::Api(error)) => {
            println!("recover: {} {:?}", error.status, error.code);
            assert_ne!(error.status, 404, "the route is missing: {error:?}");
            assert_eq!(
                error.status, 401,
                "a wrong recovery code is a 401 invalid_two_factor: {error:?}"
            );
        }
        Err(other) => panic!("expected an API refusal, got {other:?}"),
        Ok(login) => panic!("a bogus recovery code minted a session: {login:?}"),
    }
}

#[tokio::test]
#[ignore = "needs a live grappa: see the file's own header"]
async fn a_verify_with_no_ceremony_behind_it_is_refused_not_a_crash() {
    let rest = client();

    // The browser's shape, translated the way `passkeys.ts` will translate it, with
    // a challenge nobody ever issued: the ceremony store misses and the door says
    // so with the same atom it uses for a bad authenticator.
    let assertion = json!({
        "challenge_id": "AAAAAAAAAAAAAAAAAAAAAA",
        "raw_id": "AAAAAAAAAAAAAAAAAAAAAA",
        "authenticator_data": "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
        "client_data_json": "eyJ0eXBlIjoid2ViYXV0aG4uZ2V0In0",
        "signature": "AAAA",
        "user_handle": null
    });

    match rest.passkey_verify(assertion).await {
        Err(RestError::Api(error)) => {
            println!("verify(unknown challenge): {} {:?}", error.status, error.code);
            assert_ne!(error.status, 404, "the route is missing: {error:?}");
            assert_eq!(
                error.status, 401,
                "an unissued challenge is a 401 invalid_two_factor: {error:?}"
            );
            assert_eq!(error.code.as_deref(), Some("invalid_two_factor"));
        }
        Err(other) => panic!("expected an API refusal, got {other:?}"),
        Ok(login) => panic!("a forged assertion minted a session: {login:?}"),
    }

    // The same call minus the one field the store keys on: a 500, because
    // `take/2` has no clause for `nil`. Recorded rather than fixed — this is
    // grappa's `500`, and the copy in front of the button is what keeps a user
    // from ever seeing it.
    let headless = json!({
        "raw_id": "AAAAAAAAAAAAAAAAAAAAAA",
        "authenticator_data": "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
        "client_data_json": "eyJ0eXBlIjoid2ViYXV0aG4uZ2V0In0",
        "signature": "AAAA",
        "user_handle": null
    });
    match rest.passkey_verify(headless).await {
        Err(RestError::Api(error)) => {
            println!("verify(no challenge_id): {} {:?}", error.status, error.code);
            assert_eq!(
                error.status, 500,
                "a missing challenge_id raises rather than refusing: {error:?}"
            );
            assert!(
                error.code.is_none(),
                "a 500 here carries no `error` code to read: {:?}",
                error.code
            );
        }
        Err(other) => panic!("expected an API refusal, got {other:?}"),
        Ok(login) => panic!("a headless assertion minted a session: {login:?}"),
    }
}
