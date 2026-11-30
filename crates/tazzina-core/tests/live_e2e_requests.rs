//! The consent table of an encrypted chat: `GET /networks/:slug/e2e/requests`,
//! and the refusals that keep a client from ever writing a row by accident.
//!
//! ```sh
//! GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_e2e_requests -- --ignored --nocapture
//! ```
//!
//! The asking is **consent, not trust** (`CLIENT_PROTOCOL.md` §4i): accepting says
//! the user is willing to talk encrypted with that nick, and the keys still come
//! the ordinary way. That is why the table is a plain REST read — it answers with no
//! session and is not replayed, so a client asks on every (re)connect — and why the
//! asks below can be measured without a peer: every one of them is refused before a
//! line is sent.
//!
//! What a terminal can prove here:
//!
//! * the table reads back as `{requests: [...]}` and the rows carry `id`, `peer`,
//!   `state`, `payload`, `at`, `expires_at`;
//! * an `from` that is not a listed device is a `422 unknown_device` — the asking is
//!   a **line from a device**, not a state grappa writes for you;
//! * a `target` with a newline in it is a `400 invalid_line` (a line is a line: CR,
//!   LF and NUL in the target would forge one);
//! * the body is checked **before** the id — an accept whose `from` is not a did is
//!   a `400 bad_request` even on an id that does not exist — while a dismissal and
//!   a bodiless refuse, which need no body, reach the id and answer `404`: the id is
//!   scoped to the caller's own table.
//!
//! Nothing here creates a request: each call is refused, so the account's table is
//! left as it was found and the 32-request cap cannot be walked up by a test run.

use serde_json::json;
use tazzina_core::rest::{LoginStep, Rest, RestError};
use url::Url;

fn setting(name: &str, fallback: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| fallback.to_string())
}

async fn signed_in() -> (Rest, String) {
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
        panic!("the account answered a second factor");
    };
    (rest.with_token(login.token), network)
}

#[tokio::test]
#[ignore = "needs a live grappa: see the file's own header"]
async fn the_consent_table_reads_back_and_its_rows_say_what_they_are() {
    let (rest, network) = signed_in().await;

    let table = rest.e2e_requests(&network).await.expect("the table was refused");
    println!("{} request(s) on the table", table.requests.len());
    for request in &table.requests {
        println!(
            "  #{} {} {} payload {} expires {}",
            request.id,
            request.peer,
            request.state,
            request.payload.is_some(),
            request.expires_at.as_deref().unwrap_or("-")
        );
        // The five states are the document's, and `state` is the wire's own word:
        // a client that translated it here would be inventing a sixth.
        assert!(
            ["incoming", "outgoing", "accepted", "refused", "expired"]
                .contains(&request.state.as_str()),
            "unknown state `{}`",
            request.state
        );
        // `payload` is the peer's opaque string and is `null` on your own asking:
        // grappa keeps no copy of what you sent.
        if request.state == "outgoing" || request.state == "expired" {
            assert!(
                request.payload.is_none(),
                "an own asking carries no payload: {request:?}"
            );
        }
        // An answer has no deadline; a pending request has one.
        if request.state == "accepted" || request.state == "refused" {
            assert!(request.expires_at.is_none(), "an answer has no deadline");
        }
    }
}

#[tokio::test]
#[ignore = "needs a live grappa: see the file's own header"]
async fn an_asking_needs_a_listed_device_and_a_target_that_is_a_nick() {
    let (rest, network) = signed_in().await;

    // A `from` that is not a did at all: the asking is a line from a device, so
    // grappa refuses before it writes anything.
    match rest
        .e2e_request_ask(&network, "nessuno-cosi", "not-a-did", "{\"v\":2}")
        .await
    {
        Err(RestError::Api(error)) => {
            println!("ask with a bad from: {} {:?}", error.status, error.code);
            assert!(
                error.status == 400 || error.status == 422,
                "a `from` that is not a did is a client error: {} {:?}",
                error.status,
                error.code
            );
        }
        Err(other) => panic!("expected an API refusal, got {other:?}"),
        Ok(reply) => panic!("a bad `from` asked: {reply:?}"),
    }

    // A target with a newline would forge a line: `invalid_line`, not `bad_request`.
    match rest
        .e2e_request_ask(&network, "ali\nce", "not-a-did", "{\"v\":2}")
        .await
    {
        Err(RestError::Api(error)) => {
            println!("ask with a hostile target: {} {:?}", error.status, error.code);
            assert_eq!(error.status, 400, "a target with a CR/LF is a 400");
            assert_eq!(error.code.as_deref(), Some("invalid_line"));
        }
        Err(other) => panic!("expected an API refusal, got {other:?}"),
        Ok(reply) => panic!("a hostile target asked: {reply:?}"),
    }
}

