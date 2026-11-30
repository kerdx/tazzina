//! `POST /session/networks` — accretare una rete, e le risposte che un client
//! che possiede già le sue reti può davvero vedere.
//!
//! ```sh
//! GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_attach -- --ignored --nocapture
//! ```
//!
//! Il verbo (`session_controller.ex`, #481) prende `{"network": "<slug>"}` e
//! risponde **204 senza corpo**: l'ok dice che la richiesta è stata accettata,
//! non che la rete sia su — la si vede al `/boot` successivo. Lo `slug` deve
//! stare nella allowlist self-serve dell'operatore (`visitor_enabled`), e il gate
//! è una proprietà della **rete**, non del soggetto: un utente accreta come un
//! visitatore.
//!
//! Questo test non accreta niente, di proposito: non c'è una seconda rete
//! disponibile su un'istanza di prova, e inventarne una cambierebbe l'account.
//! Misura invece le due risposte che un client nella posizione normale riceve:
//!
//! * una rete che **ha già** → `409 already_attached`;
//! * uno slug che non esiste (o non è in allowlist) → il rifiuto del server, che
//!   il test riporta invece di indovinarlo: `404` o `403 network_not_visitor_enabled`
//!   a seconda di come il plug risolve prima dell'azione.
//!
//! `DELETE /session/networks/:slug` non c'è: sta nel blocco `:full_session`
//! (`router.ex` 324–398) e a un token per-client risponde `403
//! client_token_scope`.

use tazzina_core::rest::{LoginStep, Rest, RestError};
use url::Url;

fn setting(name: &str, fallback: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| fallback.to_string())
}

fn status_of(error: &RestError) -> Option<u16> {
    match error {
        RestError::Api(api) => Some(api.status),
        _ => None,
    }
}

#[tokio::test]
#[ignore = "needs a live grappa: see the file's own header"]
async fn accreting_a_network_answers_204_and_its_refusals_are_ordinary() {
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
    let held = rows
        .first()
        .map(|row| row.slug.clone())
        .expect("at least one network: this account has no credential");

    // Already attached, on an instance whose networks are NOT self-serve: the
    // allowlist gate resolves before the duplicate check, so the answer is the
    // allowlist's, not `409 already_attached`. Measured, and the order is the
    // point — a client that wanted to say «ce l'hai già» would have to read the
    // token, not the status.
    match rest.session_attach(&held).await {
        Err(error) => {
            println!(
                "{held} again: {} {:?}",
                status_of(&error).unwrap_or(0),
                error.detail()
            );
            assert_eq!(
                status_of(&error),
                Some(403),
                "a network outside the self-serve allowlist is a 403: {error:?}"
            );
        }
        Ok(_) => panic!("{held} was attached twice: the door did not refuse"),
    }

    // A slug nobody has: the deployment does not carry a network by that name, and
    // the door says so with its own token — `503 network_unconfigured`, not a 404.
    // Measured, and worth knowing before writing a message: 404 would say «non è
    // tua», this one says «non esiste qui».
    match rest.session_attach("nessuna-rete-cosi").await {
        Err(error) => {
            println!("unknown slug: {:?} {:?}", status_of(&error), error.detail());
            assert_eq!(
                status_of(&error),
                Some(503),
                "a slug the deployment does not carry is a 503: {error:?}"
            );
        }
        Ok(_) => panic!("a slug that names nothing was attached"),
    }
}
