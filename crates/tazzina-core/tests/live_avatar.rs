//! A network credential's own avatar: uploaded, then removed, against a live
//! grappa.
//!
//! ```sh
//! GRAPPA_PASSWORD='…' cargo test -p tazzina-core --test live_avatar -- --ignored --nocapture
//! ```
//!
//! What it proves: `PUT /networks/:slug/avatar` is multipart field `file`, takes
//! only an image MIME, and answers the **credential** with an absolute
//! `avatar_url`; `DELETE …/avatar` answers it again with `avatar_url: null`, and
//! is a no-op success when there was none. Neither bounces the session — the
//! avatar is read when a peer asks, not when it is stored.
//!
//! The test puts a real 1×1 PNG and then removes it, so a run leaves the account
//! as it found it. A deployment with no storage configured fails here rather than
//! passing quietly: an avatar that cannot be stored is the whole feature.

use tazzina_core::rest::{LoginStep, Rest};
use url::Url;

fn setting(name: &str, fallback: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| fallback.to_string())
}

/// CRC-32 as PNG chunks carry it (ISO 3309, the same table zlib uses).
fn crc32(bytes: &[u8]) -> u32 {
    let mut crc = 0xffff_ffffu32;
    for byte in bytes {
        crc ^= u32::from(*byte);
        for _ in 0..8 {
            let mask = (crc & 1).wrapping_neg();
            crc = (crc >> 1) ^ (0xedb8_8320 & mask);
        }
    }
    !crc
}

/// Adler-32, the checksum a zlib stream ends with.
fn adler32(bytes: &[u8]) -> u32 {
    let (mut a, mut b) = (1u32, 0u32);
    for byte in bytes {
        a = (a + u32::from(*byte)) % 65521;
        b = (b + a) % 65521;
    }
    (b << 16) | a
}

/// One PNG chunk: length, type, data, CRC over type+data.
fn chunk(kind: &[u8; 4], data: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(data.len() + 12);
    out.extend_from_slice(&(data.len() as u32).to_be_bytes());
    out.extend_from_slice(kind);
    out.extend_from_slice(data);
    let mut crc_input = Vec::with_capacity(data.len() + 4);
    crc_input.extend_from_slice(kind);
    crc_input.extend_from_slice(data);
    out.extend_from_slice(&crc32(&crc_input).to_be_bytes());
    out
}

/// A 1×1 RGBA PNG carrying an EXIF `Orientation`, base64, built here byte by
/// byte — because the bytes are the point.
///
/// Two things were measured on the local grappa, and both shape this image:
///
/// * grappa wipes every tag with `exiftool -all=` and copies back only the
///   allowlisted presentation tags (`Orientation`, `ICC_Profile`). An image with
///   **none** of them makes exiftool exit 1 («No writable tags set») and grappa
///   answer `422 metadata_strip_failed` — so a metadata-free picture cannot be
///   uploaded at all. A phone photo carries an Orientation; a synthetic 1×1 does
///   not, so this one is given one in an `eXIf` chunk.
/// * exiftool validates the CRC of every chunk it walks, so a hand-written PNG
///   with a wrong IDAT CRC is refused before the strip even starts. Both CRCs
///   here are computed, not remembered.
///
/// The `eXIf` payload is a bare TIFF block: big-endian header, one IFD with a
/// single `Orientation` (0x0112) SHORT = 1, and no next IFD. The `IDAT` is a zlib
/// stream in a *stored* block — no compressor needed for five bytes.
fn png_with_orientation() -> String {
    use base64::Engine;
    let mut png = Vec::new();
    png.extend_from_slice(b"\x89PNG\r\n\x1a\n");

    let mut ihdr = Vec::new();
    ihdr.extend_from_slice(&1u32.to_be_bytes()); // width
    ihdr.extend_from_slice(&1u32.to_be_bytes()); // height
    ihdr.extend_from_slice(&[8, 6, 0, 0, 0]); // 8-bit RGBA, deflate, adaptive, no interlace
    png.extend_from_slice(&chunk(b"IHDR", &ihdr));

    let mut exif = Vec::new();
    exif.extend_from_slice(b"MM\x00\x2a"); // big-endian TIFF magic
    exif.extend_from_slice(&8u32.to_be_bytes()); // 0th IFD at offset 8
    exif.extend_from_slice(&1u16.to_be_bytes()); // one entry
    exif.extend_from_slice(&0x0112u16.to_be_bytes()); // Orientation
    exif.extend_from_slice(&3u16.to_be_bytes()); // type SHORT
    exif.extend_from_slice(&1u32.to_be_bytes()); // count 1
    exif.extend_from_slice(&[0x00, 0x01, 0x00, 0x00]); // value 1, padded
    exif.extend_from_slice(&0u32.to_be_bytes()); // no next IFD
    png.extend_from_slice(&chunk(b"eXIf", &exif));

    // One scanline: filter byte 0 + one transparent RGBA pixel.
    let raw = [0u8, 0, 0, 0, 0];
    let mut idat = vec![0x78, 0x01, 0x01]; // zlib header, final stored block
    idat.extend_from_slice(&(raw.len() as u16).to_be_bytes());
    idat.extend_from_slice(&(!(raw.len() as u16)).to_be_bytes());
    idat.extend_from_slice(&raw);
    idat.extend_from_slice(&adler32(&raw).to_be_bytes());
    png.extend_from_slice(&chunk(b"IDAT", &idat));

    png.extend_from_slice(&chunk(b"IEND", &[]));
    base64::engine::general_purpose::STANDARD.encode(png)
}

