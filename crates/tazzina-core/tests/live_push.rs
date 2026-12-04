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
    let renamed = rest.push_device_rename(ghost, Some(Some("tazzina"))).await;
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

/// The **register** half: a subscription created and taken away again.
///
/// The endpoint here is a reserved `.invalid` host and the keys are shaped like a
/// real subscription (`p256dh` 88 base64url chars, `auth` 24) without being one —
/// nothing will ever be delivered to it, because no push service answers for that
/// name. What the test measures is the shape of the write and its answer: `201`
/// with `{id, created_at}`, the row appearing in the roster, the rename being the
/// one writable field, and the `DELETE` leaving the account as it was found.
#[tokio::test]
#[ignore = "needs a live grappa: see the file's own header"]
async fn a_subscription_is_registered_and_forgotten() {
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

    let before = rest
        .push_devices()
        .await
        .expect("the roster was refused")
        .subscriptions
        .len();

    // Shaped like the spec, never delivered: `.invalid` is reserved and nothing
    // answers for it.
    let endpoint = format!("https://tazzina-{}.invalid/push", std::process::id());
    let p256dh = "B".repeat(88);
    let auth = "a".repeat(24);
    let created = rest
        .push_subscription_add(&endpoint, &p256dh, &auth, None, None)
        .await
        .expect("the registration was refused");
    println!("registered: id {} at {:?}", created.id, created.created_at);

    let roster = rest.push_devices().await.expect("the roster was refused");
    assert_eq!(
        roster.subscriptions.len(),
        before + 1,
        "the roster grew by one: {roster:?}"
    );
    let id = created.id.to_string().trim_matches('"').to_string();

    let renamed = rest
        .push_device_rename(&id, Some(Some("la prova")))
        .await
        .expect("the rename was refused");
    println!("renamed: {renamed}");

    rest.push_device_remove(&id)
        .await
        .expect("the forget was refused");
    let after = rest
        .push_devices()
        .await
        .expect("the roster was refused")
        .subscriptions
        .len();
    assert_eq!(after, before, "the account is back where it was found");

    // A replay of the same endpoint, after it was forgotten, is a fresh row and not
    // a 422: the unique index only refuses while the row exists.
    let again = rest
        .push_subscription_add(&endpoint, &p256dh, &auth, Some("webpush"), None)
        .await
        .expect("re-registering a forgotten endpoint was refused");
    let ghost = again.id.to_string().trim_matches('"').to_string();
    rest.push_device_remove(&ghost)
        .await
        .expect("the second forget was refused");
}
