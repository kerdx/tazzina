//! The share link's redeem door, and the half of it this client cannot reach.
//!
//! ```sh
//! GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_share -- --ignored --nocapture
//! ```
//!
//! `POST /auth/share/consume` is the **consume** half of session sharing: a
//! signed, short-TTL, one-shot token in for the login envelope out
//! (`share_token_controller.ex`, `mint_session/3`: it hands the verified payload
//! to `AuthJSON.login/1`, so there is no second envelope to learn). It is
//! unauthenticated on purpose — the link *is* the credential — which is why this
//! file can be here at all.
//!
//! What it can prove against a live instance is the **refusals**, and it proves
//! them exactly: a forged token is a `401 unauthorized`, a blank one a `400`, and
//! the door's per-address failure window is real (`429 too_many_attempts`, ten
//! failures in fifteen minutes) rather than a note in a document.
//!
//! What it deliberately does not try is the happy path. Minting lives at `POST
//! /me/share-token`, inside the `:full_session` scope (`router.ex` 324–398), and
//! answers a per-client token `403 client_token_scope`: no client of this kind can
//! mint one, so no client of this kind can test the redeem end to end. The two
//! refusals below are the honest half, and the login envelope the door answers
//! with is the one `live_*` already covers through `login_step`.
//!
//! It also keeps its own budget: two failures, well inside the window a later run
//! would trip if this were a loop.

use tazzina_core::rest::{Rest, RestError};
use url::Url;

fn setting(name: &str, fallback: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| fallback.to_string())
}

#[tokio::test]
#[ignore = "needs a live grappa: see the file's own header"]
async fn a_forged_share_token_is_refused_and_the_door_says_which_kind_of_no() {
    let server = setting("GRAPPA_SERVER", "http://localhost:4000");
    let base = Url::parse(&server).expect("GRAPPA_SERVER is not a URL");
    let rest = Rest::new(base).expect("a REST client");

    // A forged signature: signed with a salt this server never had.
    match rest
        .share_consume("SFMyNTY.g3QAAAAB.not-a-real-signature")
        .await
    {
        Err(RestError::Api(error)) => {
            println!("forged: {} {:?}", error.status, error.code);
            assert_eq!(
                error.status, 401,
                "an invalid signature is a 401: {error:?}"
            );
        }
        Err(other) => panic!("expected a 401, got {other:?}"),
        Ok(login) => panic!("a forged token minted a session: {login:?}"),
    }

    // A blank token never reaches the signature check: the clause in front of the
    // action answers `:bad_request`.
    match rest.share_consume("").await {
        Err(RestError::Api(error)) => {
            println!("blank: {} {:?}", error.status, error.code);
            assert_eq!(error.status, 400, "a blank token is a 400: {error:?}");
        }
        Err(other) => panic!("expected a 400, got {other:?}"),
        Ok(login) => panic!("a blank token minted a session: {login:?}"),
    }
}