#[tokio::test]
#[ignore = "needs a live grappa: see the file's own header"]
async fn an_avatar_can_be_put_and_removed() {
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

    let before = rest.networks().await.expect("the GET was refused");
    let slug = before
        .first()
        .map(|row| row.slug.clone())
        .expect("the account holds no network");

    let put = rest
        .avatar_put(&slug, "faccia.png", "image/png", &png_with_orientation())
        .await
        .expect("the avatar PUT was refused");
    let url = put
        .avatar_url
        .clone()
        .expect("a stored avatar answers its URL");
    // Absolute, because the same value feeds the CTCP AVATAR notice a remote
    // client receives: a bare path has no origin to resolve against there.
    assert!(
        url.starts_with("http://") || url.starts_with("https://"),
        "the URL is absolute: {url}"
    );

    let cleared = rest
        .avatar_delete(&slug)
        .await
        .expect("the avatar DELETE was refused");
    assert!(
        cleared.avatar_url.is_none(),
        "the row says it is gone: {:?}",
        cleared.avatar_url
    );

    // A second DELETE is a no-op success, not a 404: the screen draws the same
    // empty row either way, and a 404 would be an error about nothing.
    let again = rest
        .avatar_delete(&slug)
        .await
        .expect("a second DELETE is still a success");
    assert!(again.avatar_url.is_none());

    println!("{slug}: put {url}, then cleared");
}

/// The **peer** half of the avatar surface, against the same live grappa.
///
/// `GET /networks/:id/peer_avatar/:slug` is the route `whois_bundle.avatar_url`
/// carries and `whois_avatar_ready` patches a card with. What can be measured
/// without a second account answering a CTCP AVATAR is what the *absence* looks
/// like, and that is the case a client draws most of the time: a `404
/// not_found`, not an empty image — and a `401` with no bearer, because the
/// route is not the public `/uploads/:slug` shape.
#[tokio::test]
#[ignore = "needs a live grappa: see the file's own header"]
async fn a_peer_avatar_that_was_never_cached_is_a_404_and_wants_a_bearer() {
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

    // A slug nobody cached. The route is the network **id** on the wire; the
    // resolver takes the slug here, and the answer is the same 404 either way.
    let route = format!(
        "/networks/{network}/peer_avatar/tazzina-live-{}",
        std::process::id()
    );
    let missing = rest
        .clone()
        .with_token(login.token.clone())
        .peer_avatar(&route)
        .await;
    match missing {
        Ok(avatar) => panic!(
            "nothing was cached, yet the route answered {} bytes",
            avatar.data_b64.len()
        ),
        Err(error) => {
            let detail = error.detail();
            println!("{route}: {detail}");
            assert!(
                detail.contains("404") && detail.contains("not_found"),
                "a peer with no cached avatar is a 404 not_found: {detail}"
            );
        }
    }

    // No bearer: the route is behind the account, unlike `/uploads/:slug`.
    let anonymous = rest.peer_avatar(&route).await;
    match anonymous {
        Ok(avatar) => panic!("an anonymous read answered {} bytes", avatar.data_b64.len()),
        Err(error) => {
            let detail = error.detail();
            println!("no bearer: {detail}");
            assert!(detail.contains("401"), "the route wants a bearer: {detail}");
        }
    }
}
