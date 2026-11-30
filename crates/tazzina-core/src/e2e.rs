//! The identity half of the end-to-end encrypted queries.
//!
//! `docs/E2E_PROTOCOL.md` §1 and §3: the encodings, the device id block, the signed
//! master list, the certificate, the one-time key, and the payload text. Nothing
//! here is a session or a ratchet — that is vodozemac's, and it comes next — but
//! every one of those layers signs *these* strings, and a byte of difference is a
//! peer that refuses to talk to us with an error that says nothing.
//!
//! Why `vodozemac` and not another Ed25519: the protocol names it as the one crypto
//! both reference clients link («One Olm, not two»), and the canonical base64 it
//! produces is what a peer compares against. A key spelled differently is a
//! different key.
//!
//! The rules an **endpoint** applies are the tolerant ones (§3); grappa applies a
//! stricter set when a list is PUT, and both refusals are worth knowing: a client
//! that validated like the server would reject a list the wire accepts.

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use vodozemac::olm::{Account, OlmMessage, Session, SessionConfig};
use vodozemac::{Curve25519PublicKey, Ed25519Keypair, Ed25519PublicKey, Ed25519Signature};

/// The four devices a wire may name, and the three grappa will hold (§3:
/// `DEVICE_CAP` 3, `MAX_DEVICES` 4).
pub const DEVICE_CAP: usize = 3;
pub const MAX_DEVICES: usize = 4;

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum E2eError {
    #[error("a chave não é base64 canónico do vodozemac: {0}")]
    BadKey(String),
    #[error("a assinatura não é base64 do vodozemac: {0}")]
    BadSignature(String),
    #[error("o payload não é texto imprimível: {0:?}")]
    Unprintable(String),
    #[error("o payload não é um objeto JSON: {0}")]
    NotAnObject(String),
    #[error("a lista tem {0} chaves; o fio aceita {min} a {max}", min = 1, max = MAX_DEVICES)]
    ListSize(usize),
    #[error("as chaves da lista não estão em ordem estritamente crescente")]
    ListOrder,
    #[error("duas chaves da lista têm o mesmo `did`")]
    DuplicateDid,
    #[error("a assinatura da lista não confere com a master")]
    BadListSignature,
    #[error("a versão não é um inteiro em 1..=2^31-1")]
    BadVersion,
    #[error("o corpo Olm não abre: {0}")]
    Olm(String),
    #[error("o payload não é o JSON que devia: {0}")]
    BadPayload(String),
}

/// The `did` of a device: base64url, unpadded, of the first 8 bytes of SHA-256 over
/// the **raw 32 key bytes** (§1 — never over the key's base64 text).
pub fn did(key: &Ed25519PublicKey) -> String {
    let digest = Sha256::digest(key.as_bytes());
    URL_SAFE_NO_PAD.encode(&digest[..8])
}

/// `irc-e2e:v2:id:` + K + `:` + M — signed by the device's own Ed25519 key (§3, S1).
pub fn id_sig_text(curve: &Curve25519PublicKey, master: &Ed25519PublicKey) -> String {
    format!(
        "irc-e2e:v2:id:{}:{}",
        curve.to_base64(),
        master.to_base64()
    )
}

/// `irc-e2e:v1:otk:` + O — signed by the device key (§3, S2).
pub fn otk_sig_text(one_time: &Curve25519PublicKey) -> String {
    format!("irc-e2e:v1:otk:{}", one_time.to_base64())
}

/// `irc-e2e:v2:list:` + N + `:` + E1 `,` E2 … in **array order** (§3). This is the
/// one signature grappa itself verifies (`DeviceList.signed_string/2`), so a client
/// that gets this string wrong cannot publish a list at all.
pub fn list_sig_text(ver: u32, keys: &[Ed25519PublicKey]) -> String {
    let joined: Vec<String> = keys.iter().map(|key| key.to_base64()).collect();
    format!("irc-e2e:v2:list:{}:{}", ver, joined.join(","))
}

/// `irc-e2e:v2:dev:` + N + `:` + E — the device's certificate (§3).
pub fn cert_sig_text(ver: u32, device: &Ed25519PublicKey) -> String {
    format!("irc-e2e:v2:dev:{}:{}", ver, device.to_base64())
}

