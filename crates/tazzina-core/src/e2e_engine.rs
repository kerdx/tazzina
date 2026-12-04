//! The fold from the wire to a line: one encrypted message in, one decrypted row (or
//! a refusal) out.
//!
//! This is the part §4f and §4l describe and no client can skip: grappa reassembles
//! the CTCP fragments and hands over one `e2e_message` per whole message **per
//! device**, carrying a payload it never parses. Everything a reader needs — who
//! wrote it, what it says, whether it is for them — has to be recovered here, and
//! nothing on the server can be asked twice.
//!
//! Three rules shape every decision below:
//!
//! - **A body is opened only under a key a certificate vouches for.** The id block's
//!   S1 and the master's certificate are checked before the payload is touched, and
//!   then the master is offered to `Pins`: a pinned nick arriving under a different
//!   master is the key alarm, and the message is dropped until the user re-pins by
//!   hand.
//! - **An unreadable row is not acked.** `ack` is the one call that cannot be taken
//!   back: it drains the message from the queue, and a message this client could not
//!   read may be readable next launch, once keys have arrived. So a failure is a
//!   `nack` to the peer and the row stays.
//! - **Nothing here does IO.** The engine does not know about sockets, tokens or
//!   REST: it takes frames and returns either rows to draw or payloads to post, and
//!   the shell is what carries them.

use std::collections::BTreeMap;

use serde_json::{json, Value};
use vodozemac::olm::Session;
use vodozemac::Curve25519PublicKey;

use crate::e2e::{
    bodies, cert_sig_text, did, encode_payload, fold_nick, id_block, inner_text, msg, nack,
    open_on, open_prekey, parse_keys, pkmsg, seal_new, seal_on, sealable, valid_ver, verify_cert,
    verify_id, E2eError, KeysBundle, PinCheck, Pins, Sealed, Verb,
};
use crate::e2e_store::{Device, Store, StoreError};

/// One `e2e_message` as it reaches this device: the push, or one row of an inbox read.
///
/// `id` is the inbox id, present only on a row that came from `GET …/inbox`; it is
/// what `ack` names, and a push has none because the push is a copy of a row.
pub struct Inbound {
    pub network: String,
    pub id: Option<i64>,
    /// The peer's nick: a **routing hint**, never an identity. The identity is the
    /// master inside the payload.
    pub from: String,
    pub from_did: String,
    pub verb: String,
    pub msgid: String,
    /// The peer's payload, exactly as it was cut: compact JSON text, never parsed by
    /// the server.
    pub payload: String,
    /// `true` on a copy of a message one of our own devices sent (§4f `own`).
    pub own: bool,
    /// The channel it was sent to, or `None` for a direct message.
    pub channel: Option<String>,
}

impl Inbound {
    /// The same frame as the **push** carries it (`e2e_message`, §4f): eleven keys, of
    /// which the ones this build does not know are ignored, never repurposed.
    pub fn from_value(value: &Value) -> Option<Inbound> {
        let text = |key: &str| value.get(key).and_then(Value::as_str).unwrap_or("");
        let network = text("network");
        let verb = text("verb");
        let payload = text("payload");
        if network.is_empty() || verb.is_empty() || payload.is_empty() {
            return None;
        }
        Some(Inbound {
            network: network.to_string(),
            id: value.get("id").and_then(Value::as_i64),
            from: text("from").to_string(),
            from_did: text("from_did").to_string(),
            verb: verb.to_string(),
            msgid: text("msgid").to_string(),
            payload: payload.to_string(),
            own: value.get("own").and_then(Value::as_bool).unwrap_or(false),
            channel: value
                .get("channel")
                .and_then(Value::as_str)
                .map(str::to_string),
        })
    }

    /// The same frame as one row of `GET …/inbox`: the network comes from the route,
    /// the inbox id is what `ack` names, and `own` marks a copy of something one of
    /// this account's devices sent.
    pub fn from_e2e_row(row: &crate::rest::E2eMessage, network: &str) -> Option<Inbound> {
        Some(Inbound {
            network: network.to_string(),
            id: row.id,
            from: row.from.clone().unwrap_or_default(),
            from_did: row.from_did.clone().unwrap_or_default(),
            verb: row.verb.clone()?,
            msgid: row.msgid.clone().unwrap_or_default(),
            payload: row.payload.clone()?,
            own: row.own.unwrap_or(false),
            channel: row.channel.clone(),
        })
    }
}

