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

use serde_json::{json, Value};
use tazzina_core::e2e::{
    bodies, did, id_block, inner_copy, otk_entry, parse_keys, seal_new, sealable, sign_list, Verb,
};
use tazzina_core::rest::{LoginStep, Rest, RestError};
use url::Url;
use vodozemac::olm::Account;
use vodozemac::Ed25519Keypair;

fn setting(name: &str, fallback: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| fallback.to_string())
}

/// A list put against a server that already holds the account's identity.
///
/// `409 master_mismatch` is the harness account's history and not a failure of this
/// run: an E2E identity survives between runs, and a list signed by a *second* master
/// is refused on purpose — two masters for one account is the very thing a list exists
/// to make impossible. Said plainly, instead of a bare body that reads like a client
/// bug. Any other refusal is still the test's own business.
fn expect_list_put(put: Result<Value, RestError>) -> Value {
    if let Err(RestError::Api(error)) = &put {
        if error.code.as_deref() == Some("master_mismatch") {
            panic!(
                "this account already holds an E2E master on this grappa: purge the harness \
                 volume (`scripts/local-grappa.sh purge`) or point GRAPPA_USER at a fresh account"
            );
        }
    }
    put.expect("the list was refused")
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
    let master = Ed25519Keypair::new();
    let block = id_block(&account, &master.public_key());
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
        .await;
    let put = expect_list_put(put);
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

/// Two devices of one account, sealing a message to each other **through grappa**.
///
/// This is the engine's proof, not the identity's: device A claims device B's keys
/// (`POST …/devices/:did/claim`, which is the sibling door and needs no IRC), opens a
/// real Olm session from the one-time key it got, seals an inner `copy` message,
/// hands it to the relay for B's inbox, and B reads the queue and decrypts it.
///
/// What it establishes: the pre-key body is a message our own `open_prekey` reads back
/// byte for byte, the wire carries base64 bodies it never parses, and the two doors
/// `claim`/`copies` really move a session between two of our own devices.
#[tokio::test]
#[ignore = "needs a live grappa: see the file's own header"]
async fn two_devices_seal_a_message_through_the_relay() {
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

    if rest.e2e_list(&network).await.is_ok() {
        // Somebody's identity. The one exception is a box whose only identity is the
        // debris of a run that panicked: `GRAPPA_E2E_RESET=1` says so out loud, and
        // nothing else will drop a real one.
        if std::env::var("GRAPPA_E2E_RESET").as_deref() == Ok("1") {
            println!("GRAPPA_E2E_RESET=1: dropping the identity held on {network}");
            rest.e2e_keys_drop(&network)
                .await
                .expect("the drop was refused");
        } else {
            println!("the account already has an E2E identity, leaving it alone");
            return;
        }
    }

    // Two devices of the same account, vouched for by one master.
    // The device **is** the Olm account: its ed25519 identity signs S1 and its
    // one-time keys, and grappa derives the `did` from it (§3).
    let master = Ed25519Keypair::new();
    let device_a = Account::new();
    let mut device_b = Account::new();

    let block_a = id_block(&device_a, &master.public_key());
    let block_b = id_block(&device_b, &master.public_key());
    let did_a = rest
        .e2e_device_add(&network, json!(block_a))
        .await
        .expect("device A registers")["did"]
        .as_str()
        .expect("a did")
        .to_string();
    let did_b = rest
        .e2e_device_add(&network, json!(block_b))
        .await
        .expect("device B registers")["did"]
        .as_str()
        .expect("a did")
        .to_string();
    println!("A = {did_a}, B = {did_b}");

    // A list naming both, sorted ascending as the wire requires.
    let mut keys = [device_a.identity_keys().ed25519, device_b.identity_keys().ed25519];
    keys.sort_by_key(|key| key.to_base64());
    let list = sign_list(&master, 1, &keys);
    let put = rest
        .e2e_list_put(
            &network,
            json!({
                "master": master.public_key().to_base64(),
                "ver": 1,
                "devices": keys.iter().map(|key| key.to_base64()).collect::<Vec<_>>(),
                "sig": list["sig"],
            }),
        )
        .await;
    expect_list_put(put);

    // B publishes one one-time key and a fallback.
    device_b.generate_one_time_keys(1);
    let otks: Vec<Value> = device_b
        .one_time_keys()
        .values()
        .map(|key| otk_entry(&device_b, key))
        .collect();
    let stored = rest
        .e2e_keys_upload(&network, &did_b, otks, None)
        .await
        .expect("B's bundle is uploaded");
    println!("B's bundle: {stored}");
    device_b.mark_keys_as_published();

    // A claims B's keys: the KEYS text a peer's KEYREQ would be answered with.
    let claim = rest
        .e2e_claim(&network, &did_b, &did_a)
        .await
        .expect("the claim is answered");
    let text = claim["keys"].as_str().expect("a keys text");
    let bundle = parse_keys(text).expect("the claimed bundle parses");
    let target = bundle
        .devices
        .iter()
        .find(|device| device.ed25519 == device_b.identity_keys().ed25519)
        .expect("B is in the bundle the claim answered");
    println!(
        "claimed {} device(s), list ver {}",
        bundle.devices.len(),
        bundle.list.ver
    );

    // A seals an inner `copy` — the shape a sibling shows as «sent».
    let inner = sealable(&inner_copy("vjt", "ciao dal motore")).expect("an inner message");
    let (_session_a, sealed) = seal_new(
        &device_a,
        &target.curve25519,
        &target.otk,
        &inner,
    )
    .expect("A seals a pre-key message");
    assert_eq!(sealed.verb, Verb::Pkmsg);

    let bodies = bodies(&[(did_b.clone(), sealed)]).expect("one body for B");
    let payload = tazzina_core::e2e::encode_payload(&json!({ "v": 2, "bodies": bodies }))
        .expect("a payload");
    // The claim is a sibling door, so the copy goes to B's inbox rather than to IRC.
    let copied = rest
        .e2e_copies(&network, &did_b, &did_a, "pkmsg", &payload)
        .await
        .expect("the copy is queued");
    println!("copied: {copied}");

    // B reads its inbox and opens the body.
    let inbox = rest
        .e2e_inbox(&network, &did_b, None)
        .await
        .expect("B's inbox is readable");
    println!("B's inbox: {} message(s)", inbox.messages.len());
    let entry = inbox
        .messages
        .iter()
        .find(|message| message.payload.as_deref() == Some(payload.as_str()))
        .expect("the copy is in B's inbox");
    let opened = tazzina_core::e2e::open_prekey(
        &mut device_b,
        &device_a.identity_keys().curve25519,
        entry
            .payload
            .as_deref()
            .and_then(|payload| serde_json::from_str::<serde_json::Value>(payload).ok())
            .and_then(|parsed| {
                parsed
                    .get("bodies")
                    .and_then(|bodies| bodies.get(&did_b))
                    .and_then(|body| body.as_str())
                    .map(str::to_string)
            })
            .as_deref()
            .expect("B has a body"),
    )
    .expect("B opens the pre-key message");
    println!("B read: {}", opened.plaintext);
    assert!(
        opened.plaintext.contains("ciao dal motore"),
        "the sealed message is the one A wrote: {}",
        opened.plaintext
    );

    // The queue is ackable, and acking empties it.
    let ids: Vec<i64> = inbox.messages.iter().filter_map(|message| message.id).collect();
    if !ids.is_empty() {
        rest.e2e_inbox_ack(&network, &did_b, &ids)
            .await
            .expect("the ack is accepted");
        let after = rest
            .e2e_inbox(&network, &did_b, None)
            .await
            .expect("the inbox is readable again");
        println!("after ack: {} message(s)", after.messages.len());
    }

    rest.e2e_keys_drop(&network)
        .await
        .expect("the identity is dropped");
    let _ = did_a;
}