/// A device's **id block** (`{curve25519, ed25519, sig}`), where the signature is
/// S1 over the id text with the device's own key.
pub fn id_block(account: &Account, device: &Ed25519Keypair, master: &Ed25519PublicKey) -> Value {
    let keys = account.identity_keys();
    let text = id_sig_text(&keys.curve25519, master);
    json!({
        "curve25519": keys.curve25519.to_base64(),
        "ed25519": keys.ed25519.to_base64(),
        "sig": device.sign(text.as_bytes()).to_base64(),
    })
}

/// The version an endpoint reads off the wire: a JSON **number** that is an integer
/// in `1..=2^31-1`. `2.0` is 2; `true`, a string and a fraction are not a version
/// (§1, `validVer`).
pub fn valid_ver(value: &Value) -> Option<u32> {
    let number = value.as_f64()?;
    if !number.is_finite() || number.fract() != 0.0 {
        return None;
    }
    if number < 1.0 || number > 2_147_483_647.0 {
        return None;
    }
    Some(number as u32)
}

/// One accepted master list, parsed and checked by the **endpoint's** rules.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MasterList {
    pub master: Ed25519PublicKey,
    pub ver: u32,
    pub devices: Vec<Ed25519PublicKey>,
}

/// The list a master signs: `{ver, devices, sig}` with the keys as text.
pub fn sign_list(master: &Ed25519Keypair, ver: u32, devices: &[Ed25519PublicKey]) -> Value {
    let text = list_sig_text(ver, devices);
    json!({
        "ver": ver,
        "devices": devices.iter().map(Ed25519PublicKey::to_base64).collect::<Vec<_>>(),
        "sig": master.sign(text.as_bytes()).to_base64(),
    })
}

/// Read a `{master, ver, devices, sig}` answer and apply §3's endpoint rules.
///
/// The order is the strict one and it matters: canonical keys first (a key that is
/// not canonical is not a key), then the count, then the sort and the `did`
/// uniqueness, then the version, and the signature last — a list whose signature is
/// wrong is refused whatever it says, and a list that says something impossible is
/// refused without spending a verification on it.
pub fn parse_list(value: &Value) -> Result<MasterList, E2eError> {
    let master_text = value
        .get("master")
        .and_then(Value::as_str)
        .or_else(|| value.get("ed25519").and_then(Value::as_str))
        .ok_or_else(|| E2eError::BadKey("manca `master`".into()))?;
    let master = Ed25519PublicKey::from_base64(master_text)
        .map_err(|error| E2eError::BadKey(format!("{master_text}: {error}")))?;

    // A KEYS payload nests the list under `master`; a `GET …/e2e/list` answer is the
    // list itself. Both shapes reach here.
    let inner = value.get("list").unwrap_or(value);
    let ver = inner.get("ver").ok_or(E2eError::BadVersion)?;
    let ver = valid_ver(ver).ok_or(E2eError::BadVersion)?;
    let raw = inner
        .get("devices")
        .and_then(Value::as_array)
        .ok_or(E2eError::ListOrder)?;
    if raw.is_empty() || raw.len() > MAX_DEVICES {
        return Err(E2eError::ListSize(raw.len()));
    }
    let mut devices = Vec::with_capacity(raw.len());
    for entry in raw {
        let text = entry
            .as_str()
            .ok_or_else(|| E2eError::BadKey(format!("{entry}")))?;
        devices.push(
            Ed25519PublicKey::from_base64(text)
                .map_err(|error| E2eError::BadKey(format!("{text}: {error}")))?,
        );
    }
    // Strictly ascending in plain byte order, over the canonical text.
    for pair in devices.windows(2) {
        if pair[0].to_base64() >= pair[1].to_base64() {
            return Err(E2eError::ListOrder);
        }
    }
    let mut dids: Vec<String> = devices.iter().map(did).collect();
    dids.sort();
    dids.dedup();
    if dids.len() != devices.len() {
        return Err(E2eError::DuplicateDid);
    }

    let signature = inner
        .get("sig")
        .or_else(|| value.get("sig"))
        .and_then(Value::as_str)
        .ok_or_else(|| E2eError::BadSignature("manca `sig`".into()))?;
    let signature = Ed25519Signature::from_base64(signature)
        .map_err(|error| E2eError::BadSignature(error.to_string()))?;
    let text = list_sig_text(ver, &devices);
    master
        .verify(text.as_bytes(), &signature)
        .map_err(|_| E2eError::BadListSignature)?;

    Ok(MasterList {
        master,
        ver,
        devices,
    })
}