/// What the shell is to do with a frame: draw a line, tell the server a row is done
/// with, tell the peer nothing could be read, or warn about a key that changed under
/// a pinned nick.
///
/// Serialised with a `kind` tag because the shell that reads it is on the other side
/// of a command boundary, and a struct without its name would be a guess.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(tag = "effect", rename_all = "snake_case")]
pub enum Effect {
    /// A line a person wrote. `own` means one of this account's other devices sent it
    /// — show it as sent, not received (§4f).
    Line {
        network: String,
        peer: String,
        channel: Option<String>,
        body: String,
        own: bool,
        msgid: String,
    },
    /// The row is read: `POST …/inbox/ack {ids: [id]}`.
    Ack { id: i64 },
    /// Nothing in the payload could be read. `POST …/e2e/messages` with `verb: nack`
    /// and `{ref: msgid}`, so the sender learns their peer cannot read them.
    Unreadable { peer: String, msgid: String, why: String },
    /// The peer's own `nack`: something we sent reached none of their devices.
    Refused { peer: String, msgid: String },
    /// A pinned nick arrived under a different master. The message is dropped and
    /// only the user re-pins, by hand — a client that re-keys on its own talks to
    /// whoever took the nick.
    Alarm {
        peer: String,
        pinned: String,
        seen: String,
    },
    /// An inner message this build does not render (`t: file`, `t: chal`, …). It is
    /// not a failure: it is a message to say it was received and not shown.
    Unsupported { peer: String, kind: String },
}

/// What one pass over the wire produced, in the three shapes a shell can act on.
#[derive(Debug, Default, serde::Serialize)]
pub struct Pass {
    /// The rows a screen draws, and the warnings it shows.
    pub effects: Vec<Effect>,
    /// The inbox ids that are read and can leave the queue.
    pub acks: Vec<i64>,
    /// The `nack`s to post, one per row nothing could read.
    pub refusals: Vec<Outgoing>,
}

/// One payload to post: `POST /networks/:network_id/e2e/messages`.
#[derive(Debug, serde::Serialize)]
pub struct Outgoing {
    pub target: String,
    pub verb: Verb,
    pub payload: String,
}

/// A device's whole encrypted state: what is on the disk, plus the bundles this
/// session learned.
pub struct Engine {
    pub device: Device,
    /// The sessions, by the **peer device's** curve25519 key — one session per pair of
    /// devices, and the peer's identity for the whole of its life.
    pub sessions: BTreeMap<String, Session>,
    pub pins: Pins,
    /// The last bundle heard from each peer (by folded nick). A `KEYS` is good until
    /// the peer's list changes, and a second message to the same peer must not need a
    /// second round trip.
    bundles: BTreeMap<String, KeysBundle>,
    /// The version this device's certificate is signed at: the version of the list
    /// that names it. The peer compares it against the list it stored, so a stale one
    /// is a device the peer is right to distrust.
    ver: u32,
}

impl Engine {
    pub fn new(device: Device) -> Engine {
        Engine {
            device,
            sessions: BTreeMap::new(),
            pins: Pins::new(),
            bundles: BTreeMap::new(),
            ver: 1,
        }
    }

    /// The engine of a profile on this machine's config directory, created if the
    /// profile has none — and written at once, because a freshly created device's `did`
    /// is its identity to every peer that pins it.
    pub fn open(profile: &str) -> Result<(Engine, Store), StoreError> {
        let root = crate::e2e_store::config_root()
            .ok_or_else(|| StoreError::Format("no XDG_CONFIG_HOME and no HOME".into()))?;
        let store = Store::new(root);
        let engine = Engine::load(&store, profile)?;
        engine.save(&store, profile)?;
        Ok((engine, store))
    }

    /// One pass over a batch of frames: the rows to draw, the inbox ids to ack, and the
    /// `nack`s the rows nothing could read owe their senders.
    ///
    /// Split out because it is the whole shell-facing surface of the engine: a shell
    /// hands over what arrived and does three things with the answer, and none of them
    /// is a decision it should be making itself.
    pub fn pass(&mut self, frames: &[Inbound]) -> Pass {
        let mut pass = Pass::default();
        for frame in frames {
            for effect in self.on_message(frame) {
                match effect {
                    Effect::Ack { id } => pass.acks.push(id),
                    other => {
                        if let Some(refusal) = self.refuse(&other) {
                            pass.refusals.push(refusal);
                        }
                        pass.effects.push(other);
                    }
                }
            }
        }
        pass
    }

    /// The engine a profile already has, or a fresh device for a profile that has
    /// none. Either way the caller saves: creating is a decision, and a store written
    /// as a side effect of a read is a surprise.
    pub fn load(store: &Store, profile: &str) -> Result<Engine, StoreError> {
        let device = store.load_device(profile)?;
        match device {
            Some(device) => {
                let sessions = store.load_sessions(profile)?;
                let pins = store.load_pins(profile)?;
                Ok(Engine {
                    device,
                    sessions,
                    pins,
                    bundles: BTreeMap::new(),
                    ver: 1,
                })
            }
            None => Ok(Engine::new(Device::create())),
        }
    }

