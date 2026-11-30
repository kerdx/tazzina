//! `DELETE /auth/logout`, contro un grappa vivo.
//!
//! ```sh
//! GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_logout -- --ignored --nocapture
//! ```
//!
//! Cosa dimostra: che il verbo esiste, che risponde **204 senza corpo** (quindi
//! un client non ha niente da decodificare) e che è l'unica via d'uscita onesta —
//! dopo, lo stesso token è un `401` su ogni superficie. Il test rientra con la
//! password alla fine, perché un account lasciato senza sessione non è un guasto
//! ma non è nemmeno il punto.

use tazzina_core::rest::{LoginStep, Rest};
use url::Url;

fn setting(name: &str, fallback: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| fallback.to_string())
}

#[tokio::test]
#[ignore = "needs a live grappa: see the file's own header"]
async fn logout_revokes_the_session_and_the_token_stops_working() {
    let server = setting("GRAPPA_SERVER", "http://localhost:4000");
    let user = setting("GRAPPA_USER", "tazzina");
    let password = std::env::var("GRAPPA_PASSWORD")
        .expect("GRAPPA_PASSWORD: the account's password, from the harness output");

    let base = Url::parse(&server).expect("GRAPPA_SERVER is not a URL");
    let rest = Rest::new(base.clone()).expect("a REST client");
    let LoginStep::Done(login) = rest
        .login_step(&user, &password)
        .await
        .expect("the login was refused")
    else {
        panic!("the account answered a TOTP challenge");
    };
    let rest = rest.with_token(login.token.clone());

    // The token works before: `/me` answers a badge.
    let before = rest
        .me()
        .await
        .expect("the session did not work before the logout");
    println!(
        "before: {}",
        before.to_string().chars().take(60).collect::<String>()
    );

    // 204 and no body: the Ok is the whole answer.
    rest.logout().await.expect("the logout was refused");
    println!("logout answered 204");

    // The same token is refused afterwards, on the same door.
    match rest.me().await {
        Err(error) => {
            let detail = error.detail();
            println!("after: {detail}");
            assert!(
                detail.contains("401"),
                "a revoked token is a 401 on /me: {detail}"
            );
        }
        Ok(answer) => panic!("the revoked token still worked: {answer}"),
    }

    // And the account is still reachable: the logout ends the web session, it
    // does not close the account.
    let again = Rest::new(base).expect("a second client");
    let LoginStep::Done(fresh) = again
        .login_step(&user, &password)
        .await
        .expect("the login was refused after a logout")
    else {
        panic!("the account answered a TOTP challenge");
    };
    assert_ne!(fresh.token, login.token, "a new session is a new token");
    again
        .with_token(fresh.token)
        .me()
        .await
        .expect("the fresh session works");
    println!("a fresh login works after the logout");
}
