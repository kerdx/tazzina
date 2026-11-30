//! The sealed-upload door (`POST /api/uploads/encrypted`), measured.
//!
//! ```sh
//! GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_upload_encrypted -- --ignored --nocapture
//! ```
//!
//! What it proves: ciphertext the server never decrypts is accepted at its own
//! door, and the row it leaves says so three ways — the answer's `url` carries
//! **no extension**, `GET /uploads/:slug` serves `application/octet-stream` with
//! `content-disposition: attachment` (so a browser downloads it instead of
//! rendering it on the app's own origin), and the bytes come back verbatim,
//! because nothing in grappa can strip metadata from what it cannot read.
//!
//! The plain door refuses `application/octet-stream` (its allowlist has no
//! octet-stream, and the audio rescue rewrites the label rather than storing it),
//! so the stored type is the marker: there is no column to keep in step.

use tazzina_core::rest::{LoginStep, Rest};
use url::Url;

fn setting(name: &str, fallback: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| fallback.to_string())
}

#[tokio::test]
#[ignore = "needs a live grappa: see the file's own header"]
async fn a_sealed_upload_comes_back_as_an_attachment() {
    let server = setting("GRAPPA_SERVER", "http://localhost:4000");
    let user = setting("GRAPPA_USER", "tazzina");
    let password = std::env::var("GRAPPA_PASSWORD")
        .expect("GRAPPA_PASSWORD: the account's password, from the harness output");

    let base = Url::parse(&server).expect("GRAPPA_SERVER is not a URL");
    let rest = Rest::new(base.clone()).expect("a REST client");
    let LoginStep::Done(login) = rest
        .login_step(&user, &password)
        .await
        .expect("the login was refused")
    else {
        panic!("the account answered a TOTP challenge");
    };
    let rest = rest.with_token(login.token.clone());

    // Not an image and not a document a server could read: opaque bytes with a
    // NUL in them, so an ISO-BMFF or PNG sniffer has nothing to work with.
    let payload: Vec<u8> = (0u8..=255).rev().collect();
    use base64::Engine;
    let encoded = base64::engine::general_purpose::STANDARD.encode(&payload);

    let upload = rest
        .upload_encrypted_b64("sealed.bin", &encoded, None)
        .await
        .expect("the sealed upload was refused");
    println!("sealed: {} ({})", upload.url, upload.slug);
    assert!(!upload.slug.is_empty(), "the row has a slug");
    // The URL's last segment is the slug with nothing appended: no `.bin`, no
    // `.enc` — `MimeExt` maps no octet-stream, and a client that appends one
    // asks for a path the server does not serve.
    let tail = upload.url.rsplit('/').next().unwrap_or_default();
    assert!(
        !tail.contains('.'),
        "the sealed url carries no extension: {}",
        upload.url
    );

    // The bytes come back untouched — the server cannot decrypt them, and the
    // metadata strip passes the type through because it could do nothing else.
    //
    // Fetched from the base rather than from `upload.url`: measured on this box,
    // the answer's `url` reads `https://[localhost:4000]/uploads/<slug>` — the
    // endpoint's `PHX_HOST`/port config, not something a client can fix (STATE.md
    // §2's bare-host rule has the same cause). The **path** is the part the
    // client depends on, and that is what this reads.
    let served = base
        .join(&format!("/uploads/{}", upload.slug))
        .expect("the slug is a path segment");
    let answer = reqwest::Client::new()
        .get(served)
        .send()
        .await
        .expect("the sealed file was not served");
    assert_eq!(answer.status(), reqwest::StatusCode::OK);
    let headers = answer.headers().clone();
    let content_type = headers
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default()
        .to_string();
    let disposition = headers
        .get(reqwest::header::CONTENT_DISPOSITION)
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default()
        .to_string();
    println!("content-type: {content_type} · content-disposition: {disposition}");
    assert_eq!(content_type, "application/octet-stream", "the marker is the type");
    assert!(
        disposition.starts_with("attachment"),
        "ciphertext is served as a download, never inline: `{disposition}`"
    );
    let bytes = answer.bytes().await.expect("the body was not read");
    assert_eq!(
        bytes.as_ref(),
        payload.as_slice(),
        "the ciphertext comes back byte for byte"
    );
}