    pub fn save(&self, store: &Store, profile: &str) -> Result<(), StoreError> {
        store.save_device(profile, &self.device)?;
        store.save_sessions(profile, &self.sessions)?;
        store.save_pins(profile, &self.pins)
    }

    pub fn set_ver(&mut self, ver: u32) {
        self.ver = ver;
    }

    pub fn ver(&self) -> u32 {
        self.ver
    }

    /// The one-time keys this device should publish: `(key, sig)` pairs, the signature
    /// being S2 by the device key. The account generates them, so a caller that wants
    /// more calls this again rather than keeping a list.
    pub fn publish(&mut self, count: usize) -> Vec<(String, String)> {
        self.device.account.generate_one_time_keys(count);
        let keys = self.device.account.one_time_keys();
        let published: Vec<(String, String)> = keys
            .values()
            .map(|key| {
                (
                    key.to_base64(),
                    self.device
                        .account
                        .sign(crate::e2e::otk_sig_text(key).as_bytes())
                        .to_base64(),
                )
            })
            .collect();
        // Only once they are on the wire: a key marked as published and then lost to a
        // failed upload is a key no peer will ever claim.
        self.device.account.mark_keys_as_published();
        published
    }

    /// The signed list that names this device, ready for `PUT …/e2e/list`.
    pub fn list(&self) -> Value {
        crate::e2e::sign_list(
            &self.device.master,
            self.ver,
            &[self.device.account.identity_keys().ed25519],
        )
    }

    /// The device's id block, as `POST …/e2e/devices` wants it.
    pub fn id_block(&self) -> Value {
        id_block(&self.device.account, &self.device.master.public_key())
    }

    /// Learn a peer's keys from a `keys` frame: check every signature, then offer the
    /// master to the pins.
    pub fn learn(&mut self, frame: &Inbound) -> Vec<Effect> {
        let bundle = match parse_keys(&frame.payload) {
            Ok(bundle) => bundle,
            Err(error) => {
                return vec![Effect::Unreadable {
                    peer: frame.from.clone(),
                    msgid: frame.msgid.clone(),
                    why: error.to_string(),
                }]
            }
        };
        if let Err(error) = bundle.trust() {
            return vec![Effect::Unreadable {
                peer: frame.from.clone(),
                msgid: frame.msgid.clone(),
                why: error.to_string(),
            }];
        }
        match self.pins.check(&frame.from, &bundle.master) {
            PinCheck::Alarm { pinned } => vec![Effect::Alarm {
                peer: frame.from.clone(),
                pinned,
                seen: bundle.master.to_base64(),
            }],
            PinCheck::First | PinCheck::Same => {
                self.bundles
                    .insert(fold_nick(&frame.from), bundle);
                Vec::new()
            }
        }
    }

    /// Fold one `e2e_message`.
    pub fn on_message(&mut self, frame: &Inbound) -> Vec<Effect> {
        let mut effects = match Verb::from_wire(&frame.verb) {
            Some(Verb::Keys) => self.learn(frame),
            Some(Verb::Pkmsg) => self.open_prekey(frame),
            Some(Verb::Msg) => self.open_normal(frame),
            Some(Verb::Nack) => self.read_nack(frame),
            // Never delivered: grappa answers a `keyreq` itself (`server.ex`), so one
            // arriving is a frame this build did not expect and drops rather than
            // half-understands.
            Some(Verb::Keyreq) => vec![Effect::Unsupported {
                peer: frame.from.clone(),
                kind: frame.verb.clone(),
            }],
            // An unknown verb is data, never an error: a later grappa may add one and
            // this build must not choke on it.
            None => vec![Effect::Unsupported {
                peer: frame.from.clone(),
                kind: frame.verb.clone(),
            }],
        };
        if let Some(id) = frame.id {
            // A frame that produced a line, or the peer's own word, is read and can go;
            // one this device could not use stays queued, because `nack` says so and a
            // retry may succeed. An **alarm** is the second kind: the body was refused
            // over a pin only the user can settle, so an ack would drain the queue and
            // take the message with it — the notice would survive the re-pin and the
            // message would not. It owes the peer no `nack` either (see `refuse`).
            let read = effects.iter().all(|effect| {
                !matches!(
                    effect,
                    Effect::Unreadable { .. } | Effect::Alarm { .. }
                )
            });
            if read {
                effects.push(Effect::Ack { id });
            }
        }
        effects
    }