#[tokio::test]
#[ignore = "needs a live grappa: see the file's own header"]
async fn an_answer_is_refused_on_its_body_and_a_dismissal_on_its_id() {
    let (rest, network) = signed_in().await;
    // Past anything a table this young holds, and the id is scoped to the caller's
    // own requests: a miss, not a 500.
    const STRANGER: i64 = 1_099_511_627_776;

    // The body is checked **before** the id: an accept whose `from` is not a did is
    // a `400 bad_request` even on an id that does not exist. That ordering is the
    // wire fact worth pinning — a client that fixed the id first would still be
    // told the wrong thing about why the call failed.
    match rest
        .e2e_request_accept(&network, STRANGER, "not-a-did", "{\"v\":2}")
        .await
    {
        Err(RestError::Api(error)) => {
            println!("accept of a stranger id, bad body: {} {:?}", error.status, error.code);
            assert_eq!(error.status, 400);
            assert_eq!(error.code.as_deref(), Some("bad_request"));
        }
        Err(other) => panic!("expected an API refusal, got {other:?}"),
        Ok(value) => panic!("a stranger id was accepted: {value}"),
    }

    // A dismissal needs no body, so the id is what gets looked at.
    match rest.e2e_request_dismiss(&network, STRANGER, None, None).await {
        Err(RestError::Api(error)) => {
            println!("dismiss of a stranger id: {} {:?}", error.status, error.code);
            assert_eq!(error.status, 404, "an id that is not ours is a 404");
        }
        Err(other) => panic!("expected an API refusal, got {other:?}"),
        Ok(value) => panic!("a stranger id was dismissed: {value}"),
    }

    // A refuse without a body is the one answer that needs no device — grappa
    // sends `REFUSE` for the user from `*` — so this one also reaches the id.
    match rest.e2e_request_refuse(&network, STRANGER, None, None).await {
        Err(RestError::Api(error)) => {
            println!("refuse of a stranger id: {} {:?}", error.status, error.code);
            assert_eq!(
                error.status, 404,
                "a bodiless refuse is well-formed, so the refusal is the id"
            );
        }
        Err(other) => panic!("expected an API refusal, got {other:?}"),
        Ok(value) => panic!("a stranger id was refused: {value}"),
    }
}

#[tokio::test]
#[ignore = "needs a live grappa: see the file's own header"]
async fn the_door_says_which_network_it_is_on() {
    let (rest, _) = signed_in().await;
    // A slug the session does not hold: the routes are per network, so the answer
    // is about the network and not about the table.
    match rest.e2e_requests("nessuna-rete-cosi").await {
        Err(RestError::Api(error)) => {
            println!("table of an unknown network: {} {:?}", error.status, error.code);
            assert!(
                error.status == 404 || error.status == 403,
                "an unknown network is a miss: {} {:?}",
                error.status,
                error.code
            );
        }
        Err(other) => panic!("expected an API refusal, got {other:?}"),
        Ok(table) => panic!(
            "a network the session does not hold answered {} row(s)",
            table.requests.len()
        ),
    }
}

#[test]
fn the_request_row_parses_what_the_document_shows() {
    // The document's own example, verbatim, plus the two `null`s it describes.
    let row: tazzina_core::rest::E2eRequest = serde_json::from_value(json!({
        "id": 12,
        "peer": "alice",
        "state": "incoming",
        "payload": "{\"v\":2,\"master\":\"…\"}",
        "at": "2026-11-01T14:00:00Z",
        "expires_at": "2026-11-02T14:00:00Z"
    }))
    .unwrap();
    assert_eq!(row.id, 12);
    assert_eq!(row.peer, "alice");
    assert_eq!(row.state, "incoming");
    assert!(row.payload.is_some());
    assert_eq!(row.expires_at.as_deref(), Some("2026-11-02T14:00:00Z"));

    // An own asking: no payload, and a deadline.
    let own: tazzina_core::rest::E2eRequest = serde_json::from_value(json!({
        "id": 13, "peer": "bob", "state": "outgoing", "payload": null,
        "at": "2026-11-01T14:00:00Z", "expires_at": "2026-11-02T14:00:00Z"
    }))
    .unwrap();
    assert!(own.payload.is_none());

    // An answer: the peer's payload, and no deadline.
    let answer: tazzina_core::rest::E2eRequest = serde_json::from_value(json!({
        "id": 14, "peer": "bob", "state": "accepted", "payload": "{\"v\":2}",
        "at": "2026-11-01T14:00:00Z", "expires_at": null
    }))
    .unwrap();
    assert!(answer.expires_at.is_none());
}
