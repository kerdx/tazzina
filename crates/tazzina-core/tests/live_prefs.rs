//! Le tre impostazioni per-identità di `/me/settings/*`, contro un grappa vivo.
//!
//! ```sh
//! GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_prefs -- --ignored --nocapture
//! ```
//!
//! Cosa dimostra, e perché ogni passo è scritto così:
//!
//! * le tre letture rispondono l'involucro documentato — `{upload_ttl_seconds}`,
//!   `{show_peer_profiles}`, `{upload_confirm_enabled}` — e `null` sulla TTL è un
//!   **valore** («il default dell'host»), non un'assenza;
//! * ogni scrittura riporta il valore **conservato**, non un'eco di quello
//!   chiesto: il test scrive ciò che ha letto, quindi un giro non cambia niente;
//! * la TTL è un intero positivo fino a un anno: `0` è un `422
//!   field_errors.upload_ttl_seconds`, non «nessun limite». È il caso che una
//!   casella di testo libera offre, ed è il motivo per cui il pannello mostra una
//!   scala di valori invece di un campo.
//!
//! Niente viene lasciato com'era per caso: il test rilegge e riscrive i valori di
//! partenza, e le due TOTP/booleane non hanno altri effetti.

use tazzina_core::rest::{LoginStep, Rest, RestError};
use url::Url;

fn setting(name: &str, fallback: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| fallback.to_string())
}

#[tokio::test]
#[ignore = "needs a live grappa: see the file's own header"]
async fn the_three_identity_switches_round_trip_and_the_ttl_refuses_zero() {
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

    // The three reads, each with its own envelope.
    let ttl = rest.upload_ttl().await.expect("GET upload-ttl was refused");
    let profiles = rest
        .peer_profiles()
        .await
        .expect("GET show-peer-profiles was refused");
    let confirm = rest
        .upload_confirm()
        .await
        .expect("GET upload-confirm was refused");
    println!(
        "ttl {:?}, peer profiles {}, upload confirm {}",
        ttl.upload_ttl_seconds, profiles.show_peer_profiles, confirm.upload_confirm_enabled
    );

    // Write back what was read: the answer is the stored value, so the round trip
    // has to land on the same one.
    let same = rest
        .upload_ttl_set(ttl.upload_ttl_seconds)
        .await
        .expect("PUT upload-ttl was refused");
    assert_eq!(same.upload_ttl_seconds, ttl.upload_ttl_seconds);
    let same_profiles = rest
        .peer_profiles_set(profiles.show_peer_profiles)
        .await
        .expect("PUT show-peer-profiles was refused");
    assert_eq!(
        same_profiles.show_peer_profiles,
        profiles.show_peer_profiles
    );
    let same_confirm = rest
        .upload_confirm_set(confirm.upload_confirm_enabled)
        .await
        .expect("PUT upload-confirm was refused");
    assert_eq!(
        same_confirm.upload_confirm_enabled,
        confirm.upload_confirm_enabled
    );

    // Zero is not «no limit»: it is a validation error, and the field says which.
    match rest.upload_ttl_set(Some(0)).await {
        Err(RestError::Api(error)) => {
            println!("zero: {} {:?}", error.status, error.code);
            assert_eq!(error.status, 422, "a zero TTL is a 422: {error:?}");
            assert!(
                error.body.to_string().contains("upload_ttl_seconds"),
                "the body names the field it refused: {error:?}"
            );
        }
        Err(other) => panic!("expected a 422, got {other:?}"),
        Ok(answer) => panic!("a zero TTL was stored: {answer:?}"),
    }

    // And the refusal changed nothing.
    let after = rest.upload_ttl().await.expect("the second GET was refused");
    assert_eq!(
        after.upload_ttl_seconds, ttl.upload_ttl_seconds,
        "a refused write stores nothing"
    );
}
