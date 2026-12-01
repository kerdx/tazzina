//! The E2E **engine** measured against a live grappa: a ciphertext through the relay,
//! and the line a person reads on the far side.
//!
//! ```sh
//! GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_e2e_engine -- --ignored --nocapture
//! ```
//!
//! The path this measures is the one a client cannot fake: two devices of one account
//! (a peer's devices need a second account, and this grappa has one), a bundle claimed
//! over REST, a copy sealed for the sibling, queued by grappa, read back from its
//! inbox, and opened by the engine of the device it was addressed to. What grappa
//! stores is ciphertext and a `did`; the plaintext exists only in this process.
//!
//! **It leaves the account as it found it.** A box with no E2E identity is the only
//! one this test writes to: if a list is already there it says so and stops, because
//! `DELETE …/e2e/keys` would throw away a real identity and every peer pinned to it.

use serde_json::json;
use tazzina_core::e2e::sign_list;
use tazzina_core::e2e_engine::{Effect, Engine, Inbound};
use tazzina_core::rest::{LoginStep, Rest};
use url::Url;

fn setting(name: &str, fallback: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| fallback.to_string())
}

#[tokio::test]
#[ignore = "needs a live grappa: see the file's own header"]
async fn a_device_seals_a_copy_and_its_sibling_reads_it_back_as_a_line() {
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

    match rest.e2e_list(&network).await {
        Ok(list) => {
            println!("the account already has an E2E list, leaving it alone: {list}");
            return;
        }
        Err(error) => println!("no list yet: {error:?}"),
    }

    // TWO devices of this account, each an engine of its own: what a pair of shells
    // side by side would hold.
    let mut alice = Engine::new(tazzina_core::e2e_store::Device::create());
    let mut bob = Engine::new(tazzina_core::e2e_store::Device::create());
    println!("A = {}, B = {}", alice.device.did, bob.device.did);

    for engine in [&alice, &bob] {
        let registered = rest
            .e2e_device_add(&network, engine.id_block())
            .await
            .expect("a device registers");
        assert_eq!(
            registered["did"].as_str(),
            Some(engine.device.did.as_str()),
            "grappa derives the did from the key, and it must be the one this side computed"
        );
    }

    // A list naming both, sorted ascending as the wire requires.
    let mut keys = vec![
        alice.device.account.identity_keys().ed25519,
        bob.device.account.identity_keys().ed25519,
    ];
    keys.sort_by_key(|key| key.to_base64());
    let list = sign_list(&bob.device.master, 1, &keys);
    rest.e2e_list_put(
        &network,
        json!({
            "master": bob.device.master.public_key().to_base64(),
            "ver": 1,
            "devices": keys.iter().map(|key| key.to_base64()).collect::<Vec<_>>(),
            "sig": list["sig"],
        }),
    )
    .await
    .expect("the list is put");

    // B publishes a bundle: the key A will claim, in the shape the route wants.
    let published: Vec<serde_json::Value> = bob
        .publish(1)
        .into_iter()
        .map(|(key, sig)| json!({ "key": key, "sig": sig }))
        .collect();
    assert_eq!(published.len(), 1);
    let held = rest
        .e2e_keys_upload(&network, &bob.device.did, published, None)
        .await
        .expect("B's bundle is uploaded");
    println!("B's bundle: {held}");

    // A claims it: the KEYS text a peer's KEYREQ is answered with, and the only place
    // the bundle is handed over whole.
    let claim = rest
        .e2e_claim(&network, &bob.device.did, &alice.device.did)
        .await
        .expect("the claim is answered");
    let keys_text = claim["keys"].as_str().expect("the claim carries a KEYS");
    println!("KEYS: {} bytes", keys_text.len());
    let learned = alice.learn(&Inbound {
        network: network.clone(),
        id: None,
        from: user.clone(),
        from_did: "*".into(),
        verb: "keys".into(),
        msgid: "claim-1".into(),
        payload: keys_text.to_string(),
        own: false,
        channel: None,
    });
    assert!(learned.is_empty(), "the bundle was refused: {learned:?}");

    // A seals a copy for its sibling and hands it to the relay.
    let out = alice
        .seal_copy(&user, "carol", "una riga che deve tornare")
        .expect("sealed");
    assert_eq!(out.len(), 1);
    let copied = rest
        .e2e_copies(
            &network,
            &bob.device.did,
            &alice.device.did,
            out[0].verb.as_str(),
            &out[0].payload,
        )
        .await
        .expect("the copy is queued");
    println!("copied: {copied}");

    // B reads its inbox: the row grappa queued, with the ciphertext and an id.
    let inbox = rest
        .e2e_inbox(&network, &bob.device.did, None)
        .await
        .expect("B's inbox is read");
    let row = inbox
        .messages
        .iter()
        .find_map(|row| Inbound::from_e2e_row(row, &network))
        .expect("the copy is in B's queue");
    assert!(row.own, "a copy from a sibling arrives with `own`");
    let effects = bob.on_message(&row);
    println!("effects: {effects:?}");
    assert!(
        effects.iter().any(|effect| matches!(
            effect,
            Effect::Line { body, own: true, peer, .. }
                if body == "una riga che deve tornare" && peer == "carol"
        )),
        "the copy did not come back as a line: {effects:?}"
    );
    let ids: Vec<i64> = effects
        .iter()
        .filter_map(|effect| match effect {
            Effect::Ack { id } => Some(*id),
            _ => None,
        })
        .collect();
    assert_eq!(ids.len(), 1, "one row, one ack: {effects:?}");
    rest.e2e_inbox_ack(&network, &bob.device.did, &ids)
        .await
        .expect("the ack is accepted");
    let after = rest
        .e2e_inbox(&network, &bob.device.did, None)
        .await
        .expect("B's inbox is read again");
    assert!(after.messages.is_empty(), "the ack left rows: {after:?}");

    // And the account goes back to having no identity, as this test found it.
    rest.e2e_keys_drop(&network)
        .await
        .expect("the identity is dropped");
    println!("identity dropped: the account is as it was");
}
