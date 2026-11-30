//! Authoring a theme: `POST /themes`, `PATCH /themes/:id`, and the refusals that
//! say what the payload has to be.
//!
//! ```sh
//! GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_theme_editor -- --ignored --nocapture
//! ```
//!
//! Copying a gallery theme (measured in `live_themes.rs`) needs no palette; writing
//! one does, and the payload is not a client's to half-fill. `Grappa.Themes.
//! TokenModel.sanitize/1` demands **every** one of the 27 colour keys, a
//! `font_family` from the eight-family allowlist, and a `background` whose
//! `opacity` is always required — unknown keys are dropped, a missing one is
//! `invalid_theme`. That is what these tests pin, in both directions: a whole
//! payload is accepted and comes back normalised (hexes lowercased and expanded),
//! and a payload with one key missing is a `422 validation_failed` — the one code
//! the UI has to translate, since the server does not say which key was missing.
//!
//! The created row is deleted at the end, so the account is left as it was found —
//! the gallery is shared with every other live test.
//!
//! The theme filter is keyed on the **name**: a run that dies midway leaves a row
//! called `tazzina-prova-…`, and the next run sweeps it before it starts.

use serde_json::{json, Value};
use tazzina_core::rest::{LoginStep, Rest, RestError};
use url::Url;

fn setting(name: &str, fallback: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| fallback.to_string())
}

/// The 27 keys, in the frozen order `TokenModel.color_keys/0` keeps them.
const COLOR_KEYS: [&str; 27] = [
    "bg",
    "bg_alt",
    "fg",
    "accent",
    "muted",
    "border",
    "mention",
    "mode_op",
    "mode_halfop",
    "mode_voiced",
    "mode_plain",
    "nick_0",
    "nick_1",
    "nick_2",
    "nick_3",
    "nick_4",
    "nick_5",
    "nick_6",
    "nick_7",
    "nick_8",
    "nick_9",
    "nick_10",
    "nick_11",
    "nick_12",
    "nick_13",
    "nick_14",
    "nick_15",
];

/// A complete, valid payload: the irssi-dark defaults are the server's own, so a
/// refusal here would be about the transport, not about taste.
fn payload(bg: &str) -> Value {
    let mut colors = serde_json::Map::new();
    for key in COLOR_KEYS {
        // `bg` is the one callers vary; everything else is a plain hex that the
        // server will lowercase — which is also how the test sees normalisation.
        colors.insert(
            key.to_string(),
            json!(if key == "bg" { bg } else { "#101010" }),
        );
    }
    json!({
        "colors": colors,
        "font_family": "jetbrains-mono",
        "background": {"opacity": 0.5}
    })
}

async fn signed_in() -> Rest {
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
        panic!("the account answered a second factor");
    };
    rest.with_token(login.token)
}

#[tokio::test]
#[ignore = "needs a live grappa: see the file's own header"]
async fn a_whole_payload_is_accepted_and_comes_back_normalised() {
    let rest = signed_in().await;

    // Sweep what a dead run left behind: the sweep is best-effort, and the row
    // this run creates is deleted in the same test.
    if let Ok(mine) = rest.my_themes().await {
        for theme in mine
            .themes
            .iter()
            .filter(|theme| theme.name.starts_with("tazzina-prova"))
        {
            let _ = rest.theme_delete(theme.id).await;
        }
    }

    // Short hex on purpose: the server expands `#abc` to `#aabbcc`, so the answer
    // proves the payload went through `sanitize/1` rather than being stored verbatim.
    let created = rest
        .theme_create("tazzina-prova-crea", payload("#ABC"))
        .await
        .expect("a whole payload was refused");
    println!(
        "created: id {} name `{}` mine {} built_in {}",
        created.id, created.name, created.mine, created.built_in
    );
    assert!(created.mine, "a theme we authored is ours: {created:?}");
    assert!(!created.built_in, "a theme we authored is not a built-in");
    assert_eq!(created.name, "tazzina-prova-crea");
    let colors = created
        .payload
        .get("colors")
        .and_then(Value::as_object)
        .unwrap_or_else(|| panic!("the payload comes back: {}", created.payload));
    assert_eq!(colors.len(), COLOR_KEYS.len(), "all 27 keys round-trip");
    assert_eq!(colors["bg"], "#aabbcc", "the hex was normalised");
    assert_eq!(
        created.payload["font_family"], "jetbrains-mono",
        "the family round-trips"
    );
    assert_eq!(
        created.payload["background"]["size"], "cover",
        "an absent size defaults to cover"
    );

    // PATCH: a rename plus one colour. The body carries the whole payload again,
    // which is the shape the controller takes.
    let updated = rest
        .theme_update(created.id, "tazzina-prova-modifica", payload("#123456"))
        .await
        .expect("the patch was refused");
    assert_eq!(updated.name, "tazzina-prova-modifica");
    assert_eq!(updated.payload["colors"]["bg"], "#123456");

    rest.theme_delete(created.id)
        .await
        .expect("the delete was refused");
    let mine = rest.my_themes().await.expect("my themes were refused");
    assert!(
        !mine.themes.iter().any(|theme| theme.id == created.id),
        "the delete took the row out"
    );
}

#[tokio::test]
#[ignore = "needs a live grappa: see the file's own header"]
async fn a_payload_missing_one_colour_is_refused_with_a_code() {
    let rest = signed_in().await;

    let mut short = payload("#101010");
    short["colors"]
        .as_object_mut()
        .expect("colors is an object")
        .remove("nick_15");

    match rest.theme_create("tazzina-prova-mancante", short).await {
        Err(RestError::Api(error)) => {
            // Measured rather than assumed: the changeset refuses, the fallback
            // controller maps it, and the UI's job is to repeat the code.
            println!("short payload: {} {:?}", error.status, error.code);
            // Measured, not guessed: the changeset's `invalid_theme` is folded into
            // the one validation answer, so a client reads `validation_failed` and
            // not the field that was missing.
            assert_eq!(error.status, 422, "a missing colour key: {error:?}");
            assert_eq!(error.code.as_deref(), Some("validation_failed"));
        }
        Err(other) => panic!("expected an API refusal, got {other:?}"),
        Ok(theme) => {
            let _ = rest.theme_delete(theme.id).await;
            panic!("a payload missing nick_15 was accepted: {theme:?}");
        }
    }

    // A family outside the allowlist is the same story, one field over.
    let mut odd = payload("#101010");
    odd["font_family"] = json!("comic-sans");
    match rest.theme_create("tazzina-prova-famiglia", odd).await {
        Err(RestError::Api(error)) => {
            println!("odd family: {} {:?}", error.status, error.code);
            assert_eq!(error.status, 422);
            assert_eq!(error.code.as_deref(), Some("validation_failed"));
        }
        Err(other) => panic!("expected an API refusal, got {other:?}"),
        Ok(theme) => {
            let _ = rest.theme_delete(theme.id).await;
            panic!("an allowlisted-only field accepted a stranger: {theme:?}");
        }
    }
}