/// The payload text: compact JSON, every byte printable ASCII `0x21..=0x7E` (§1).
///
/// A payload with a space or a newline in it is not one: the wire cuts it into
/// chunks against `0x7F`-free text, and grappa refuses a chunk that is not
/// printable (`E2e.chunk?/1`). Refusing here is the same refusal one layer earlier,
/// where the caller can still fix it.
pub fn encode_payload(value: &Value) -> Result<String, E2eError> {
    if !value.is_object() {
        return Err(E2eError::NotAnObject(value.to_string()));
    }
    let text = serde_json::to_string(value)
        .map_err(|error| E2eError::NotAnObject(error.to_string()))?;
    if let Some(byte) = text.bytes().find(|byte| !(0x21..=0x7e).contains(byte)) {
        return Err(E2eError::Unprintable(format!(
            "byte {byte:#04x} in {text}"
        )));
    }
    Ok(text)
}

/// Where the CTCP frame's fixed part ends and the payload chunk begins (§1).
///
/// `\x01E2E <VERB> <msgid> <i>/<n> <from> <to> <chunk>\x01`: the framing is not ours
/// to choose, and the chunk length is whatever the rest of the line leaves.
pub fn frame_prefix(verb: &str, msgid: &str, index: usize, total: usize, from: &str, to: &str) -> String {
    format!("\u{1}E2E {verb} {msgid} {index}/{total} {from} {to} ")
}

/// The four verbs a relayed payload can carry, spelled as the wire spells them.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Verb {
    Keys,
    Pkmsg,
    Msg,
    Nack,
}

impl Verb {
    pub fn as_str(self) -> &'static str {
        match self {
            Verb::Keys => "keys",
            Verb::Pkmsg => "pkmsg",
            Verb::Msg => "msg",
            Verb::Nack => "nack",
        }
    }

    pub fn from_wire(text: &str) -> Option<Verb> {
        match text {
            "keys" => Some(Verb::Keys),
            "pkmsg" => Some(Verb::Pkmsg),
            "msg" => Some(Verb::Msg),
            "nack" => Some(Verb::Nack),
            _ => None,
        }
    }
}

/// One one-time (or fallback) key as a device publishes it: the key and the device
/// key's signature over `irc-e2e:v1:otk:` + the key.
pub fn otk_entry(device: &Ed25519Keypair, key: &Curve25519PublicKey) -> Value {
    let text = otk_sig_text(key);
    json!({
        "key": key.to_base64(),
        "sig": device.sign(text.as_bytes()).to_base64(),
    })
}

/// The bodies of a `KEYS`, read: the signed list, then one entry per listed device
/// that still had a key.
#[derive(Debug, Clone)]
pub struct KeysBundle {
    pub master: Ed25519PublicKey,
    pub list: MasterList,
    pub devices: Vec<BundleDevice>,
}

/// One device in a `KEYS`: its id block (whose `sig` is S1) and the key to open a
/// session with.
#[derive(Debug, Clone)]
pub struct BundleDevice {
    pub ed25519: Ed25519PublicKey,
    pub curve25519: Curve25519PublicKey,
    pub otk: Curve25519PublicKey,
}

