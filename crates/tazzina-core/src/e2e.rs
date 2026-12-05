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
    #[error("the key is not canonical vodozemac base64: {0}")]
    BadKey(String),
    #[error("the signature is not vodozemac base64: {0}")]
    BadSignature(String),
    #[error("the payload is not printable text: {0:?}")]
    Unprintable(String),
    #[error("the payload is not a JSON object: {0}")]
    NotAnObject(String),
    #[error("the list has {0} keys; the wire takes {min} to {max}", min = 1, max = MAX_DEVICES)]
    ListSize(usize),
    #[error("the list keys are not in strictly increasing order")]
    ListOrder,
    #[error("two keys in the list share one `did`")]
    DuplicateDid,
    #[error("the list signature does not check out against the master")]
    BadListSignature,
    #[error("the id block does not check out: the curve is not the device's")]
    BadIdSignature,
    #[error("the certificate does not check out: the device is not this master's")]
    BadCert,
    #[error("the one-time key signature does not check out")]
    BadOtk,
    #[error("the master's signed list does not name this device: {0}")]
    UnlistedDevice(String),
    #[error("two `devices` entries name the same key: {0}")]
    RepeatedDevice(String),
    #[error("the version is not an integer in 1..=2^31-1")]
    BadVersion,
    #[error("the Olm body does not open: {0}")]
    Olm(String),
    #[error("the payload is not the JSON it should be: {0}")]
    BadPayload(String),
    #[error("a payload of {0} bytes does not fit {1} bytes of per-line budget")]
    TooLong(usize, usize),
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

/// A device's **id block** (`{curve25519, ed25519, sig}`), where the signature is S1
/// over the id text with the device's own key.
///
/// The device **is** the Olm account: its `ed25519` identity is the one that signs S1
/// and every one-time key, and the `did` grappa derives comes from it. A client that
/// kept a second Ed25519 keypair for this would publish a block nothing can verify —
/// the reference client builds the block out of `session.account`, and so does this.
pub fn id_block(account: &Account, master: &Ed25519PublicKey) -> Value {
    let keys = account.identity_keys();
    let text = id_sig_text(&keys.curve25519, master);
    json!({
        "curve25519": keys.curve25519.to_base64(),
        "ed25519": keys.ed25519.to_base64(),
        "sig": account.sign(text.as_bytes()).to_base64(),
    })
}

/// The signature a peer published, decoded — the one gate every verification below
/// opens with, so that a body of mangled base64 is one error and not three.
fn signature(text: &str) -> Result<Ed25519Signature, E2eError> {
    Ed25519Signature::from_base64(text)
        .map_err(|error| E2eError::BadSignature(format!("{text}: {error}")))
}

/// Check a device's **id block** against the master it claims (§3, S1).
///
/// This is the link a decryption cannot be allowed to skip: the body was sealed to a
/// curve25519 key, and the only thing that says that curve belongs to the device the
/// certificate names is this signature. Without it a peer can hand out any curve it
/// likes under someone else's master.
pub fn verify_id(
    curve: &Curve25519PublicKey,
    device: &Ed25519PublicKey,
    master: &Ed25519PublicKey,
    sig: &str,
) -> Result<(), E2eError> {
    let text = id_sig_text(curve, master);
    device
        .verify(text.as_bytes(), &signature(sig)?)
        .map_err(|_| E2eError::BadIdSignature)
}

/// Check the master's **certificate** for a device (§3).
///
/// A device nobody certified is a stranger, whatever it signs: the master is the peer
/// (`Pins`), and this is how the peer vouches for one of its three devices at a
/// version — the version is what `standing` compares against the list we stored.
pub fn verify_cert(
    master: &Ed25519PublicKey,
    ver: u32,
    device: &Ed25519PublicKey,
    cert: &str,
) -> Result<(), E2eError> {
    let text = cert_sig_text(ver, device);
    master
        .verify(text.as_bytes(), &signature(cert)?)
        .map_err(|_| E2eError::BadCert)
}

/// Check a **one-time key** against the signature its device published with it (§3,
/// S2).
///
/// A `KEYS` carries keys and signatures in the same map, and a key with no signature
/// — or with one made by another device — is a key that could have come from anywhere:
/// sealing to it would put the message where the peer cannot read it, and where
/// somebody else can.
pub fn verify_otk(
    device: &Ed25519PublicKey,
    one_time: &Curve25519PublicKey,
    sig: &str,
) -> Result<(), E2eError> {
    let text = otk_sig_text(one_time);
    device
        .verify(text.as_bytes(), &signature(sig)?)
        .map_err(|_| E2eError::BadOtk)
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
    // Upper case on the wire, lower case in every JSON event (§2): the frame is
    // CTCP, the events are ours.
    format!(
        "\u{1}E2E {} {msgid} {index}/{total} {from} {to} ",
        verb.to_ascii_uppercase()
    )
}

/// The most fragments a payload may take, and the most bytes it may hold (§2,
/// `E2e.max_fragments/0` and `E2e.max_payload_bytes/0`).
pub const MAX_FRAGMENTS: usize = 64;
pub const MAX_PAYLOAD_BYTES: usize = 32 * 1024;