    fn open_prekey(&mut self, frame: &Inbound) -> Vec<Effect> {
        let value: Value = match serde_json::from_str(&frame.payload) {
            Ok(value) => value,
            Err(error) => {
                return vec![Effect::Unreadable {
                    peer: frame.from.clone(),
                    msgid: frame.msgid.clone(),
                    why: format!("the payload is not JSON: {error}"),
                }]
            }
        };
        let master = value
            .get("master")
            .and_then(|master| master.get("ed25519"))
            .and_then(Value::as_str);
        let cert = value
            .get("master")
            .and_then(|master| master.get("cert"))
            .and_then(Value::as_str);
        let ver = value
            .get("master")
            .and_then(|master| master.get("ver"))
            .and_then(valid_ver);
        let id = value.get("id");
        let device = id.and_then(|id| id.get("ed25519")).and_then(Value::as_str);
        let curve = id
            .and_then(|id| id.get("curve25519"))
            .and_then(Value::as_str);
        let sig = id.and_then(|id| id.get("sig")).and_then(Value::as_str);
        let (Some(master), Some(cert), Some(ver), Some(device), Some(curve), Some(sig)) =
            (master, cert, ver, device, curve, sig)
        else {
            return vec![self.unreadable(frame, "the PKMSG has no master, id block or certificate")];
        };
        let master = match vodozemac::Ed25519PublicKey::from_base64(master) {
            Ok(key) => key,
            Err(error) => return vec![self.unreadable(frame, &format!("master: {error}"))],
        };
        let device = match vodozemac::Ed25519PublicKey::from_base64(device) {
            Ok(key) => key,
            Err(error) => return vec![self.unreadable(frame, &format!("ed25519: {error}"))],
        };
        let curve = match Curve25519PublicKey::from_base64(curve) {
            Ok(key) => key,
            Err(error) => return vec![self.unreadable(frame, &format!("curve25519: {error}"))],
        };
        // The chain, before the payload is touched: the master vouches for this device
        // at this version, and the device vouches for this curve.
        if let Err(error) = verify_cert(&master, ver, &device, cert) {
            return vec![self.unreadable(frame, &error.to_string())];
        }
        if let Err(error) = verify_id(&curve, &device, &master, sig) {
            return vec![self.unreadable(frame, &error.to_string())];
        }
        match self.pins.check(&frame.from, &master) {
            PinCheck::Alarm { pinned } => {
                return vec![Effect::Alarm {
                    peer: frame.from.clone(),
                    pinned,
                    seen: master.to_base64(),
                }]
            }
            PinCheck::First | PinCheck::Same => {}
        }

        let Some(body) = self.body_of(&value) else {
            return vec![self.unreadable(frame, "no body is sealed for this device")];
        };
        // A repeated delivery finds the session it already made: the pre-key body is
        // the same one, and `create_inbound_session` would spend a key that is gone.
        if let Ok(sid) = crate::e2e::prekey_session_id(&body) {
            if let Some(session) = self.sessions.get_mut(&curve.to_base64()) {
                if session.session_id() == sid {
                    return match crate::e2e::open_again(session, &body) {
                        Ok(plaintext) => self.inner(frame, &plaintext),
                        Err(error) => vec![self.unreadable(frame, &error.to_string())],
                    };
                }
            }
        }
        match open_prekey(&mut self.device.account, &curve, &body) {
            Ok(opened) => {
                self.sessions.insert(curve.to_base64(), opened.session);
                self.inner(frame, &opened.plaintext)
            }
            Err(error) => vec![self.unreadable(frame, &error.to_string())],
        }
    }

    fn open_normal(&mut self, frame: &Inbound) -> Vec<Effect> {
        let value: Value = match serde_json::from_str(&frame.payload) {
            Ok(value) => value,
            Err(error) => {
                return vec![Effect::Unreadable {
                    peer: frame.from.clone(),
                    msgid: frame.msgid.clone(),
                    why: format!("the payload is not JSON: {error}"),
                }]
            }
        };
        let Some(ck) = value.get("ck").and_then(Value::as_str) else {
            return vec![self.unreadable(frame, "the MSG names no device key")];
        };
        let curve = match Curve25519PublicKey::from_base64(ck) {
            Ok(key) => key,
            Err(error) => return vec![self.unreadable(frame, &format!("ck: {error}"))],
        };
        // A `msg` carries no certificate: the session it names was opened by a
        // `pkmsg`, and a nick that is not pinned has no session here anyway.
        let Some(body) = self.body_of(&value) else {
            return vec![self.unreadable(frame, "no body is sealed for this device")];
        };
        let Some(session) = self.sessions.get_mut(&curve.to_base64()) else {
            return vec![self.unreadable(
                frame,
                "no session with that device: the pre-key message never arrived",
            )];
        };
        match open_on(session, &body) {
            Ok(plaintext) => self.inner(frame, &plaintext),
            Err(error) => vec![self.unreadable(frame, &error.to_string())],
        }
    }