/// Read the payload of a `KEYS` (§4). The list rules are applied as an endpoint
/// applies them, and every key is parsed canonically: a bundle that does not parse
/// leaves the sender unreachable rather than half-trusted.
pub fn parse_keys(payload: &str) -> Result<KeysBundle, E2eError> {
    let value: Value =
        serde_json::from_str(payload).map_err(|error| E2eError::BadPayload(error.to_string()))?;
    let master = value
        .get("master")
        .ok_or_else(|| E2eError::BadPayload("manca `master`".into()))?;
    let master_point = Ed25519PublicKey::from_base64(
        master
            .get("ed25519")
            .and_then(Value::as_str)
            .ok_or_else(|| E2eError::BadPayload("manca `master.ed25519`".into()))?,
    )
    .map_err(|error| E2eError::BadKey(error.to_string()))?;

    // `master.list` + `master.sig` is the signed list; `parse_list` takes the two
    // shapes together.
    let list_value = json!({
        "master": master_point.to_base64(),
        "list": master.get("list").cloned().unwrap_or(Value::Null),
        "sig": master.get("sig").cloned().unwrap_or(Value::Null),
    });
    let list = parse_list(&list_value)?;

    let mut devices = Vec::new();
    for entry in value
        .get("devices")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or_default()
    {
        let id = entry
            .get("id")
            .ok_or_else(|| E2eError::BadPayload("manca `devices[].id`".into()))?;
        let ed25519 = Ed25519PublicKey::from_base64(
            id.get("ed25519")
                .and_then(Value::as_str)
                .ok_or_else(|| E2eError::BadPayload("manca `id.ed25519`".into()))?,
        )
        .map_err(|error| E2eError::BadKey(error.to_string()))?;
        let curve25519 = Curve25519PublicKey::from_base64(
            id.get("curve25519")
                .and_then(Value::as_str)
                .ok_or_else(|| E2eError::BadPayload("manca `id.curve25519`".into()))?,
        )
        .map_err(|error| E2eError::BadKey(error.to_string()))?;
        let otk = Curve25519PublicKey::from_base64(
            entry
                .get("otk")
                .and_then(|otk| otk.get("key"))
                .and_then(Value::as_str)
                .ok_or_else(|| E2eError::BadPayload("manca `otk.key`".into()))?,
        )
        .map_err(|error| E2eError::BadKey(error.to_string()))?;
        devices.push(BundleDevice {
            ed25519,
            curve25519,
            otk,
        });
    }

    Ok(KeysBundle {
        master: master_point,
        list,
        devices,
    })
}

/// A sealed body, ready for a `bodies` map: the verb it must travel as, and the
/// base64 the wire carries.
pub struct Sealed {
    pub verb: Verb,
    pub body: String,
}

/// Seal a plaintext for one device, opening a **new** session from the key a `KEYS`
/// handed us.
///
/// The first message a session ever sends is a pre-key message, and that is not a
/// choice: the peer's account only learns the session from it.
pub fn seal_new(
    account: &Account,
    peer_identity: &Curve25519PublicKey,
    peer_one_time: &Curve25519PublicKey,
    plaintext: &str,
) -> Result<(Session, Sealed), E2eError> {
    let mut session = account
        .create_outbound_session(SessionConfig::version_1(), *peer_identity, *peer_one_time)
        .map_err(|error| E2eError::Olm(format!("sessão de saída: {error}")))?;
    let message = session
        .encrypt(plaintext)
        .map_err(|error| E2eError::Olm(format!("selagem: {error}")))?;
    let body = match message {
        OlmMessage::PreKey(message) => message.to_base64(),
        OlmMessage::Normal(message) => message.to_base64(),
    };
    Ok((
        session,
        Sealed {
            verb: Verb::Pkmsg,
            body,
        },
    ))
}

/// Seal on a session that already exists: a `MSG` once the peer has answered at
/// least once.
pub fn seal_on(session: &mut Session, plaintext: &str) -> Result<Sealed, E2eError> {
    let message = session
        .encrypt(plaintext)
        .map_err(|error| E2eError::Olm(format!("selagem: {error}")))?;
    let body = match message {
        OlmMessage::PreKey(message) => message.to_base64(),
        OlmMessage::Normal(message) => message.to_base64(),
    };
    Ok(Sealed {
        verb: Verb::Msg,
        body,
    })
}

/// What opening a `PKMSG` yields: the session it created, and the plaintext.
pub struct Opened {
    pub session: Session,
    pub plaintext: String,
}

/// Open the **first** body of a session: a pre-key message, which is what creates
/// the peer's side.
pub fn open_prekey(
    account: &mut Account,
    sender_identity: &Curve25519PublicKey,
    body: &str,
) -> Result<Opened, E2eError> {
    let message = vodozemac::olm::PreKeyMessage::from_base64(body)
        .map_err(|error| E2eError::Olm(format!("não é uma PKMSG: {error}")))?;
    let created = account
        .create_inbound_session(SessionConfig::version_1(), *sender_identity, &message)
        .map_err(|error| E2eError::Olm(format!("sessão de entrada: {error}")))?;
    let plaintext = String::from_utf8(created.plaintext)
        .map_err(|error| E2eError::Olm(format!("plaintext não é UTF-8: {error}")))?;
    Ok(Opened {
        session: created.session,
        plaintext,
    })
}