/// The bytes a line spends before its chunk: `\x01E2E VERB msgid i/n from to `
/// plus the closing `\x01`.
///
/// `n/n` widens with the digits of `n` and not of `i`, because `i <= n`: a line count
/// that grows from 9 to 10 takes a byte from every chunk, and the arithmetic has to
/// see that before it cuts.
pub fn frame_head_len(verb: &str, msgid: &str, total: usize, from: &str, to: &str) -> usize {
    let digits = total.to_string().len();
    1 + 3
        + 1
        + verb.len()
        + 1
        + msgid.len()
        + 1
        + (digits * 2 + 1)
        + 1
        + from.len()
        + 1
        + to.len()
        + 1
        + 1
}

/// How many lines a payload needs on a network whose line budget is `budget` bytes —
/// the smallest `n` in `1..=64` whose `n` lines of room cover it (§2).
///
/// `None` is a refusal, and it is the same refusal the send door answers with a
/// `413`: a message that does not fit in 64 lines does not go.
pub fn lines_needed(
    payload_len: usize,
    budget: usize,
    verb: &str,
    msgid: &str,
    from: &str,
    to: &str,
) -> Option<usize> {
    if payload_len == 0 || payload_len > MAX_PAYLOAD_BYTES {
        return None;
    }
    for total in 1..=MAX_FRAGMENTS {
        let head = frame_head_len(verb, msgid, total, from, to);
        if head >= budget {
            return None;
        }
        if total * (budget - head) >= payload_len {
            return Some(total);
        }
    }
    None
}

/// Cut a payload into the frames the wire carries: exactly `n` lines, `i` from 1.
///
/// Only a **peer on raw IRC** needs this — grappa cuts and joins on its own, and an
/// endpoint hands it one payload (`CLIENT_PROTOCOL.md` §4f). It is here because the
/// arithmetic is the contract: a client that predicts the wrong `n` refuses a message
/// the server would have carried, or sends one it will not.
pub fn fragment(
    payload: &str,
    verb: &str,
    msgid: &str,
    from: &str,
    to: &str,
    budget: usize,
) -> Result<Vec<String>, E2eError> {
    let mut total = lines_needed(payload.len(), budget, verb, msgid, from, to)
        .ok_or(E2eError::TooLong(payload.len(), budget))?;
    let mut chunks = cut(payload, budget, verb, msgid, from, to, total);
    // A cut taken on a character boundary carries a byte or two fewer than `room`, so the
    // predicted count can be one short. The room also depends on the digits of the count,
    // which is why the second pass uses the real one. One recomputation settles it: the
    // width of `total` cannot grow again by a digit.
    if chunks.len() > total {
        total = chunks.len();
        chunks = cut(payload, budget, verb, msgid, from, to, total);
    }
    let mut lines = Vec::with_capacity(total);
    for (index, chunk) in chunks.into_iter().enumerate() {
        // The frame is head + chunk + closing `\x01`, assembled once: the head already
        // ends with the space the chunk follows.
        lines.push(format!(
            "{}{}\u{1}",
            frame_prefix(verb, msgid, index + 1, total, from, to),
            chunk
        ));
    }
    Ok(lines)
}

/// The payload cut into the chunks `total` frames carry, each cut on a **character**
/// boundary.
///
/// The budget is bytes (that is what the wire measures) and a cut in the middle of a
/// multi-byte character is not a string: `&payload[start..end]` there panics, which is the
/// one way a message in Italian could take the client down. `compose.rs` and `mirc.rs`
/// walk `char`s for the same reason.
fn cut<'a>(
    payload: &'a str,
    budget: usize,
    verb: &str,
    msgid: &str,
    from: &str,
    to: &str,
    total: usize,
) -> Vec<&'a str> {
    let head = frame_head_len(verb, msgid, total, from, to);
    let room = budget.saturating_sub(head).max(1);
    let mut chunks: Vec<&str> = Vec::new();
    let mut start = 0usize;
    while start < payload.len() {
        let mut end = (start + room).min(payload.len());
        while end > start && !payload.is_char_boundary(end) {
            end -= 1;
        }
        if end == start {
            // A room narrower than one character still carries one: the frame is over
            // budget and the server says so, but a chunk that cannot be cut is not a line
            // this function may hang on.
            let mut chars = payload[start..].chars();
            end = chars.next().map(|one| start + one.len_utf8()).unwrap_or(payload.len());
        }
        chunks.push(&payload[start..end]);
        start = end;
    }
    chunks
}

/// One frame, read: the seven fields and nothing else.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Frame {
    pub verb: String,
    pub msgid: String,
    pub index: usize,
    pub total: usize,
    pub from: String,
    pub to: String,
    pub chunk: String,
}

