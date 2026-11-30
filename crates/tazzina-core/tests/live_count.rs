//! Una pagina per tempo e il contatore del divario, contro un grappa vivo.
//!
//! ```sh
//! GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_count -- --ignored --nocapture
//! ```
//!
//! Cosa dimostra, e perché ogni passo è scritto così:
//!
//! * `?after=0` conta **tutte** le righe della finestra, e la stessa pagina
//!   chiesta senza cursore ne riporta lo stesso numero: il contatore non è una
//!   stima, è la stessa lettura con un `COUNT` davanti;
//! * `?cap=` non è una comodità: la risposta è `{count}` **senza** lo split, e
//!   leggere `count == cap` come «almeno cap» è l'unica cosa che quella forma
//!   permette;
//! * i cursori per tempo sono **stretti**: `before_time` esclude la riga che ha
//!   esattamente quel `server_time`, quindi ripartire dal tempo dell'ultima riga
//!   vista non la ripete — il contrario del bound largo, che su una frontiera
//!   condivisa da due righe ne salterebbe una o ne ripeterebbe una a ogni giro;
//! * l'ancora negativa è un `400`, non «conta tutto»: un id negativo è un bug
//!   del client e va detto al client.

use tazzina_core::rest::{Cursor, LoginStep, Page, Rest};
use url::Url;

fn setting(name: &str, fallback: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| fallback.to_string())
}

#[tokio::test]
#[ignore = "needs a live grappa: see the file's own header"]
async fn the_count_matches_the_pages_and_the_time_cursors_are_strict() {
    let server = setting("GRAPPA_SERVER", "http://localhost:4000");
    let user = setting("GRAPPA_USER", "tazzina");
    let network = setting("GRAPPA_NETWORK", "azzurra");
    let channel = setting("GRAPPA_CHANNEL", "#tazzina");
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

    // The whole window in one page: the number the count has to agree with.
    let rows = rest
        .history(
            &network,
            &channel,
            Page {
                cursor: None,
                limit: Some(200),
            },
        )
        .await
        .expect("the newest page was refused");
    let counted = rest
        .message_count(&network, &channel, 0, None)
        .await
        .expect("GET messages/count was refused");
    println!(
        "{} rows on the page, count {} (messages {:?}, events {:?})",
        rows.len(),
        counted.count,
        counted.messages,
        counted.events
    );
    if rows.len() < 200 {
        assert_eq!(
            counted.count as usize,
            rows.len(),
            "a window smaller than the page size is exactly what the count says"
        );
        // The split is the DISPLAY partition, and it is not the count with a
        // different name: own-authored rows are payload to the threshold and
        // nothing to the pills (`#576`/`#532 A` — a line you typed is read by
        // definition), so on a channel this account talks in the split is
        // smaller. Measured: 22 rows after `0`, split `0/0`.
        let messages = counted
            .messages
            .expect("an uncapped count carries the split");
        let events = counted.events.expect("an uncapped count carries the split");
        println!(
            "split {messages} messages / {events} events against {} rows",
            counted.count
        );
        assert!(
            messages + events <= counted.count,
            "the split never exceeds the threshold it accompanies"
        );
    }

    // The capped model: the threshold alone, no split to mistake for a zero.
    let capped = rest
        .message_count(&network, &channel, 0, Some(1))
        .await
        .expect("a capped count was refused");
    println!(
        "capped at 1: count {}, split {:?}",
        capped.count, capped.messages
    );
    assert!(capped.count <= 1, "a cap of 1 answers at most 1");
    assert_eq!(capped.messages, None, "a capped answer carries no split");

    // The strict time bound, from a row in the MIDDLE of the window: an end
    // point would answer nothing on one side and prove nothing about the bound.
    let pivot = &rows[rows.len() / 2];
    let expected_older = rows
        .iter()
        .filter(|row| row.server_time < pivot.server_time)
        .count();
    let expected_newer = rows
        .iter()
        .filter(|row| row.server_time > pivot.server_time)
        .count();
    let older = rest
        .history(
            &network,
            &channel,
            Page {
                cursor: Some(Cursor::BeforeTime(pivot.server_time)),
                limit: Some(200),
            },
        )
        .await
        .expect("a time-cursored page was refused");
    let newer = rest
        .history(
            &network,
            &channel,
            Page {
                cursor: Some(Cursor::AfterTime(pivot.server_time)),
                limit: Some(200),
            },
        )
        .await
        .expect("an after_time page was refused");
    println!(
        "pivot {} at {}: before_time answered {} (expected {expected_older}), after_time {} \
         (expected {expected_newer})",
        pivot.id,
        pivot.server_time,
        older.len(),
        newer.len()
    );
    assert_eq!(
        older.len(),
        expected_older,
        "before_time takes exactly the rows strictly older than the pivot"
    );
    assert_eq!(
        newer.len(),
        expected_newer,
        "after_time takes exactly the rows strictly newer than the pivot"
    );
    for row in older.iter().chain(newer.iter()) {
        assert_ne!(
            row.id, pivot.id,
            "the row the cursor named is not in its own page"
        );
    }

    // A negative anchor is refused, not read as «everything».
    let refused = rest.message_count(&network, &channel, -1, None).await;
    println!(
        "after=-1: {:?}",
        refused.as_ref().err().map(|error| error.detail())
    );
    assert!(refused.is_err(), "a negative anchor is a 400, not a count");
}
