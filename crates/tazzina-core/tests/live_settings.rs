//! The six per-key settings of `/me/settings/*`, measured against a live grappa.
//!
//! ```sh
//! GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_settings -- --ignored --nocapture
//! ```
//!
//! What it proves: each of these doors answers `{<field>: value}` and takes the
//! same field back, and — the part a client gets wrong — the **path** and the
//! **field** are spelled differently (`auto-away-debounce-seconds` against
//! `auto_away_debounce_seconds`), so a shell that derived one from the other
//! would write nothing and be told `200`. `rest::Setting` carries both, and this
//! walks every variant.
//!
//! The test restores what it found, so a run leaves the account as it was.

use tazzina_core::rest::{LoginStep, Rest, Setting, BAN_MASK_FORMS};
use url::Url;

fn setting(name: &str, fallback: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| fallback.to_string())
}

#[tokio::test]
#[ignore = "needs a live grappa: see the file's own header"]
async fn each_per_key_door_reads_and_writes_its_own_field() {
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

    // Every door answers a one-key envelope, and the key is the field — not the
    // path's last segment.
    for which in [
        Setting::BanMaskForm,
        Setting::AutoAwayDebounce,
        Setting::AutoAwayReason,
        Setting::AwayNickSuffix,
        Setting::QuitPartReason,
        Setting::NotificationPrefs,
    ] {
        let read = rest.setting(which).await.expect("the read was refused");
        let object = read
            .as_object()
            .unwrap_or_else(|| panic!("{} answers a map: {read}", which.path()));
        assert!(
            object.contains_key(which.field()),
            "{} answers `{}`, and carried {:?}",
            which.path(),
            which.field(),
            object.keys().collect::<Vec<_>>()
        );
        println!("{} → {}", which.path(), which.field());
    }

    // The ban mask is a closed set of three words; the write answers the stored
    // value, so the round trip is the assertion.
    let before = rest.setting(Setting::BanMaskForm).await.expect("the read");
    let current = before
        .get("ban_mask_form")
        .and_then(|value| value.as_str())
        .unwrap_or("host")
        .to_string();
    assert!(
        BAN_MASK_FORMS.contains(&current.as_str()),
        "`{current}` is one of {BAN_MASK_FORMS:?}"
    );
    let wanted = if current == "host" { "user_host" } else { "host" };
    let written = rest
        .setting_set(Setting::BanMaskForm, serde_json::json!(wanted))
        .await
        .expect("the ban-mask write was refused");
    assert_eq!(
        written.get("ban_mask_form").and_then(|value| value.as_str()),
        Some(wanted),
        "the write answers the stored value: {written}"
    );
    // Put it back: this box is shared with every other live test.
    rest.setting_set(Setting::BanMaskForm, serde_json::json!(current))
        .await
        .expect("the ban-mask restore was refused");

    // The debounce carries three states in ONE scalar — `null` (no preference),
    // `0` (off) and N seconds — so a client that used `0` to mean «clear» would
    // switch auto-away OFF instead of leaving it to the server.
    let stored = rest
        .setting(Setting::AutoAwayDebounce)
        .await
        .expect("the debounce read was refused");
    let previous = stored
        .get("auto_away_debounce_seconds")
        .cloned()
        .unwrap_or(serde_json::Value::Null);
    let cleared = rest
        .setting_set(Setting::AutoAwayDebounce, serde_json::Value::Null)
        .await
        .expect("the debounce clear was refused");
    assert_eq!(
        cleared.get("auto_away_debounce_seconds"),
        Some(&serde_json::Value::Null),
        "`null` is «no preference», and the answer says so: {cleared}"
    );
    println!("debounce cleared → {cleared}");
    rest.setting_set(Setting::AutoAwayDebounce, previous)
        .await
        .expect("the debounce restore was refused");

    // A body the changeset cannot read is a refusal, never a silent `200`: this
    // is the failure `Setting`'s two spellings exist to prevent, and the server is
    // the one that has the last word on it.
    let wrong = rest
        .setting_set(Setting::QuitPartReason, serde_json::json!({"quit-part-reason": "x"}))
        .await;
    assert!(
        wrong.is_err(),
        "a field name inside the value is not the field the door reads"
    );
}