    fn read_nack(&mut self, frame: &Inbound) -> Vec<Effect> {
        let value: Value = match serde_json::from_str(&frame.payload) {
            Ok(value) => value,
            Err(_) => {
                return vec![Effect::Unreadable {
                    peer: frame.from.clone(),
                    msgid: frame.msgid.clone(),
                    why: "the NACK is not JSON".into(),
                }]
            }
        };
        let msgid = value
            .get("ref")
            .and_then(Value::as_str)
            .unwrap_or(&frame.msgid)
            .to_string();
        vec![Effect::Refused {
            peer: frame.from.clone(),
            msgid,
        }]
    }

    /// The body sealed for this device, if there is one: `bodies` is keyed by the
    /// recipient's `did`, and the `did` is our **device** key's — the one the peer read
    /// out of our id block, not a value derived from the curve.
    fn body_of(&self, value: &Value) -> Option<String> {
        value
            .get("bodies")
            .and_then(|bodies| bodies.get(&self.device.did))
            .and_then(Value::as_str)
            .map(str::to_string)
    }

    /// The inner message of a body that opened: `t: text` is a person's line, `t:
    /// copy` is one of our own devices telling us what it sent (§5).
    fn inner(&self, frame: &Inbound, plaintext: &str) -> Vec<Effect> {
        let inner: Value = match serde_json::from_str(plaintext) {
            Ok(value) => value,
            Err(error) => {
                return vec![Effect::Unreadable {
                    peer: frame.from.clone(),
                    msgid: frame.msgid.clone(),
                    why: format!("the inner message is not JSON: {error}"),
                }]
            }
        };
        let kind = inner.get("t").and_then(Value::as_str).unwrap_or("");
        match kind {
            "text" => {
                let body = inner
                    .get("body")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_string();
                vec![Effect::Line {
                    network: frame.network.clone(),
                    peer: frame.from.clone(),
                    channel: frame.channel.clone(),
                    body,
                    own: frame.own,
                    msgid: frame.msgid.clone(),
                }]
            }
            "copy" => vec![Effect::Line {
                network: frame.network.clone(),
                peer: inner
                    .get("peer")
                    .and_then(Value::as_str)
                    .unwrap_or(&frame.from)
                    .to_string(),
                channel: frame.channel.clone(),
                body: inner
                    .get("body")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_string(),
                // A copy is what one of our devices sent: show it as sent.
                own: true,
                msgid: frame.msgid.clone(),
            }],
            other => vec![Effect::Unsupported {
                peer: frame.from.clone(),
                kind: other.to_string(),
            }],
        }
    }

    fn unreadable(&self, frame: &Inbound, why: &str) -> Effect {
        Effect::Unreadable {
            peer: frame.from.clone(),
            msgid: frame.msgid.clone(),
            why: why.to_string(),
        }
    }

    /// Seal a line for a peer: one body per listed device that still has a key.
    ///
    /// A device this side already has a session with gets a `msg`, a device it does not
    /// gets a pre-key body — and the two cannot share one payload, because `verb` is
    /// one field. So two outgoings at most, in the order the wire wants them: the
    /// pre-key first, since that is the one that creates the session.
    pub fn seal_text(&mut self, peer: &str, text: &str) -> Result<Vec<Outgoing>, E2eError> {
        let inner = sealable(&inner_text(text, None, None))?;
        self.seal_inner(peer, &inner)
    }

    /// Seal a **copy** for a peer's devices: what one of this account's devices tells
    /// its siblings it sent (§5, `t: copy`). Shown as sent, never as received.
    pub fn seal_copy(
        &mut self,
        peer: &str,
        from_peer: &str,
        text: &str,
    ) -> Result<Vec<Outgoing>, E2eError> {
        let inner = sealable(&crate::e2e::inner_copy(from_peer, text))?;
        self.seal_inner(peer, &inner)
    }