/// Read a CTCP `E2E` line, or `None` when it is not one.
///
/// The closing `\x01` is optional on receipt, as for every CTCP frame, and the verb
/// arrives upper case and leaves lower case: the JSON events spell it that way.
pub fn parse_frame(line: &str) -> Option<Frame> {
    let body = line.strip_prefix('\u{1}')?;
    let body = body.strip_suffix('\u{1}').unwrap_or(body);
    let mut fields = body.split(' ');
    let tag = fields.next()?;
    if tag != "E2E" {
        return None;
    }
    let verb = fields.next()?.to_ascii_lowercase();
    let msgid = fields.next()?.to_string();
    let counter = fields.next()?;
    let (index, total) = counter.split_once('/')?;
    let index: usize = index.parse().ok()?;
    let total: usize = total.parse().ok()?;
    let from = fields.next()?.to_string();
    let to = fields.next()?.to_string();
    let chunk = fields.next()?.to_string();
    // Exactly seven fields: a chunk holds no space, and a payload holds none at all
    // (§2), so an eighth field means this was never one of ours.
    if fields.next().is_some() {
        return None;
    }
    if index < 1 || index > total || total > MAX_FRAGMENTS || chunk.is_empty() {
        return None;
    }
    Some(Frame {
        verb,
        msgid,
        index,
        total,
        from,
        to,
        chunk,
    })
}

/// The reassembly of one message: the chunks a peer sent, gathered until whole.
///
/// Keyed by the **from** and the `msgid` together, because two peers can repeat a
/// msgid: grappa takes 8 random bytes, and a client that trusted the msgid alone
/// would splice two conversations into one.
#[derive(Debug, Default)]
pub struct Reassembly {
    parts: std::collections::HashMap<(String, String), Vec<Option<String>>>,
}

impl Reassembly {
    pub fn new() -> Self {
        Self::default()
    }

    /// Add one frame; `Some(payload)` when it completes the message.
    ///
    /// A frame that repeats a chunk, or names a different `total` from the one held,
    /// drops that message rather than guessing: half a payload reassembled is worse
    /// than none, because the half that parses reads as a shorter message.
    pub fn push(&mut self, frame: &Frame) -> Option<String> {
        let key = (frame.from.clone(), frame.msgid.clone());
        let slots = self
            .parts
            .entry(key.clone())
            .or_insert_with(|| vec![None; frame.total]);
        if slots.len() != frame.total {
            self.parts.remove(&key);
            return None;
        }
        let slot = slots.get_mut(frame.index - 1)?;
        if slot.is_some() {
            self.parts.remove(&key);
            return None;
        }
        *slot = Some(frame.chunk.clone());
        if slots.iter().any(Option::is_none) {
            return None;
        }
        let whole = slots
            .iter()
            .map(|chunk| chunk.clone().unwrap_or_default())
            .collect::<String>();
        self.parts.remove(&key);
        Some(whole)
    }
}

/// The verbs a relayed payload can carry, spelled as the wire spells them.
///
/// `keyreq` is the odd one: it is **ours** to send and never arrives, because grappa
/// answers it itself (`KEYREQ is never delivered`). `keys` is the answer, and it is
/// the server's alone: `POST …/e2e/messages` with `verb: "keys"` is `400`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Verb {
    Keyreq,
    Keys,
    Pkmsg,
    Msg,
    Nack,
}

impl serde::Serialize for Verb {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        // On the wire a verb *is* its text; a serialised enum would make the shell
        // translate `Pkmsg` back into `pkmsg`, which is one place to get it wrong.
        serializer.serialize_str(self.as_str())
    }
}