/// Open a `MSG` on a session both sides already hold.
pub fn open_on(session: &mut Session, body: &str) -> Result<String, E2eError> {
    let message = vodozemac::olm::Message::from_base64(body)
        .map_err(|error| E2eError::Olm(format!("não é uma MSG: {error}")))?;
    let plaintext = session
        .decrypt(&OlmMessage::Normal(message))
        .map_err(|error| E2eError::Olm(format!("abertura: {error}")))?;
    String::from_utf8(plaintext).map_err(|error| E2eError::Olm(format!("plaintext: {error}")))
}

/// The `bodies` map of a payload: one entry per recipient `did`, one to four (§4).
pub fn bodies(entries: &[(String, Sealed)]) -> Result<Value, E2eError> {
    if entries.is_empty() || entries.len() > MAX_DEVICES {
        return Err(E2eError::ListSize(entries.len()));
    }
    let mut map = serde_json::Map::new();
    for (did, sealed) in entries {
        map.insert(did.clone(), Value::String(sealed.body.clone()));
    }
    Ok(Value::Object(map))
}

/// A `PKMSG`: the sender's identity travels once, with its certificate (§4).
pub fn pkmsg(
    id: Value,
    master: &Ed25519PublicKey,
    certificate: &str,
    ver: u32,
    bodies: Value,
) -> Value {
    json!({
        "v": 2,
        "id": id,
        "master": { "ed25519": master.to_base64(), "cert": certificate, "ver": ver },
        "bodies": bodies,
    })
}

/// A `MSG`: the sender device's curve is the only identity it carries.
pub fn msg(ck: &Curve25519PublicKey, bodies: Value) -> Value {
    json!({ "v": 2, "ck": ck.to_base64(), "bodies": bodies })
}

/// A `NACK` naming the msgid a device could not read.
pub fn nack(ref_msgid: &str) -> Value {
    json!({ "v": 2, "ref": ref_msgid })
}

/// The inner message a person's line travels in (§5): compact JSON with a string `t`.
///
/// `lv` and `fb` are added by the engine and not by the caller, which is why they
/// are separate arguments: `lv` is the sender's own list version, and `fb` — the
/// binding — goes on every message that travels in a pre-key body.
pub fn inner_text(body: &str, lv: Option<u32>, fb: Option<&str>) -> Value {
    let mut inner = json!({ "t": "text", "body": body });
    if let Some(lv) = lv {
        inner["lv"] = json!(lv);
    }
    if let Some(fb) = fb {
        inner["fb"] = json!(fb);
    }
    inner
}

/// The copy one of the account's devices sends its siblings (§5, `t: copy`).
pub fn inner_copy(peer: &str, body: &str) -> Value {
    json!({ "t": "copy", "peer": peer, "body": body })
}