    fn seal_inner(&mut self, peer: &str, inner: &str) -> Result<Vec<Outgoing>, E2eError> {
        // Cloned out of the map: the bundle is only read here, and every call below
        // wants `&mut self` for a session.
        let bundle = self
            .bundles
            .get(&fold_nick(peer))
            .cloned()
            .ok_or_else(|| {
                E2eError::BadPayload(format!("no keys for {peer}: a `keyreq` has to come first"))
            })?;
        bundle.trust()?;
        if bundle.devices.is_empty() {
            return Err(E2eError::BadPayload(format!(
                "{peer} lists no device with a key"
            )));
        }

        let mut prekey: Vec<(String, Sealed)> = Vec::new();
        let mut normal: Vec<(String, Sealed)> = Vec::new();
        for device in &bundle.devices {
            let key = device.curve25519.to_base64();
            let recipient = did(&device.ed25519);
            if let Some(session) = self.sessions.get_mut(&key) {
                // Not «a session exists, so it is a MSG»: a session that has not
                // received anything yet keeps producing pre-key bodies, and the verb has
                // to follow the body.
                let sealed = seal_on(session, inner)?;
                if sealed.verb == Verb::Pkmsg {
                    prekey.push((recipient, sealed));
                } else {
                    normal.push((recipient, sealed));
                }
            } else {
                let (session, sealed) =
                    seal_new(&self.device.account, &device.curve25519, &device.otk, inner)?;
                self.sessions.insert(key, session);
                prekey.push((recipient, sealed));
            }
        }

        let mut out = Vec::new();
        if !prekey.is_empty() {
            let payload = pkmsg(
                self.id_block(),
                &self.device.master.public_key(),
                &self.certificate(),
                self.ver,
                bodies(&prekey)?,
            );
            out.push(Outgoing {
                target: peer.to_string(),
                verb: Verb::Pkmsg,
                payload: encode_payload(&payload)?,
            });
        }
        if !normal.is_empty() {
            let payload = msg(
                &self.device.account.identity_keys().curve25519,
                bodies(&normal)?,
            );
            out.push(Outgoing {
                target: peer.to_string(),
                verb: Verb::Msg,
                payload: encode_payload(&payload)?,
            });
        }
        Ok(out)
    }

    /// Ask for a peer's keys: `verb: keyreq`, `to: "*"`, and a payload that says
    /// nothing. Grappa answers it itself, so this is the one frame that needs no
    /// second client online.
    pub fn keyreq(&self, peer: &str) -> Outgoing {
        Outgoing {
            target: peer.to_string(),
            verb: Verb::Keyreq,
            payload: json!({ "v": 2 }).to_string(),
        }
    }

    /// The `nack` a row we could not read owes its sender.
    pub fn refuse(&self, effect: &Effect) -> Option<Outgoing> {
        match effect {
            Effect::Unreadable { peer, msgid, .. } => Some(Outgoing {
                target: peer.clone(),
                verb: Verb::Nack,
                payload: nack(msgid).to_string(),
            }),
            _ => None,
        }
    }

    fn certificate(&self) -> String {
        let text = cert_sig_text(
            self.ver,
            &self.device.account.identity_keys().ed25519,
        );
        self.device.master.sign(text.as_bytes()).to_base64()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::e2e::{id_block, otk_entry, sign_list, E2eError};

    /// A device that publishes a bundle: one one-time key, a signed list naming it,
    /// and its id block — the shape `GET …/keys` answers with.
    fn bundle_payload(device: &mut Device, ver: u32) -> String {
        device.account.generate_one_time_keys(1);
        let otk = *device.account.one_time_keys().values().next().expect("a key");
        let master = device.master.public_key();
        let list = sign_list(
            &device.master,
            ver,
            &[device.account.identity_keys().ed25519],
        );
        json!({
            "v": 2,
            "master": {
                "ed25519": master.to_base64(),
                "list": list,
                "sig": list["sig"],
            },
            "devices": [{
                "id": id_block(&device.account, &master),
                "otk": otk_entry(&device.account, &otk),
            }],
        })
        .to_string()
    }

    fn frame(from: &str, verb: &str, msgid: &str, payload: String) -> Inbound {
        Inbound {
            network: "azzurra".into(),
            id: None,
            from: from.into(),
            from_did: "*".into(),
            verb: verb.into(),
            msgid: msgid.into(),
            payload,
            own: false,
            channel: None,
        }
    }

    fn pair() -> (Engine, Engine, String) {
        let mut alice = Engine::new(Device::create());
        let mut bob = Engine::new(Device::create());
        let keys = bundle_payload(&mut bob.device, 1);
        let effects = alice.learn(&frame("bob", "keys", "k1", keys.clone()));
        assert!(effects.is_empty(), "learn said {effects:?}");
        (alice, bob, keys)
    }

    #[test]
    fn a_prekey_message_arrives_as_the_line_a_person_wrote() {
        let (mut alice, mut bob, _keys) = pair();
        let out = alice.seal_text("bob", "ciao dal motore").expect("sealed");
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].verb, Verb::Pkmsg, "the first body is always a pre-key");