impl Verb {
    pub fn as_str(self) -> &'static str {
        match self {
            Verb::Keyreq => "keyreq",
            Verb::Keys => "keys",
            Verb::Pkmsg => "pkmsg",
            Verb::Msg => "msg",
            Verb::Nack => "nack",
        }
    }

    pub fn from_wire(text: &str) -> Option<Verb> {
        match text {
            "keyreq" => Some(Verb::Keyreq),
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
pub fn otk_entry(account: &Account, key: &Curve25519PublicKey) -> Value {
    let text = otk_sig_text(key);
    json!({
        "key": key.to_base64(),
        "sig": account.sign(text.as_bytes()).to_base64(),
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
/// session with, with the signature that key was published under (S2).
///
/// The two signatures travel with the keys because a key without them is a key from
/// anywhere: `KeysBundle::trust` is what turns «this parses» into «this is the peer's».
#[derive(Debug, Clone)]
pub struct BundleDevice {
    pub ed25519: Ed25519PublicKey,
    pub curve25519: Curve25519PublicKey,
    pub otk: Curve25519PublicKey,
    pub sig: String,
    pub otk_sig: String,
}

impl KeysBundle {
    /// Check every signature a `KEYS` carries — S1 for each device's curve under the
    /// master, S2 for each one-time key under its device — **and** that the master's
    /// signed list names the device at all.
    ///
    /// The list check is the one that cannot be skipped. S1 is signed by the device it
    /// names (`irc-e2e:v2:id:<curve>:<master>`), so a block that verifies says «this key
    /// claims that master» and nothing more: anybody can mint one. Only
    /// `list.devices`, signed by the master, says «the master vouched for this key», and
    /// `standing` is the one rule that turns the two facts into a verdict. A key set
    /// carries no certificate — a device added elsewhere reaches us as a pre-key message
    /// with one, not as a bundle — so `cert_ver` is `None` here and the list decides
    /// alone.
    pub fn trust(&self) -> Result<(), E2eError> {
        let mut seen = std::collections::HashSet::new();
        for device in &self.devices {
            let key = device.ed25519.to_base64();
            let listed = self.list.devices.contains(&device.ed25519);
            if standing(listed, false, None, self.list.ver) != Standing::Trusted {
                return Err(E2eError::UnlistedDevice(key));
            }
            // One device is one entry: a repeat would count twice against the four the
            // wire takes and collapse to one `did` in `bodies`.
            if !seen.insert(key.clone()) {
                return Err(E2eError::RepeatedDevice(key));
            }
            verify_id(
                &device.curve25519,
                &device.ed25519,
                &self.master,
                &device.sig,
            )?;
            verify_otk(&device.ed25519, &device.otk, &device.otk_sig)?;
        }
        Ok(())
    }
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
        let sig = id
            .get("sig")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string();
        let otk_sig = entry
            .get("otk")
            .and_then(|otk| otk.get("sig"))
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string();
        devices.push(BundleDevice {
            ed25519,
            curve25519,
            otk,
            sig,
            otk_sig,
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
    // Read before the message is consumed, and read off the message rather than
    // assumed: a fresh session's first body is a pre-key one by construction, but the
    // label must follow the bytes, not this comment.
    let verb = verb_of(&message);
    let body = match message {
        OlmMessage::PreKey(message) => message.to_base64(),
        OlmMessage::Normal(message) => message.to_base64(),
    };
    Ok((session, Sealed { verb, body }))
}

/// The verb a body must travel as, taken from the message itself.
///
/// A session that has not received anything yet produces a **pre-key** message even
/// when it is the sender's third line, and a pre-key body labelled `msg` is a body the
/// peer cannot open: this is the one place the verb is not a choice.
fn verb_of(message: &OlmMessage) -> Verb {
    match message {
        OlmMessage::PreKey(_) => Verb::Pkmsg,
        OlmMessage::Normal(_) => Verb::Msg,
    }
}

/// Seal on a session that already exists: a `MSG` once the peer has answered at
/// least once.
pub fn seal_on(session: &mut Session, plaintext: &str) -> Result<Sealed, E2eError> {
    let message = session
        .encrypt(plaintext)
        .map_err(|error| E2eError::Olm(format!("selagem: {error}")))?;
    let verb = verb_of(&message);
    let body = match message {
        OlmMessage::PreKey(message) => message.to_base64(),
        OlmMessage::Normal(message) => message.to_base64(),
    };
    Ok(Sealed { verb, body })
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
        .map_err(|error| E2eError::Olm(format!("not a PKMSG: {error}")))?;
    let created = account
        .create_inbound_session(SessionConfig::version_1(), *sender_identity, &message)
        .map_err(|error| E2eError::Olm(format!("sessão de entrada: {error}")))?;
    let plaintext = String::from_utf8(created.plaintext)
        .map_err(|error| E2eError::Olm(format!("plaintext is not UTF-8: {error}")))?;
    Ok(Opened {
        session: created.session,
        plaintext,
    })
}

/// The session id a pre-key body belongs to, read without opening it.
///
/// Delivery is at-least-once, and `create_inbound_session` **consumes** a one-time key:
/// a duplicate that went down the creating path would fail with an unknown one-time
/// key and lose the message, so the id is how a client recognises its own earlier
/// work before it costs anything.
pub fn prekey_session_id(body: &str) -> Result<String, E2eError> {
    let message = vodozemac::olm::PreKeyMessage::from_base64(body)
        .map_err(|error| E2eError::Olm(format!("not a PKMSG: {error}")))?;
    Ok(message.session_id())
}

/// Open a **repeated** pre-key body on the session it created the first time.
pub fn open_again(session: &mut Session, body: &str) -> Result<String, E2eError> {
    let message = vodozemac::olm::PreKeyMessage::from_base64(body)
        .map_err(|error| E2eError::Olm(format!("not a PKMSG: {error}")))?;
    let plaintext = session
        .decrypt(&OlmMessage::PreKey(message))
        .map_err(|error| E2eError::Olm(format!("opening a repeated pre-key body: {error}")))?;
    String::from_utf8(plaintext).map_err(|error| E2eError::Olm(format!("plaintext: {error}")))
}

/// Open a `MSG` on a session both sides already hold.
pub fn open_on(session: &mut Session, body: &str) -> Result<String, E2eError> {
    let message = vodozemac::olm::Message::from_base64(body)
        .map_err(|error| E2eError::Olm(format!("not a MSG: {error}")))?;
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

/// The fold the wire compares nicks by: ASCII `A`–`Z` become lower case, and nothing
/// else changes (`Identifier.canonical_target/1`, CASEMAPPING=ascii). `[` and `]` stay
/// themselves, which is the one place this differs from a Lithuanian fold.
pub fn fold_nick(nick: &str) -> String {
    nick.chars()
        .map(|c| {
            if c.is_ascii_uppercase() {
                c.to_ascii_lowercase()
            } else {
                c
            }
        })
        .collect()
}

/// What we know about one peer: the master it was pinned to, and whether the user has
/// verified that master out of band (§7).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Pin {
    pub master: String,
    pub verified: bool,
}

/// The verdict of offering a master for a nick.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PinCheck {
    /// Nothing was pinned for this nick: it is pinned now, unverified unless that same
    /// master was already verified under another nick — verification belongs to the
    /// master, not to the nick.
    First,
    /// The same master as the one pinned: carry on.
    Same,
    /// A **different** master for a pinned nick: the key alarm. The message is
    /// dropped, and only the user re-pins by hand.
    Alarm { pinned: String },
}

/// The pins, by folded nick. A peer is its master key, never its nick (§7).
#[derive(Debug, Default)]
pub struct Pins {
    by_nick: std::collections::HashMap<String, Pin>,
    verified: std::collections::HashSet<String>,
}

impl Pins {
    pub fn new() -> Self {
        Self::default()
    }

    /// Offer the master a message or a `KEYS` arrived under.
    ///
    /// Our **own** master is refused before this is asked: a peer's message vouched
    /// for by us is either a replay of something we sent or an impostor, and neither
    /// is a person to talk to.
    pub fn check(&mut self, nick: &str, master: &Ed25519PublicKey) -> PinCheck {
        let folded = fold_nick(nick);
        let wanted = master.to_base64();
        match self.by_nick.get(&folded) {
            Some(pin) if pin.master == wanted => PinCheck::Same,
            Some(pin) => PinCheck::Alarm {
                pinned: pin.master.clone(),
            },
            None => {
                let verified = self.verified.contains(&wanted);
                self.by_nick.insert(
                    folded,
                    Pin {
                        master: wanted,
                        verified,
                    },
                );
                PinCheck::First
            }
        }
    }

    /// The user verified a peer out of band (a SAS): the master is marked, and stays
    /// verified under every nick that holds it.
    pub fn verify(&mut self, nick: &str) {
        let folded = fold_nick(nick);
        if let Some(pin) = self.by_nick.get_mut(&folded) {
            pin.verified = true;
            self.verified.insert(pin.master.clone());
        }
    }

    /// The user re-pinned a nick by hand over an alarm: the new master replaces the
    /// old, and it starts **unverified** — a manual re-pin is not a verification.
    pub fn pin_by_hand(&mut self, nick: &str, master: &Ed25519PublicKey) {
        let folded = fold_nick(nick);
        let wanted = master.to_base64();
        let verified = self.verified.contains(&wanted);
        self.by_nick.insert(
            folded,
            Pin {
                master: wanted,
                verified,
            },
        );
    }

    pub fn get(&self, nick: &str) -> Option<&Pin> {
        self.by_nick.get(&fold_nick(nick))
    }

    /// Drop the pin for a nick, answering the one that was there.
    ///
    /// The two exits an alarm cannot otherwise give: a pin to the wrong master, and a
    /// peer that is gone. It forgets the **nick** and never the verification — a master
    /// the user checked out of band stays known under every other nick that holds it, so
    /// the next `check` for it is still `First` **and verified**, the same rule `verify`
    /// and `pin_by_hand` follow. `None` means there was nothing to forget, which the
    /// door answers as a `404` rather than as a silent success.
    pub fn forget(&mut self, nick: &str) -> Option<Pin> {
        self.by_nick.remove(&fold_nick(nick))
    }

    /// Every pin, by folded nick — what a store writes and a settings pane lists.
    pub fn entries(&self) -> impl Iterator<Item = (&str, &Pin)> {
        self.by_nick
            .iter()
            .map(|(nick, pin)| (nick.as_str(), pin))
    }

    /// Put back a pin read from the disk. A verified pin also marks its master, the
    /// way `verify` does: verification belongs to the master, not to the nick, so it
    /// has to come back under every nick that holds the same one.
    pub fn restore(&mut self, nick: &str, pin: Pin) {
        if pin.verified {
            self.verified.insert(pin.master.clone());
        }
        self.by_nick.insert(fold_nick(nick), pin);
    }
}

/// How far a device can be trusted, by the rules of §7.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Standing {
    /// The stored list names it, or its certificate verifies under the pinned master
    /// with a version **above** the stored list's.
    Trusted,
    /// Its certificate is for a version at or below the stored list's, and the list
    /// does not name it: the device was added elsewhere and we have not caught up.
    Stale,
    /// A list we accepted dropped it. Only a newer accepted list naming it again
    /// clears that.
    Revoked,
    /// Neither listed nor certified: a device that claims to be someone's, with
    /// nothing vouching for it.
    Untrusted,
}

/// A device's standing, from the three facts that decide it.
pub fn standing(listed: bool, revoked: bool, cert_ver: Option<u32>, stored_ver: u32) -> Standing {
    if listed && !revoked {
        return Standing::Trusted;
    }
    if revoked {
        return Standing::Revoked;
    }
    match cert_ver {
        Some(ver) if ver > stored_ver => Standing::Trusted,
        Some(_) => Standing::Stale,
        None => Standing::Untrusted,
    }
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
    fn the_line_arithmetic_is_the_one_pinned_in_the_document() {
        // §2, `lines_needed.json`: budget 384, an 11-byte msgid, a MSG from one did to
        // another gives 334 bytes a line up to 9/9 and 332 from 10/10, so 64 lines
        // hold 21,248 bytes and one byte more is refused.
        let (budget, msgid, from, to) = (384usize, "q83vEjRWeJA", "If4x36FUomE", "_Uw_z3-OAsk");
        assert_eq!(frame_head_len("msg", msgid, 9, from, to), 50);
        assert_eq!(frame_head_len("msg", msgid, 10, from, to), 52);
        assert_eq!(budget - frame_head_len("msg", msgid, 9, from, to), 334);
        assert_eq!(budget - frame_head_len("msg", msgid, 10, from, to), 332);
        assert_eq!(lines_needed(334, budget, "msg", msgid, from, to), Some(1));
        assert_eq!(lines_needed(335, budget, "msg", msgid, from, to), Some(2));
        assert_eq!(lines_needed(332 * 64, budget, "msg", msgid, from, to), Some(64));
        assert_eq!(lines_needed(332 * 64 + 1, budget, "msg", msgid, from, to), None);
        assert_eq!(lines_needed(0, budget, "msg", msgid, from, to), None);
        // More than 32 KiB is refused before the lines are even counted.
        assert_eq!(
            lines_needed(MAX_PAYLOAD_BYTES + 1, 4096, "msg", msgid, from, to),
            None
        );
    }

    #[test]
    fn a_payload_is_cut_into_frames_that_read_back_whole() {
        let payload = "{\"v\":2,\"ref\":\"q83vEjRWeJA\"}";
        let lines = fragment(payload, "msg", "q83vEjRWeJA", "If4x36FUomE", "*", 60)
            .expect("a payload that fits");
        assert!(lines.len() > 1, "60 bytes of budget need more than one line");
        let mut reassembly = Reassembly::new();
        let mut whole = None;
        for line in &lines {
            assert!(line.starts_with('\u{1}') && line.ends_with('\u{1}'));
            let frame = parse_frame(line).expect("a frame we cut is a frame we read");
            assert_eq!(frame.verb, "msg");
            whole = reassembly.push(&frame).or(whole);
        }
        assert_eq!(whole.as_deref(), Some(payload));
    }

    /// A message in Italian is multi-byte and the wire's budget is bytes: a cut inside a
    /// character used to panic, and a chunk trimmed back to a boundary must still carry
    /// **all** of the payload, in as many frames as it really takes.
    #[test]
    fn a_cut_inside_a_multi_byte_character_is_taken_on_a_boundary() {
        let payload = "aaaàèè";
        let lines =
            fragment(payload, "msg", "q83vEjRWeJA", "didA", "didB", 40).expect("a payload");
        let mut reassembly = Reassembly::new();
        let mut whole = None;
        for (index, line) in lines.iter().enumerate() {
            assert!(line.len() <= 40, "a frame over budget: {line:?}");
            let frame = parse_frame(line).expect("a frame");
            assert_eq!(frame.index, index + 1);
            assert_eq!(frame.total, lines.len());
            whole = reassembly.push(&frame).or(whole);
        }
        assert_eq!(whole.as_deref(), Some(payload));
    }

    #[test]
    fn frames_arriving_out_of_order_still_assemble() {
        let payload = "0123456789abcdef";
        let lines = fragment(payload, "pkmsg", "q83vEjRWeJA", "didA", "didB", 40)
            .expect("a payload that fits");
        let mut frames: Vec<Frame> = lines.iter().filter_map(|line| parse_frame(line)).collect();
        frames.reverse();
        let mut reassembly = Reassembly::new();
        let mut whole = None;
        for frame in &frames {
            whole = reassembly.push(frame).or(whole);
        }
        assert_eq!(whole.as_deref(), Some(payload));
    }

    #[test]
    fn a_repeated_chunk_or_a_changed_total_drops_the_message() {
        let lines = fragment("0123456789abcdef", "msg", "q83vEjRWeJA", "didA", "didB", 40)
            .expect("a payload that fits");
        let frames: Vec<Frame> = lines.iter().filter_map(|line| parse_frame(line)).collect();
        assert!(frames.len() > 1);

        // The same chunk twice: half a payload must never read as a shorter message.
        let mut reassembly = Reassembly::new();
        assert_eq!(reassembly.push(&frames[0]), None);
        assert_eq!(reassembly.push(&frames[0]), None);
        // And after that the message is gone, not half-held.
        let mut whole = None;
        for frame in frames.iter().skip(1) {
            whole = reassembly.push(frame).or(whole);
        }
        assert_eq!(whole, None);
    }

    #[test]
    fn a_line_that_is_not_one_of_ours_is_not_a_frame() {
        assert_eq!(parse_frame("ciao"), None);
        assert_eq!(parse_frame("\u{1}ACTION salta\u{1}"), None);
        // A v1 line has no addresses.
        assert_eq!(parse_frame("\u{1}E2E MSG q83vEjRWeJA 1/1 corpo\u{1}"), None);
        // Eight fields: a chunk never holds a space.
        assert_eq!(
            parse_frame("\u{1}E2E MSG q83vEjRWeJA 1/1 didA didB due parole\u{1}"),
            None
        );
        // i and n out of range, and 65 fragments.
        assert_eq!(parse_frame("\u{1}E2E MSG q83vEjRWeJA 0/1 didA didB x\u{1}"), None);
        assert_eq!(parse_frame("\u{1}E2E MSG q83vEjRWeJA 2/1 didA didB x\u{1}"), None);
        assert_eq!(parse_frame("\u{1}E2E MSG q83vEjRWeJA 1/65 didA didB x\u{1}"), None);
        // The closing \x01 is optional on receipt.
        assert!(parse_frame("\u{1}E2E MSG q83vEjRWeJA 1/1 didA didB corpo").is_some());
    }

    #[test]
    fn the_nick_fold_touches_ascii_letters_and_nothing_else() {
        assert_eq!(fold_nick("NiCk[]\\~"), "nick[]\\~");
        assert_eq!(fold_nick("ÀÈ"), "ÀÈ");
    }

    #[test]
    fn the_first_master_for_a_nick_is_pinned_and_a_different_one_raises_the_alarm() {
        let first = key();
        let second = key();
        let mut pins = Pins::new();
        assert_eq!(pins.check("Vjt", &first.public_key()), PinCheck::First);
        assert_eq!(pins.check("vjt", &first.public_key()), PinCheck::Same);
        assert_eq!(
            pins.check("vjt", &second.public_key()),
            PinCheck::Alarm {
                pinned: first.public_key().to_base64()
            }
        );
        // The alarm did not silently re-pin.
        assert_eq!(
            pins.get("VJT").map(|pin| pin.master.clone()),
            Some(first.public_key().to_base64())
        );
        // By hand, over the alarm: the new master, unverified.
        pins.pin_by_hand("vjt", &second.public_key());
        let pin = pins.get("vjt").expect("a pin");
        assert_eq!(pin.master, second.public_key().to_base64());
        assert!(!pin.verified);
    }

    #[test]
    fn verification_belongs_to_the_master_not_to_the_nick() {
        let master = key();
        let mut pins = Pins::new();
        pins.check("vjt", &master.public_key());
        pins.verify("vjt");
        assert!(pins.get("vjt").expect("a pin").verified);
        // The same master under another nick arrives already verified.
        pins.check("vjt-claude", &master.public_key());
        assert!(pins.get("vjt-claude").expect("a pin").verified);
    }

    /// Forgetting is the exit a pin to the wrong master needs, and it must not take the
    /// user's out-of-band verification with it: verification belongs to the master, and a
    /// sibling nick that holds the same one is still verified after the pin is gone.
    #[test]
    fn forgetting_a_pin_keeps_the_masters_verification() {
        let master = key();
        let other = key();
        let mut pins = Pins::new();
        pins.check("vjt", &master.public_key());
        pins.verify("vjt");
        assert!(pins.forget("VJT").is_some(), "the fold decides which pin");
        assert!(pins.get("vjt").is_none());
        // Nothing to forget is not a failure that invents a pin.
        assert!(pins.forget("vjt").is_none());
        // The master was verified out of band; the nickname was not the verification.
        assert_eq!(pins.check("vjt-claude", &master.public_key()), PinCheck::First);
        assert!(pins.get("vjt-claude").expect("a pin").verified);
        // And a master nobody verified comes back unverified, as it went in.
        pins.check("altro", &other.public_key());
        assert!(!pins.get("altro").expect("a pin").verified);
    }

    #[test]
    fn a_devices_standing_follows_the_three_facts_that_decide_it() {
        assert_eq!(standing(true, false, None, 3), Standing::Trusted);
        assert_eq!(standing(true, false, Some(2), 3), Standing::Trusted);
        assert_eq!(standing(false, false, Some(4), 3), Standing::Trusted);
        assert_eq!(standing(false, false, Some(3), 3), Standing::Stale);
        assert_eq!(standing(false, true, Some(9), 3), Standing::Revoked);
        assert_eq!(standing(false, false, None, 3), Standing::Untrusted);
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
        let account = Account::new();
        let mut peer = Account::new();
        peer.generate_one_time_keys(1);
        let otk = *peer.one_time_keys().values().next().expect("an otk");
        let block = id_block(&account, &master.public_key());
        let list = sign_list(&master, 2, &[account.identity_keys().ed25519]);
        let payload = json!({
            "v": 2,
            "master": {
                "ed25519": master.public_key().to_base64(),
                "list": { "ver": 2, "devices": [account.identity_keys().ed25519.to_base64()] },
                "sig": list["sig"],
            },
            "devices": [{ "id": block, "otk": otk_entry(&account, &otk) }],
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

    /// One `devices[]` entry as a `KEYS` carries it: the id block (S1) and a key with
    /// its signature (S2). Both signatures are made by **the device itself**, which is
    /// why a block that verifies only ever says «this key claims that master».
    fn device_entry(account: &Account, master: &Ed25519PublicKey) -> Value {
        let otk = account.identity_keys().curve25519;
        json!({ "id": id_block(account, master), "otk": otk_entry(account, &otk) })
    }

    /// A bundle is sealed to only through `trust`, and `trust` is asked the one question
    /// a key set cannot answer for itself: does the master's **signed list** name this
    /// device? S1 is signed by the device, so a stranger can mint a block naming any
    /// master in the world, and the list is the only thing that says the master agreed.
    #[test]
    fn a_bundle_naming_a_device_the_signed_list_does_not_name_is_refused() {
        let master = key();
        let listed = Account::new();
        let stranger = Account::new();
        let devices = [listed.identity_keys().ed25519.to_base64()];
        let list = sign_list(&master, 3, &[listed.identity_keys().ed25519]);
        let payload = json!({
            "v": 2,
            "master": {
                "ed25519": master.public_key().to_base64(),
                "list": { "ver": 3, "devices": devices },
                "sig": list["sig"],
            },
            "devices": [
                device_entry(&listed, &master.public_key()),
                device_entry(&stranger, &master.public_key()),
            ],
        })
        .to_string();
        let bundle = parse_keys(&payload).expect("a bundle parses");
        // Both entries check out token by token, and that is exactly the trap: the
        // stranger's S1 and S2 are its own.
        assert_eq!(
            bundle.trust(),
            Err(E2eError::UnlistedDevice(
                stranger.identity_keys().ed25519.to_base64()
            )),
            "a key the signed list does not name must not be sealed to"
        );
    }

    /// One device listed twice is one `did` twice in a `bodies` map, and the map is what
    /// the wire takes: four entries or fewer. A bundle that repeats one is refused rather
    /// than counted twice and refused a layer later by `bodies`.
    #[test]
    fn a_bundle_that_names_the_same_device_twice_is_refused() {
        let master = key();
        let account = Account::new();
        let devices = [account.identity_keys().ed25519.to_base64()];
        let list = sign_list(&master, 1, &[account.identity_keys().ed25519]);
        let entry = device_entry(&account, &master.public_key());
        let payload = json!({
            "v": 2,
            "master": {
                "ed25519": master.public_key().to_base64(),
                "list": { "ver": 1, "devices": devices },
                "sig": list["sig"],
            },
            "devices": [entry.clone(), entry],
        })
        .to_string();
        let bundle = parse_keys(&payload).expect("a bundle parses");
        assert_eq!(
            bundle.trust(),
            Err(E2eError::RepeatedDevice(
                account.identity_keys().ed25519.to_base64()
            ))
        );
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
        let master = key().public_key();
        let block = id_block(&account, &master);
        let keys = account.identity_keys();
        assert_eq!(block["curve25519"], keys.curve25519.to_base64());
        // The device's `ed25519` is the one that signs: the reference client builds the
        // block out of its Olm account, so a second keypair here would publish a block
        // nothing can verify.
        assert_eq!(block["ed25519"], keys.ed25519.to_base64());
        let signature = Ed25519Signature::from_base64(block["sig"].as_str().unwrap()).unwrap();
        let text = id_sig_text(&keys.curve25519, &master);
        keys.ed25519
            .verify(text.as_bytes(), &signature)
            .expect("S1 verifies under the device key");
    }

    #[test]
    fn the_id_block_checks_out_against_its_own_master_and_no_other() {
        let account = Account::new();
        let master = key().public_key();
        let block = id_block(&account, &master);
        let keys = account.identity_keys();
        let sig = block["sig"].as_str().unwrap();
        let device = keys.ed25519;

        verify_id(&keys.curve25519, &device, &master, sig).expect("S1 holds");
        // Another master is another signature: the text names the master, so a block
        // cannot be replayed under a second one.
        let other = key().public_key();
        assert_eq!(
            verify_id(&keys.curve25519, &device, &other, sig),
            Err(E2eError::BadIdSignature)
        );
        // And another curve under the same signature is a device vouching for a key
        // it did not sign.
        let stray = Account::new().identity_keys().curve25519;
        assert_eq!(
            verify_id(&stray, &device, &master, sig),
            Err(E2eError::BadIdSignature)
        );
        assert!(matches!(
            verify_id(&keys.curve25519, &device, &master, "not base64!"),
            Err(E2eError::BadSignature(_))
        ));
    }

    #[test]
    fn a_certificate_names_one_device_at_one_version() {
        let master = key();
        let device = key().public_key();
        let cert = master
            .sign(cert_sig_text(3, &device).as_bytes())
            .to_base64();
        verify_cert(&master.public_key(), 3, &device, &cert).expect("the master vouches for this one");
        // The version is inside the signed text, so a certificate cannot be lifted to
        // a version the master never blessed — which is what `standing` compares.
        assert_eq!(
            verify_cert(&master.public_key(), 4, &device, &cert),
            Err(E2eError::BadCert)
        );
        // And a certificate for one device says nothing about another.
        let stranger = key().public_key();
        assert_eq!(
            verify_cert(&master.public_key(), 3, &stranger, &cert),
            Err(E2eError::BadCert)
        );
        assert_eq!(
            verify_cert(&key().public_key(), 3, &device, &cert),
            Err(E2eError::BadCert)
        );
    }

    #[test]
    fn a_one_time_key_is_only_worth_the_signature_on_it() {
        let account = Account::new();
        let device = account.identity_keys().ed25519;
        let one_time = Curve25519PublicKey::from_base64(
            &Account::new().identity_keys().curve25519.to_base64(),
        )
        .expect("a key");
        let entry = otk_entry(&account, &one_time);
        let sig = entry["sig"].as_str().unwrap();
        verify_otk(&device, &one_time, sig).expect("S2 holds");
        // A key published with another device's signature is a key from nowhere: the
        // bundle would seal to a curve the peer's master never vouched for.
        let other = key().public_key();
        assert_eq!(
            verify_otk(&other, &one_time, sig),
            Err(E2eError::BadOtk)
        );
        let stray = Account::new().identity_keys().curve25519;
        assert_eq!(
            verify_otk(&device, &stray, sig),
            Err(E2eError::BadOtk)
        );
    }
}