/// The plaintext of a body: the compact text of an inner message (§5).
///
/// **Not** `encode_payload`: the printable-ASCII rule is the *outer* payload's, the
/// text grappa cuts into chunks. The inner message travels inside an Olm body, which
/// reaches the wire as base64 — a line with a space in it is a line, and refusing it
/// here would make the client unable to say `ciao dal motore`.
pub fn sealable(inner: &Value) -> Result<String, E2eError> {
    if !inner.is_object() {
        return Err(E2eError::NotAnObject(inner.to_string()));
    }
    serde_json::to_string(inner).map_err(|error| E2eError::NotAnObject(error.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A fresh keypair. The tests are about the strings, so nothing here needs a
    /// seeded key — but a test that needs an *order* sorts the public keys, because
    /// the wire's order is by key text and not by generation.
    fn key() -> Ed25519Keypair {
        Ed25519Keypair::new()
    }

    #[test]
    fn the_id_text_is_the_documented_concatenation() {
        let account = Account::new();
        let keys = account.identity_keys();
        let master = key();
        assert_eq!(
            id_sig_text(&keys.curve25519, &master.public_key()),
            format!(
                "irc-e2e:v2:id:{}:{}",
                keys.curve25519.to_base64(),
                master.public_key().to_base64()
            )
        );
    }

    #[test]
    fn the_list_text_joins_the_keys_in_array_order() {
        let one = key().public_key();
        let two = key().public_key();
        assert_eq!(
            list_sig_text(7, &[one, two]),
            format!("irc-e2e:v2:list:7:{},{}", one.to_base64(), two.to_base64())
        );
    }

    #[test]
    fn the_certificate_text_names_the_version_and_the_device() {
        let device = key().public_key();
        assert_eq!(
            cert_sig_text(3, &device),
            format!("irc-e2e:v2:dev:3:{}", device.to_base64())
        );
    }

    #[test]
    fn a_did_is_eleven_characters_of_base64url_over_the_raw_key() {
        let device = key().public_key();
        let computed = did(&device);
        assert_eq!(computed.len(), 11);
        assert!(!computed.contains('='));
        assert!(!computed.contains('+') && !computed.contains('/'));
        // The same key always the same did, and a different key a different one.
        assert_eq!(did(&device), computed);
        assert_ne!(did(&key().public_key()), computed);
    }

    #[test]
    fn a_version_is_a_number_by_value() {
        assert_eq!(valid_ver(&json!(2)), Some(2));
        assert_eq!(valid_ver(&json!(2.0)), Some(2));
        assert_eq!(valid_ver(&json!(1.0)), Some(1));
        assert_eq!(valid_ver(&json!(true)), None);
        assert_eq!(valid_ver(&json!("2")), None);
        assert_eq!(valid_ver(&json!(1.5)), None);
        assert_eq!(valid_ver(&json!(0)), None);
        assert_eq!(valid_ver(&json!(-1)), None);
        assert_eq!(valid_ver(&json!(2_147_483_648i64)), None);
    }

    #[test]
    fn a_signed_list_round_trips_and_verifies() {
        let master = key();
        let devices = vec![key().public_key(), key().public_key()];
        let sorted = if devices[0].to_base64() < devices[1].to_base64() {
            devices
        } else {
            vec![devices[1], devices[0]]
        };
        let list = sign_list(&master, 4, &sorted);
        let wire = json!({ "master": master.public_key().to_base64(), "list": list });
        let parsed = parse_list(&wire).expect("a signed list parses");
        assert_eq!(parsed.ver, 4);
        assert_eq!(parsed.devices, sorted);
        assert_eq!(parsed.master, master.public_key());
    }

    #[test]
    fn a_list_out_of_order_is_refused_even_when_the_signature_is_good() {
        let master = key();
        let mut devices = vec![key().public_key(), key().public_key()];
        devices.sort_by_key(|key| key.to_base64());
        devices.reverse();
        let list = sign_list(&master, 1, &devices);
        let wire = json!({ "master": master.public_key().to_base64(), "list": list });
        assert_eq!(parse_list(&wire), Err(E2eError::ListOrder));
    }

    #[test]
    fn a_list_signed_by_another_master_is_refused() {
        let master = key();
        let imposter = key();
        let devices = vec![key().public_key()];
        let list = sign_list(&imposter, 1, &devices);
        let wire = json!({ "master": master.public_key().to_base64(), "list": list });
        assert_eq!(parse_list(&wire), Err(E2eError::BadListSignature));
    }

    #[test]
    fn four_keys_pass_and_five_do_not() {
        let master = key();
        let mut keys: Vec<Ed25519PublicKey> = (0..5).map(|_| key().public_key()).collect();
        keys.sort_by_key(|key| key.to_base64());
        let four = keys[..4].to_vec();
        let wire = json!({ "master": master.public_key().to_base64(), "list": sign_list(&master, 1, &four) });
        assert!(parse_list(&wire).is_ok());
        let five = keys[..5].to_vec();
        let wire = json!({ "master": master.public_key().to_base64(), "list": sign_list(&master, 1, &five) });
        assert_eq!(parse_list(&wire), Err(E2eError::ListSize(5)));
    }

    #[test]
    fn an_empty_list_is_refused() {
        let master = key();
        let wire = json!({ "master": master.public_key().to_base64(), "list": sign_list(&master, 1, &[]) });
        assert_eq!(parse_list(&wire), Err(E2eError::ListSize(0)));
    }

    #[test]
    fn a_payload_is_compact_and_printable() {
        let text = encode_payload(&json!({ "v": 2, "ref": "q83vEjRWeJA" })).expect("a payload");
        // No whitespace, every byte printable, and the same object when read back.
        // The key **order** is the sender's business: nothing signs the payload text,
        // so a receiver that insisted on one would be inventing a rule (§4: shapes
        // are checked before meaning, and unknown fields are ignored).
        assert!(!text.contains(' '));
        assert!(text.bytes().all(|byte| (0x21..=0x7e).contains(&byte)));
        let back: Value = serde_json::from_str(&text).expect("a payload parses");
        assert_eq!(back["v"], 2);
        assert_eq!(back["ref"], "q83vEjRWeJA");
    }

    #[test]
    fn a_payload_that_is_not_an_object_or_not_printable_is_refused() {
        assert!(matches!(
            encode_payload(&json!([1, 2])),
            Err(E2eError::NotAnObject(_))
        ));
        assert!(matches!(
            encode_payload(&json!({ "v": 2, "t": "due parole" })),
            Err(E2eError::Unprintable(_))
        ));
    }

    #[test]
    fn the_frame_prefix_is_the_documented_ctcp_head() {
        assert_eq!(
            frame_prefix("MSG", "q83vEjRWeJA", 2, 3, "If4x36FUomE", "*"),
            "\u{1}E2E MSG q83vEjRWeJA 2/3 If4x36FUomE * "
        );
    }


    #[test]
    fn the_published_did_vectors_hold() {
        // `CLIENT_PROTOCOL.md` §4f names two: the RFC 8032 test-1 key and one more.
        // If either disagrees, our derivation is not grappa's and no peer would ever
        // find us under the `did` we claim.
        let rfc = Ed25519PublicKey::from_base64("11qYAYKxCrfVS/7TyWQHOg7hcvPapiMlrwIaaPcHURo")
            .expect("a canonical key");
        assert_eq!(did(&rfc), "If4x36FUomE");
        let other = Ed25519PublicKey::from_base64("7l01yXGoarYtEU3nwHF01/CIo8/r8U0lJ01TnULT9IY")
            .expect("a canonical key");
        assert_eq!(did(&other), "_Uw_z3-OAsk");
    }

    #[test]
    fn a_session_seals_and_opens_and_then_carries_a_normal_message() {
        let mut bob = Account::new();
        bob.generate_one_time_keys(1);
        let bob_keys = bob.identity_keys();
        let otk = *bob
            .one_time_keys()
            .values()
            .next()
            .expect("a one-time key was generated");
        bob.mark_keys_as_published();

        let alice = Account::new();
        let inner = inner_text("ciao", Some(3), None);
        let plaintext = sealable(&inner).expect("an inner message");
        let (mut ours, sealed) = seal_new(
            &alice,
            &bob_keys.curve25519,
            &otk,
            &plaintext,
        )
        .expect("a sealed first message");
        assert_eq!(sealed.verb, Verb::Pkmsg);

        let opened = open_prekey(&mut bob, &alice.identity_keys().curve25519, &sealed.body)
            .expect("the first message opens");
        assert_eq!(opened.plaintext, plaintext);
        let mut theirs = opened.session;

        // And back: a normal message on the session both now hold.
        let reply = seal_on(&mut theirs, &sealable(&inner_text("ricevuto", None, None)).unwrap())
            .expect("a sealed reply");
        assert_eq!(reply.verb, Verb::Msg);
        let text = open_on(&mut ours, &reply.body).expect("the reply opens");
        assert!(text.contains("ricevuto"));
    }

    #[test]
    fn a_bundle_of_keys_parses_into_a_listed_device() {
        let master = key();
        let device = key();
        let account = Account::new();
        let mut peer = Account::new();
        peer.generate_one_time_keys(1);
        let otk = *peer.one_time_keys().values().next().expect("an otk");
        let block = id_block(&account, &device, &master.public_key());
        let list = sign_list(&master, 2, &[account.identity_keys().ed25519]);
        let payload = json!({
            "v": 2,
            "master": {
                "ed25519": master.public_key().to_base64(),
                "list": { "ver": 2, "devices": [account.identity_keys().ed25519.to_base64()] },
                "sig": list["sig"],
            },
            "devices": [{ "id": block, "otk": otk_entry(&device, &otk) }],
        })
        .to_string();
        let bundle = parse_keys(&payload).expect("a bundle parses");
        assert_eq!(bundle.list.ver, 2);
        assert_eq!(bundle.devices.len(), 1);
        assert_eq!(bundle.devices[0].otk, otk);
        assert_eq!(bundle.devices[0].ed25519, account.identity_keys().ed25519);
    }

    #[test]
    fn a_bundle_whose_list_signature_is_wrong_is_refused() {
        let master = key();
        let other = key();
        let device = key();
        let account = Account::new();
        let wrong = sign_list(&other, 1, &[account.identity_keys().ed25519]);
        let payload = json!({
            "v": 2,
            "master": {
                "ed25519": master.public_key().to_base64(),
                "list": { "ver": 1, "devices": [account.identity_keys().ed25519.to_base64()] },
                "sig": wrong["sig"],
            },
            "devices": [],
        })
        .to_string();
        assert_eq!(parse_keys(&payload).unwrap_err(), E2eError::BadListSignature);
        let _ = device;
    }

    #[test]
    fn bodies_are_one_to_four_entries_and_the_payloads_are_shaped_as_documented() {
        let sealed = Sealed {
            verb: Verb::Pkmsg,
            body: "corpo".into(),
        };
        assert!(bodies(&[]).is_err());
        let five: Vec<(String, Sealed)> = (0..5)
            .map(|n| (format!("d{n}"), Sealed { verb: Verb::Pkmsg, body: String::new() }))
            .collect();
        assert!(bodies(&five).is_err());
        let one = bodies(&[("did".to_string(), sealed)]).expect("one body");
        assert_eq!(one["did"], "corpo");

        let master = key();
        let ck = Account::new().identity_keys().curve25519;
        let first = pkmsg(json!({ "ed25519": "x" }), &master.public_key(), "cert", 4, one.clone());
        assert_eq!(first["v"], 2);
        assert_eq!(first["master"]["ver"], 4);
        assert_eq!(first["master"]["cert"], "cert");
        let normal = msg(&ck, one);
        assert_eq!(normal["ck"], ck.to_base64());
        assert_eq!(nack("q83vEjRWeJA")["ref"], "q83vEjRWeJA");
    }

    #[test]
    fn the_inner_message_carries_lv_and_fb_only_when_the_engine_adds_them() {
        let plain = inner_text("ciao", None, None);
        assert_eq!(plain["t"], "text");
        assert!(plain.get("lv").is_none() && plain.get("fb").is_none());
        let engine = inner_text("ciao", Some(7), Some("fb"));
        assert_eq!(engine["lv"], 7);
        assert_eq!(engine["fb"], "fb");
        let copy = inner_copy("vjt", "");
        assert_eq!(copy["t"], "copy");
        assert_eq!(copy["peer"], "vjt");
    }

    #[test]
    fn an_inner_message_may_hold_a_space_because_it_rides_inside_a_body() {
        let text = sealable(&inner_copy("vjt", "ciao dal motore")).expect("an inner message");
        assert!(text.contains("ciao dal motore"));
        // The outer payload is the one that must stay printable.
        assert!(encode_payload(&json!({ "v": 2, "t": "una riga" })).is_err());
    }

    #[test]
    fn the_verbs_are_spelled_as_the_wire_spells_them() {
        assert_eq!(Verb::Pkmsg.as_str(), "pkmsg");
        assert_eq!(Verb::from_wire("keys"), Some(Verb::Keys));
        assert_eq!(Verb::from_wire("PKMSG"), None);
        assert_eq!(Verb::from_wire("nack"), Some(Verb::Nack));
    }

    #[test]
    fn the_id_block_carries_the_two_keys_and_a_signature_by_the_device() {
        let account = Account::new();
        let device = key();
        let master = key().public_key();
        let block = id_block(&account, &device, &master);
        let keys = account.identity_keys();
        assert_eq!(block["curve25519"], keys.curve25519.to_base64());
        assert_eq!(block["ed25519"], keys.ed25519.to_base64());
        let signature = Ed25519Signature::from_base64(block["sig"].as_str().unwrap()).unwrap();
        let text = id_sig_text(&keys.curve25519, &master);
        device
            .public_key()
            .verify(text.as_bytes(), &signature)
            .expect("S1 verifies under the device key");
    }
}