        let effects = bob.on_message(&frame("alice", "pkmsg", "m1", out[0].payload.clone()));
        assert_eq!(
            effects,
            vec![Effect::Line {
                network: "azzurra".into(),
                peer: "alice".into(),
                channel: None,
                body: "ciao dal motore".into(),
                own: false,
                msgid: "m1".into(),
            }]
        );
    }

    #[test]
    fn a_sender_that_has_heard_nothing_keeps_sending_pre_key_bodies() {
        let (mut alice, mut bob, _keys) = pair();
        let first = alice.seal_text("bob", "primo").expect("sealed");
        assert_eq!(first[0].verb, Verb::Pkmsg);
        bob.on_message(&frame("alice", "pkmsg", "m1", first[0].payload.clone()));

        // Alice has heard nothing back, so her session keeps producing pre-key bodies —
        // and a pre-key body labelled `MSG` is a body Bob could not decode. The label
        // follows the message, which is the whole point of `verb_of`.
        let second = alice.seal_text("bob", "secondo").expect("sealed");
        assert_eq!(second[0].verb, Verb::Pkmsg, "no reply yet, still a pre-key body");
        // Bob has that session already: a second pre-key body has to find it, because
        // the one-time key it names was spent by the first.
        let effects = bob.on_message(&frame("alice", "pkmsg", "m2", second[0].payload.clone()));
        assert!(
            matches!(&effects[0], Effect::Line { body, .. } if body == "secondo"),
            "{effects:?}"
        );

        // Bob answers. To do that he needs Alice's keys, which in the wire arrive as a
        // `KEYS` answering his own `keyreq`.
        let alice_keys = bundle_payload(&mut alice.device, 1);
        let learned = bob.learn(&frame("alice", "keys", "k2", alice_keys));
        assert!(learned.is_empty(), "{learned:?}");
        let reply = bob.seal_text("alice", "ricevuto").expect("sealed");
        // Bob's session is the one Alice's pre-key body created, and it has already
        // opened a message: his answer is a plain `MSG` on that same session.
        assert_eq!(reply[0].verb, Verb::Msg);
        let effects = alice.on_message(&frame("bob", "msg", "m3", reply[0].payload.clone()));
        assert!(
            matches!(&effects[0], Effect::Line { body, .. } if body == "ricevuto"),
            "{effects:?}"
        );
        let third = alice.seal_text("bob", "terzo").expect("sealed");
        assert_eq!(third[0].verb, Verb::Msg, "the session has received now");
        let effects = bob.on_message(&frame("alice", "msg", "m4", third[0].payload.clone()));
        assert!(
            matches!(&effects[0], Effect::Line { body, .. } if body == "terzo"),
            "{effects:?}"
        );
    }

    #[test]
    fn a_key_alarm_drops_the_message_and_says_so() {
        let (mut alice, mut bob, _keys) = pair();
        // Bob pinned Alice's master on the pkmsg; a message claiming the same nick
        // with another master is an impostor until the user decides otherwise.
        let first = alice.seal_text("bob", "primo").expect("sealed");
        bob.on_message(&frame("alice", "pkmsg", "m1", first[0].payload.clone()));

        let mut impostor = Engine::new(Device::create());
        // The same keys Bob published, so the sealing works; a different device, so a
        // different master.
        impostor.bundles = alice.bundles.clone();
        let forged = impostor.seal_text("bob", "sono io").expect("sealed");
        let effects = bob.on_message(&frame("alice", "pkmsg", "m9", forged[0].payload.clone()));
        match &effects[0] {
            Effect::Alarm { peer, seen, .. } => {
                assert_eq!(peer, "alice");
                assert_ne!(seen, &String::new());
            }
            other => panic!("expected the key alarm, got {other:?}"),
        }
    }

    #[test]
    fn an_alarm_row_is_not_acked_away() {
        let (mut alice, mut bob, _keys) = pair();
        let first = alice.seal_text("bob", "primo").expect("sealed");
        bob.on_message(&frame("alice", "pkmsg", "m1", first[0].payload.clone()));

        let mut impostor = Engine::new(Device::create());
        impostor.bundles = alice.bundles.clone();
        let forged = impostor.seal_text("bob", "sono io").expect("sealed");
        let mut row = frame("alice", "pkmsg", "m9", forged[0].payload.clone());
        row.id = Some(21);
        let effects = bob.on_message(&row);
        assert!(matches!(&effects[0], Effect::Alarm { .. }), "{effects:?}");
        // Not acked, for the reason an unreadable row is not: `ack` drains the queue,
        // and this body is refused over a pin the user settles by hand — after the
        // re-pin it must still be there to read.
        assert!(
            !effects
                .iter()
                .any(|effect| matches!(effect, Effect::Ack { .. })),
            "{effects:?}"
        );
        // And no `nack` either: the peer did nothing wrong.
        assert!(bob.refuse(&effects[0]).is_none());
        // A line, by contrast, is read and does go.
        let later = alice.seal_text("bob", "secondo").expect("sealed");
        let mut read = frame("alice", "pkmsg", "m10", later[0].payload.clone());
        read.id = Some(22);
        assert!(bob
            .on_message(&read)
            .iter()
            .any(|effect| matches!(effect, Effect::Ack { id: 22 })));
    }

    #[test]
    fn a_body_that_is_not_for_us_is_unreadable_and_is_not_acked() {
        let (mut alice, mut bob, _keys) = pair();
        let out = alice.seal_text("bob", "per un altro device").expect("sealed");
        // The same frame, but the row has an id and the payload was addressed to a
        // device that is not this one.
        let mut value: Value = serde_json::from_str(&out[0].payload).expect("json");
        value["bodies"] = json!({ "someone-else": "AAAA" });
        let mut row = frame("alice", "pkmsg", "m3", value.to_string());
        row.id = Some(41);
        let effects = bob.on_message(&row);
        assert!(
            matches!(&effects[0], Effect::Unreadable { .. }),
            "{effects:?}"
        );
        // Not acked: `ack` drains the queue, and a message this build could not read
        // may be readable on the next launch.
        assert!(
            !effects.iter().any(|effect| matches!(effect, Effect::Ack { .. })),
            "{effects:?}"
        );
        // And the refusal is a frame: the sender learns it.
        let refusal = bob.refuse(&effects[0]).expect("a nack");
        assert_eq!(refusal.verb, Verb::Nack);
        assert!(refusal.payload.contains("m3"));
    }

    #[test]
    fn a_read_row_is_acked_by_the_id_the_inbox_gave_it() {
        let (mut alice, mut bob, _keys) = pair();
        let out = alice.seal_text("bob", "ciao").expect("sealed");
        let mut row = frame("alice", "pkmsg", "m4", out[0].payload.clone());
        row.id = Some(7);
        let effects = bob.on_message(&row);
        assert!(
            effects.contains(&Effect::Ack { id: 7 }),
            "{effects:?}"
        );
    }

    #[test]
    fn a_copy_of_our_own_device_shows_as_sent() {
        let _ = pair();
        let mut bob = Engine::new(Device::create());
        // A sibling device of the same account seals a `t: copy`: the frame arrives
        // with `own: true`, and what it carries is something we sent, not received.
        let mut alice_copy = Engine::new(Device::create());
        let keys = bundle_payload(&mut bob.device, 1);
        alice_copy.learn(&frame("bob", "keys", "k2", keys));
        let out = alice_copy
            .seal_copy("bob", "carol", "l'ho detto io")
            .expect("sealed");
        let mut row = frame("alice", "pkmsg", "m5", out[0].payload.clone());
        row.own = true;
        let effects = bob.on_message(&row);
        assert!(
            matches!(&effects[0], Effect::Line { own: true, peer, body, .. }
                if peer == "carol" && body == "l'ho detto io"),
            "{effects:?}"
        );
    }

    #[test]
    fn the_nack_of_a_peer_names_the_message_they_could_not_read() {
        let (mut alice, mut bob, _keys) = pair();
        let out = alice.seal_text("bob", "ciao").expect("sealed");
        bob.on_message(&frame("alice", "pkmsg", "m6", out[0].payload.clone()));
        let effects = bob.on_message(&frame(
            "alice",
            "nack",
            "m7",
            json!({ "v": 2, "ref": "m6" }).to_string(),
        ));
        assert_eq!(
            effects,
            vec![Effect::Refused {
                peer: "alice".into(),
                msgid: "m6".into()
            }]
        );
    }

    #[test]
    fn an_unknown_verb_is_data_not_a_failure() {
        let (_alice, mut bob, _keys) = pair();
        let effects = bob.on_message(&frame("alice", "quantum", "m8", "{}".into()));
        assert!(
            matches!(&effects[0], Effect::Unsupported { kind, .. } if kind == "quantum"),
            "{effects:?}"
        );
    }

    #[test]
    fn a_sealed_line_needs_keys_before_it_can_be_sealed() {
        let mut alice = Engine::new(Device::create());
        let error = alice.seal_text("bob", "ciao").unwrap_err();
        assert!(matches!(error, E2eError::BadPayload(_)), "{error}");
        // And a `keyreq` is what asks for them, as its own verb.
        let ask = alice.keyreq("bob");
        assert_eq!(ask.verb, Verb::Keyreq);
        assert_eq!(ask.verb.as_str(), "keyreq");
    }
}
