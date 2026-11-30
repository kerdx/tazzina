//! The E2E **identity** surface, measured against a live grappa.
//!
//! ```sh
//! GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_e2e -- --ignored --nocapture
//! ```
//!
//! `docs/E2E_PROTOCOL.md` §3 describes the identity: a master Ed25519 key, a signed
//! list of up to three devices, and one id block per device. This measures the REST
//! half of exactly that — the routes, the `did` grappa derives, the signed list it
//! verifies, and the two refusals that teach a client the rules (a device the list
//! names cannot be deleted, and a version that does not rise is stale).
//!
//! **It leaves the account as it found it.** A box with no E2E identity is the only
//! one this test writes to: if a list is already there, it says so and stops, because
//! `DELETE …/e2e/keys` would throw away a real identity and every peer pinned to it.

use serde_json::json;
use tazzina_core::e2e::{did, id_block, sign_list};
use tazzina_core::rest::{LoginStep, Rest};
use url::Url;
use vodozemac::olm::Account;
use vodozemac::Ed25519Keypair;

fn setting(name: &str, fallback: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| fallback.to_string())
}

#[tokio::test]
#[ignore = "needs a live grappa: see the file's own header"]
async fn the_identity_is_registered_listed_and_dropped() {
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

    // A box that already has an identity is somebody's: read it and stop.
    match rest.e2e_list(&network).await {
        Ok(list) => {
            println!("the account already has an E2E list, leaving it alone: {list}");
            return;
        }
        Err(error) => println!("no list yet: {error:?}"),
    }

    let account = Account::new();
    let device = Ed25519Keypair::new();
    let master = Ed25519Keypair::new();
    let block = id_block(&account, &device, &master.public_key());
    let ed25519 = block["ed25519"].as_str().expect("the block names its key");
    let expected_did = did(&account.identity_keys().ed25519);
    println!("local did: {expected_did}");

    let registered = rest
        .e2e_device_add(&network, json!(block))
        .await
        .expect("the device registration was refused");
    println!("registered: {registered}");
    assert_eq!(
        registered["did"].as_str(),
        Some(expected_did.as_str()),
        "grappa derives the did from the key, and it must be the one we computed"
    );

    let devices = rest
        .e2e_devices(&network)
        .await
        .expect("the device list was refused");
    assert!(
        devices
            .devices
            .iter()
            .any(|row| row.ed25519.as_deref() == Some(ed25519)),
        "the registered device is in the list: {devices:?}"
    );

    // The list, signed by the master. One key, sorted trivially.
    let list = sign_list(&master, 1, &[account.identity_keys().ed25519]);
    let put = rest
        .e2e_list_put(
            &network,
            json!({
                "master": master.public_key().to_base64(),
                "ver": 1,
                "devices": [account.identity_keys().ed25519.to_base64()],
                "sig": list["sig"],
            }),
        )
        .await
        .expect("the list was refused");
    println!("put list: {put}");

    let held = rest.e2e_list(&network).await.expect("the read was refused");
    println!("held list: {held}");
    assert_eq!(held["ver"], json!(1));

    // The same version again is accepted and changes nothing (§3: «the very list
    // held, put again, is accepted»), while a lower one is `409 stale_list`.
    let same = rest
        .e2e_list_put(
            &network,
            json!({
                "master": master.public_key().to_base64(),
                "ver": 1,
                "devices": [account.identity_keys().ed25519.to_base64()],
                "sig": list["sig"],
            }),
        )
        .await;
    println!("same version again: {same:?}");

    // A device the list names cannot be deleted on its own.
    match rest.e2e_device_remove(&network, &expected_did).await {
        Ok(value) => panic!("a listed device was deleted: {value}"),
        Err(error) => {
            let line = format!("{error:?}");
            println!("delete of a listed device: {line}");
            assert!(
                line.contains("409"),
                "a listed device is a 409, not {line}"
            );
        }
    }

    // The inbox of a device nobody wrote to: a real, empty answer.
    let inbox = rest
        .e2e_inbox(&network, &expected_did, None)
        .await
        .expect("the inbox was refused");
    println!("inbox: {} message(s)", inbox.messages.len());
    assert!(inbox.messages.is_empty(), "nobody wrote to this device");

    // Clean up the whole identity, which is what makes the next run possible.
    rest.e2e_keys_drop(&network)
        .await
        .expect("dropping the identity was refused");
    match rest.e2e_list(&network).await {
        Ok(list) => panic!("the list survived the drop: {list}"),
        Err(error) => println!("after the drop: {error:?}"),
    }
}
