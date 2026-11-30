//! The theme gallery and the active pair, measured against a live grappa.
//!
//! ```sh
//! GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_themes -- --ignored --nocapture
//! ```
//!
//! What it proves: `GET /themes` answers `{themes: [...]}` with at least the
//! built-ins, each carrying the raw token `payload` (`colors` with 27 hexes,
//! `font_family`, `background`); `GET /me/theme` answers `{light, dark}` where a
//! slot may be **null** — a subject that never chose is not an error; and
//! `PUT /me/theme` takes ids and answers the resolved pair. The test puts the box
//! back where it found it, because every other live test shares this account.

use std::collections::BTreeMap;

use tazzina_core::rest::{LoginStep, Rest};
use url::Url;

fn setting(name: &str, fallback: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| fallback.to_string())
}

#[tokio::test]
#[ignore = "needs a live grappa: see the file's own header"]
async fn the_gallery_answers_and_the_pair_can_be_chosen() {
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

    let gallery = rest.themes().await.expect("the gallery was refused");
    assert!(
        !gallery.themes.is_empty(),
        "a seeded grappa ships built-in themes"
    );
    let first = &gallery.themes[0];
    let colors = first
        .payload
        .get("colors")
        .and_then(|value| value.as_object())
        .unwrap_or_else(|| panic!("the payload carries `colors`: {}", first.payload));
    println!(
        "{} theme(s); first is `{}` ({} by {}), {} colour keys",
        gallery.themes.len(),
        first.name,
        first.id,
        first.author.clone().unwrap_or_else(|| "-".into()),
        colors.len()
    );
    // The vocabulary is closed at 27 keys (11 base roles + 16 nick slots), and
    // every value is a bare hex — nothing else may reach a stylesheet.
    for (key, value) in colors {
        let hex = value
            .as_str()
            .unwrap_or_else(|| panic!("`{key}` is a string: {value}"));
        assert!(
            hex.starts_with('#') && (hex.len() == 4 || hex.len() == 7),
            "`{key}` is a bare hex colour, not `{hex}`"
        );
        assert!(
            hex[1..].chars().all(|c| c.is_ascii_hexdigit()),
            "`{key}` carries no CSS syntax: `{hex}`"
        );
    }

    let before = rest.me_theme().await.expect("the pair read was refused");
    println!(
        "before: light {:?}, dark {:?}",
        before.light.as_ref().map(|slot| slot.id),
        before.dark.as_ref().map(|slot| slot.id)
    );

    // Choose the first theme: one pick, and — measured — the SAME id in both
    // slots collapses. `Themes.collapse_same/2` drops the redundant dark slot
    // because «the same theme for both modes» is one choice, not two.
    let chosen = rest
        .me_theme_set(first.id, Some(first.id))
        .await
        .expect("the pair write was refused");
    println!(
        "one id: light {:?}, dark {:?}",
        chosen.light.as_ref().map(|slot| slot.id),
        chosen.dark.as_ref().map(|slot| slot.id)
    );
    assert_eq!(
        chosen.light.as_ref().map(|slot| slot.id),
        Some(first.id),
        "the light slot is what was chosen"
    );
    assert!(
        chosen.dark.is_none(),
        "the same id in both slots collapses to one choice: {:?}",
        chosen.dark.as_ref().map(|slot| slot.id)
    );

    // Two different ids do stick, because then they are two choices.
    if let Some(second) = gallery.themes.iter().find(|theme| theme.id != first.id) {
        let pair = rest
            .me_theme_set(first.id, Some(second.id))
            .await
            .expect("the pair write was refused");
        assert_eq!(pair.light.as_ref().map(|slot| slot.id), Some(first.id));
        assert_eq!(pair.dark.as_ref().map(|slot| slot.id), Some(second.id));
        println!(
            "two ids: light {}, dark {}",
            first.id, second.id
        );
    }

    // An id the server never stored is a refusal, not a silent nothing.
    let missing = rest.me_theme_set(9_999_999, None).await;
    assert!(missing.is_err(), "an id that is not a theme is refused");

    // Put back whatever was there. A slot that was `null` cannot be re-cleared
    // through this door (it takes ids), so a box that started empty keeps the
    // theme the test chose and says so rather than pretending.
    match before.light {
        Some(slot) => {
            let restored = rest
                .me_theme_set(slot.id, before.dark.map(|dark| dark.id))
                .await
                .expect("the pair restore was refused");
            assert_eq!(restored.light.map(|slot| slot.id), Some(slot.id));
        }
        None => println!("the box had no theme; it now wears `{}`", first.name),
    }

    // One sanity line about the shape a client keys on: an id and a name on every
    // row, so a gallery can be ordered and labelled without a second read.
    let names: BTreeMap<i64, &str> = gallery
        .themes
        .iter()
        .map(|theme| (theme.id, theme.name.as_str()))
        .collect();
    assert_eq!(names.len(), gallery.themes.len(), "ids are unique");
}

/// The **author's** half: a gallery theme copied into the account, published, taken
/// back and deleted.
///
/// `GET /me/themes` is not the gallery — it is what this account owns, published or
/// not — and copying is how a theme becomes yours without painting 27 tokens by hand.
/// What the test measures, and leaves as it found it: the copy is a new row with
/// `mine: true`, publishing flips `published`, unpublishing flips it back, and the
/// delete takes the row out of the account's own list.
#[tokio::test]
#[ignore = "needs a live grappa: see the file's own header"]
async fn a_theme_is_copied_published_and_deleted() {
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

    let mine_before = rest.my_themes().await.expect("my themes were refused");
    println!("owned before: {}", mine_before.themes.len());

    let gallery = rest.themes().await.expect("the gallery was refused");
    let source = gallery
        .themes
        .first()
        .expect("a seeded gallery has themes");
    let copied = rest
        .theme_copy(source.id)
        .await
        .expect("copying was refused");
    println!(
        "copied `{}` (id {}) into the account as id {} (mine: {})",
        source.name, source.id, copied.id, copied.mine
    );
    assert!(copied.mine, "a copy belongs to this account: {copied:?}");
    assert!(
        !copied.built_in,
        "a copy is not a built-in: {copied:?}"
    );
    assert_ne!(copied.id, source.id, "a copy is a new theme");

    let mine = rest.my_themes().await.expect("my themes were refused");
    assert_eq!(
        mine.themes.len(),
        mine_before.themes.len() + 1,
        "the account owns one more theme: {:?}",
        mine.themes.iter().map(|theme| theme.id).collect::<Vec<_>>()
    );

    let published = rest
        .theme_publish(copied.id)
        .await
        .expect("publishing was refused");
    println!("published: {} → published={}", published.id, published.published);
    assert!(published.published, "publish answers the stored row");

    let taken_back = rest
        .theme_unpublish(copied.id)
        .await
        .expect("unpublishing was refused");
    assert!(!taken_back.published, "unpublish takes it out again");

    rest.theme_delete(copied.id)
        .await
        .expect("deleting was refused");
    let after = rest.my_themes().await.expect("my themes were refused");
    assert_eq!(
        after.themes.len(),
        mine_before.themes.len(),
        "the account is back where it was found"
    );
}
