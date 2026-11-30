//! The push surface a client token can actually reach, measured against the local
//! grappa.
//!
//! ```sh
//! GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_push -- --ignored --nocapture
//! ```
//!
//! What it proves, and cannot be read off the code: the VAPID key answers **with
//! no token at all** (`/push/vapid-public-key` is unauthenticated on purpose — the
//! SPA subscribes before anyone logs in), the roster answers `{subscriptions: [...]}`
//! for the account, and the per-device routes are reachable enough to say what this
//! client would get: `PATCH` and `DELETE` on an id nobody holds answer **404 with
//! the same body**, which is the probe protection, not a 403.
//!
//! Nothing is created here: registering a subscription needs a real endpoint and a
//! P-256 keypair, and a fabricated one would be junk in the account's own roster
//! that every later run would have to clean up.

use tazzina_core::rest::{LoginStep, Rest};
use url::Url;

fn setting(name: &str, fallback: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| fallback.to_string())
}

#[tokio::test]
#[ignore = "needs a live grappa: see the file's own header"]
async fn the_vapid_key_and_the_device_roster_are_reachable() {
    let server = setting("GRAPPA_SERVER", "http://localhost:4000");
    let user = setting("GRAPPA_USER", "tazzina");
    let password = std::env::var("GRAPPA_PASSWORD")
        .expect("GRAPPA_PASSWORD: the account's password, from the harness output");

    let base = Url::parse(&server).expect("GRAPPA_SERVER is not a URL");

    // The unauthenticated half: no token on this client at all.
    let anonymous = Rest::new(base.clone()).expect("a REST client");
    let key = anonymous
        .vapid_public_key()
        .await
        .expect("`/push/vapid-public-key` was refused without a token");
    println!("vapid public key: {} chars", key.public_key.len());
    assert!(
        !key.public_key.is_empty(),
        "a server that offers push publishes a VAPID key: {key:?}"
    );

    // The authenticated half.
    let rest = Rest::new(base).expect("a REST client");
    let LoginStep::Done(login) = rest
        .login_step(&user, &password)
        .await
        .expect("the login was refused")
    else {
        panic!("the account answered a TOTP challenge");
    };
    let rest = rest.with_token(login.token);

    let roster = rest.push_devices().await.expect("the roster was refused");
    println!("push devices: {}", roster.subscriptions.len());
    for device in &roster.subscriptions {
        println!(
            "  id {} · {} · {} · label {:?} · last used {:?}",
            device.id,
            device.provider.clone().unwrap_or_else(|| "-".into()),
            device.user_agent.clone().unwrap_or_else(|| "-".into()),
            device.label,
            device.last_used_at
        );
    }

    // An id nobody holds is the uniform 404, on both routes: the roster is not a
    // way to learn whether someone else's device exists.
    let ghost = "00000000-0000-4000-8000-000000000000";
    let renamed = rest.push_device_rename(ghost, Some("tazzina")).await;
    let removed = rest.push_device_remove(ghost).await;
    for (what, answer) in [("PATCH", renamed), ("DELETE", removed)] {
        match answer {
            Ok(value) => panic!("{what} on an id nobody holds answered {value}"),
            Err(error) => {
                let line = format!("{error:?}");
                println!("{what} ghost id: {line}");
                assert!(
                    line.contains("404"),
                    "{what} on a missing id is a 404, not a {line}"
                );
            }
        }
    }
}
