//! What survives a restart: the Olm account, the device key, the sessions and the
//! pins.
//!
//! An Olm session is a ratchet, not a cache. A client that forgets it re-sends a
//! pre-key message on every launch, so the peer opens a **new** session each time —
//! until its published one-time keys run out and it is left with the fallback key,
//! which is the state in which an encrypted conversation stops working.
//!
//! The device key is worse than that. The `did` is derived from it (`e2e::did`), so a
//! client that regenerates it is, to everyone who pinned the old one, a **different
//! device** — and the pin belongs to the master, which did not change, so the key
//! alarm never fires and the messages simply stop being readable.
//!
//! So the disk holds them. One directory per **profile** (a server and an account),
//! and everything a pickle carries is encrypted with a key that lives beside it in a
//! `0600` file: two layers, because the pickle is the thing worth stealing and the
//! key file is the only thing standing between it and a reader.

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use sha2::{Digest, Sha256};
use vodozemac::olm::{Account, AccountPickle, Session, SessionPickle};
use vodozemac::{Curve25519SecretKey, Ed25519Keypair};

use crate::e2e::{did, Pin, Pins};

/// The version of the files this module writes. A file from a later build is refused
/// rather than half-read: these files hold keys, and a guess is a corrupted identity.
const FORMAT: u64 = 1;

#[derive(Debug, thiserror::Error)]
pub enum StoreError {
    #[error("the store could not be read or written: {0}")]
    Io(#[from] std::io::Error),
    #[error("not a store file this build wrote: {0}")]
    Format(String),
    #[error("the pickle does not open under this profile's key: {0}")]
    Pickle(String),
}

/// One device, as the disk holds it: the Olm account (which **is** the device — its
/// `ed25519` identity signs the id block and every one-time key), the account's
/// **master** key (which signs the list and every device's certificate), and the `did`
/// grappa derives from the device key.
pub struct Device {
    pub account: Account,
    pub master: Ed25519Keypair,
    pub did: String,
    /// The version of the signed list that names this device: what its certificate is
    /// signed at, and what a peer compares against the list it stored (§3, `standing`).
    /// It lives here, and not on the engine, because it is a fact about the identity —
    /// a value that reset to 1 on every load would sign the certificate of a device the
    /// peer is right to call `Stale`.
    pub ver: u32,
}

impl Device {
    /// A device nobody has published yet: the account is empty, the key is fresh, and
    /// the `did` follows from it.
    pub fn create() -> Device {
        let account = Account::new();
        let did = did(&account.identity_keys().ed25519);
        Device {
            account,
            master: Ed25519Keypair::new(),
            did,
            // A device nobody has published yet is named by no list; 1 is the version
            // its first `PUT …/e2e/list` will carry.
            ver: 1,
        }
    }

    /// The account's curve25519 identity, which is how a peer names this side.
    pub fn curve(&self) -> String {
        self.account.identity_keys().curve25519.to_base64()
    }
}

/// What one device has already read, and what it has sent.
///
/// Two lists of `msgid`s (the sender's, plus the sender) and no keys.
///
/// `read` exists because an Olm body does not open twice: a row that was folded but not
/// acked — a crash between the save and the ack, or a push that also sits in the queue —
/// has to be recognisable, or the retry decrypts nothing and answers the peer with a
/// `nack` for a message it did read. `sent` is the other direction: a `nack` names a
/// msgid, and only one of ours may become a refusal.
#[derive(Debug, Default, Clone)]
pub struct Ledger {
    pub read: Vec<String>,
    pub sent: Vec<String>,
}

/// How many ids each list keeps: the queue holds at most a hundred rows and a `nack`
/// arrives inside the conversation it belongs to. Bounded, because the file is written
/// on every pass.
pub const LEDGER_LIMIT: usize = 256;

/// A directory of profiles, under a root the shell chooses.
pub struct Store {
    root: PathBuf,
}

/// The root both shells share: `$XDG_CONFIG_HOME/tazzina/e2e`, or `~/.config/…`.
///
/// Next to the token file, and for the same reason: an identity is worth as much as a
/// credential, and a second convention would be a second place to lose it.
pub fn config_root() -> Option<PathBuf> {
    let base = std::env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|home| PathBuf::from(home).join(".config")))?;
    Some(base.join("tazzina").join("e2e"))
}

impl Store {
    pub fn new(root: impl Into<PathBuf>) -> Store {
        Store { root: root.into() }
    }

    /// The directory a profile's files live in.
    ///
    /// A profile is a server and an account, so it holds characters a path cannot
    /// (`https://grappa.example:4000`, `vjt@example`). Those become `_`, and the hash
    /// of the raw text goes on the end: without it, two profiles that differ only in a
    /// replaced character would share a directory, and therefore one identity.
    pub fn dir(&self, profile: &str) -> PathBuf {
        let mut safe = String::with_capacity(profile.len());
        for c in profile.chars() {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.' {
                safe.push(c);
            } else {
                safe.push('_');
            }
        }
        let tag: String = Sha256::digest(profile.as_bytes())
            .iter()
            .take(4)
            .map(|byte| format!("{byte:02x}"))
            .collect();
        self.root.join(format!("{safe}-{tag}"))
    }

    pub fn load_device(&self, profile: &str) -> Result<Option<Device>, StoreError> {
        let Some(file) = self.read(profile, "device.json")? else {
            return Ok(None);
        };
        let value: serde_json::Value = serde_json::from_str(&file)
            .map_err(|error| StoreError::Format(format!("device.json: {error}")))?;
        expect_format(&value, "device.json")?;
        let key = self.key(profile)?;
        let account = string(&value, "account")?;
        let account: Account = AccountPickle::from_encrypted(account, &key)
            .map_err(|error| StoreError::Pickle(format!("account: {error}")))?
            .into();
        let master: Ed25519Keypair = serde_json::from_value(
            value
                .get("master")
                .cloned()
                .ok_or_else(|| StoreError::Format("device.json has no master".into()))?,
        )
        .map_err(|error| StoreError::Format(format!("master: {error}")))?;
        let did = did(&account.identity_keys().ed25519);
        // Absent is 1: a file written before the version was kept belongs to a device
        // whose list was the first one.
        let ver = value
            .get("ver")
            .and_then(|ver| ver.as_u64())
            .and_then(|ver| u32::try_from(ver).ok())
            .filter(|ver| *ver >= 1)
            .unwrap_or(1);
        Ok(Some(Device {
            account,
            master,
            did,
            ver,
        }))
    }

    pub fn save_device(&self, profile: &str, device: &Device) -> Result<(), StoreError> {
        let key = self.key(profile)?;
        let value = serde_json::json!({
            "v": FORMAT,
            "did": device.did,
            "ver": device.ver,
            "master": serde_json::to_value(&device.master)
                .map_err(|error| StoreError::Format(format!("master: {error}")))?,
            "account": device.account.pickle().encrypt(&key),
        });
        self.write(profile, "device.json", &value.to_string())
    }

    /// The sessions, by the peer's curve25519 key: one session per pair of devices, and
    /// that key is the peer's identity for the whole of the session's life.
    pub fn load_sessions(&self, profile: &str) -> Result<BTreeMap<String, Session>, StoreError> {
        let Some(file) = self.read(profile, "sessions.json")? else {
            return Ok(BTreeMap::new());
        };
        let value: serde_json::Value = serde_json::from_str(&file)
            .map_err(|error| StoreError::Format(format!("sessions.json: {error}")))?;
        expect_format(&value, "sessions.json")?;
        let key = self.key(profile)?;
        let mut sessions = BTreeMap::new();
        for (peer, pickle) in object(&value, "sessions")? {
            let pickle = pickle
                .as_str()
                .ok_or_else(|| StoreError::Format(format!("sessions.json: {peer} is not text")))?;
            match SessionPickle::from_encrypted(pickle, &key) {
                Ok(session) => {
                    sessions.insert(peer.clone(), session.into());
                }
                // A session that will not open is one peer to re-key, not a client
                // that cannot start: dropping it is the cheap recovery, and the engine
                // opens a fresh one on the next pre-key message.
                Err(error) => {
                    tracing::warn!(peer = %peer, %error, "dropping a session that will not unpickle");
                }
            }
        }
        Ok(sessions)
    }

    pub fn save_sessions(
        &self,
        profile: &str,
        sessions: &BTreeMap<String, Session>,
    ) -> Result<(), StoreError> {
        let key = self.key(profile)?;
        let mut out = serde_json::Map::new();
        for (peer, session) in sessions {
            out.insert(
                peer.clone(),
                serde_json::Value::String(session.pickle().encrypt(&key)),
            );
        }
        let value = serde_json::json!({ "v": FORMAT, "sessions": out });
        self.write(profile, "sessions.json", &value.to_string())
    }

    pub fn load_pins(&self, profile: &str) -> Result<Pins, StoreError> {
        let mut pins = Pins::new();
        let Some(file) = self.read(profile, "pins.json")? else {
            return Ok(pins);
        };
        let value: serde_json::Value = serde_json::from_str(&file)
            .map_err(|error| StoreError::Format(format!("pins.json: {error}")))?;
        expect_format(&value, "pins.json")?;
        for (nick, pin) in object(&value, "pins")? {
            let master = pin
                .get("master")
                .and_then(|master| master.as_str())
                .ok_or_else(|| StoreError::Format(format!("pins.json: {nick} has no master")))?;
            let verified = pin
                .get("verified")
                .and_then(|verified| verified.as_bool())
                .unwrap_or(false);
            pins.restore(
                nick,
                Pin {
                    master: master.to_string(),
                    verified,
                },
            );
        }
        Ok(pins)
    }

    pub fn save_pins(&self, profile: &str, pins: &Pins) -> Result<(), StoreError> {
        let mut out = serde_json::Map::new();
        for (nick, pin) in pins.entries() {
            out.insert(
                nick.to_string(),
                serde_json::json!({ "master": pin.master, "verified": pin.verified }),
            );
        }
        let value = serde_json::json!({ "v": FORMAT, "pins": out });
        self.write(profile, "pins.json", &value.to_string())
    }

    /// The `KEYS` each peer last answered with, as the **text it arrived as**, by
    /// folded nick.
    ///
    /// Text and not a parsed bundle: on the way back in it goes through `parse_keys`
    /// and `trust()` again, so a file edited by hand cannot smuggle in a device the
    /// master's signed list does not name. A bundle that no longer verifies is dropped
    /// on load, the way a session that will not unpickle is — the peer is one `keyreq`
    /// away, not a client that cannot start.
    pub fn load_bundles(&self, profile: &str) -> Result<BTreeMap<String, String>, StoreError> {
        let mut bundles = BTreeMap::new();
        let Some(file) = self.read(profile, "keys.json")? else {
            return Ok(bundles);
        };
        let value: serde_json::Value = serde_json::from_str(&file)
            .map_err(|error| StoreError::Format(format!("keys.json: {error}")))?;
        expect_format(&value, "keys.json")?;
        for (nick, text) in object(&value, "bundles")? {
            let Some(text) = text.as_str() else {
                return Err(StoreError::Format(format!("keys.json: {nick} is not text")));
            };
            bundles.insert(nick.clone(), text.to_string());
        }
        Ok(bundles)
    }

    pub fn save_bundles(
        &self,
        profile: &str,
        bundles: &BTreeMap<String, String>,
    ) -> Result<(), StoreError> {
        let value = serde_json::json!({ "v": FORMAT, "bundles": bundles });
        self.write(profile, "keys.json", &value.to_string())
    }

    /// The `msgid`s this device has read, and the ones it has sent.
    pub fn load_ledger(&self, profile: &str) -> Result<Ledger, StoreError> {
        let Some(file) = self.read(profile, "ledger.json")? else {
            return Ok(Ledger::default());
        };
        let value: serde_json::Value = serde_json::from_str(&file)
            .map_err(|error| StoreError::Format(format!("ledger.json: {error}")))?;
        expect_format(&value, "ledger.json")?;
        let ids = |key: &str| -> Vec<String> {
            value
                .get(key)
                .and_then(|ids| ids.as_array())
                .map(|ids| {
                    ids.iter()
                        .filter_map(|id| id.as_str().map(str::to_string))
                        .collect()
                })
                .unwrap_or_default()
        };
        Ok(Ledger {
            read: ids("read"),
            sent: ids("sent"),
        })
    }

    pub fn save_ledger(&self, profile: &str, ledger: &Ledger) -> Result<(), StoreError> {
        let value = serde_json::json!({
            "v": FORMAT,
            "read": ledger.read.iter().take(LEDGER_LIMIT).collect::<Vec<_>>(),
            "sent": ledger.sent.iter().take(LEDGER_LIMIT).collect::<Vec<_>>(),
        });
        self.write(profile, "ledger.json", &value.to_string())
    }

    /// The pickle key of a profile, created the first time and then kept: a new key
    /// would make every file written before it unreadable.
    ///
    /// A key that is **there** and cannot be read or parsed is a refusal, never a new
    /// key. Overwriting it would orphan the account pickle beside it, and the `did` the
    /// peers pinned is derived from the account inside that pickle: the honest outcome
    /// is a client that says which file is broken, not one that silently becomes a
    /// different device.
    pub fn key(&self, profile: &str) -> Result<[u8; 32], StoreError> {
        let path = self.dir(profile).join("key");
        match fs::read_to_string(&path) {
            Ok(text) => decode_key(text.trim()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                // 32 bytes from vodozemac's own OS-backed RNG: this key has to be
                // unguessable, and a second randomness crate for one file would be a
                // dependency for nothing.
                let fresh = Curve25519SecretKey::new().to_bytes();
                let text = STANDARD.encode(fresh.as_ref());
                self.write(profile, "key", &text)?;
                decode_key(&text)
            }
            // Any other reason — a permission, a file that is not text, a disk that
            // answered half a read — leaves a key we must not replace.
            Err(error) => Err(StoreError::Io(error)),
        }
    }

    fn read(&self, profile: &str, name: &str) -> Result<Option<String>, StoreError> {
        let path = self.dir(profile).join(name);
        match fs::read_to_string(&path) {
            Ok(text) => Ok(Some(text)),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(StoreError::Io(error)),
        }
    }

    /// Write through a temporary file in the same directory: a crash mid-write leaves
    /// the previous file, never half of a new one. A pickle that is half there is a
    /// device that has to be registered again.
    fn write(&self, profile: &str, name: &str, text: &str) -> Result<(), StoreError> {
        let dir = self.dir(profile);
        fs::create_dir_all(&dir)?;
        restrict(&dir, 0o700)?;
        let temp = dir.join(format!(".{name}.tmp"));
        fs::write(&temp, text)?;
        restrict(&temp, 0o600)?;
        fs::rename(&temp, dir.join(name))?;
        Ok(())
    }
}

fn decode_key(text: &str) -> Result<[u8; 32], StoreError> {
    let bytes = STANDARD
        .decode(text)
        .map_err(|error| StoreError::Format(format!("key: {error}")))?;
    let mut key = [0u8; 32];
    if bytes.len() != key.len() {
        return Err(StoreError::Format(format!(
            "key: {} bytes, not 32",
            bytes.len()
        )));
    }
    key.copy_from_slice(&bytes);
    Ok(key)
}

fn restrict(path: &Path, mode: u32) -> Result<(), StoreError> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(mode))?;
    }
    #[cfg(not(unix))]
    {
        let _ = (path, mode);
    }
    Ok(())
}

fn expect_format(value: &serde_json::Value, name: &str) -> Result<(), StoreError> {
    match value.get("v").and_then(|v| v.as_u64()) {
        Some(FORMAT) => Ok(()),
        Some(other) => Err(StoreError::Format(format!("{name}: version {other}"))),
        None => Err(StoreError::Format(format!("{name}: no version"))),
    }
}

fn string<'a>(value: &'a serde_json::Value, key: &str) -> Result<&'a str, StoreError> {
    value
        .get(key)
        .and_then(|inner| inner.as_str())
        .ok_or_else(|| StoreError::Format(format!("the file has no {key}")))
}

fn object<'a>(
    value: &'a serde_json::Value,
    key: &str,
) -> Result<&'a serde_json::Map<String, serde_json::Value>, StoreError> {
    value
        .get(key)
        .and_then(|inner| inner.as_object())
        .ok_or_else(|| StoreError::Format(format!("the file has no {key} object")))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::e2e::{
        inner_text, open_on, open_prekey, otk_entry, seal_new, seal_on, sealable, PinCheck,
    };

    fn scratch() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("tazzina-store-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).expect("a scratch directory");
        dir
    }

    #[test]
    fn a_device_comes_back_with_the_same_identity() {
        let store = Store::new(scratch());
        let device = Device::create();
        let curve = device.curve();
        let did = device.did.clone();
        store.save_device("grappa/vjt", &device).expect("saved");

        let back = store
            .load_device("grappa/vjt")
            .expect("read")
            .expect("a device");
        // The `did` follows from the key, so the key is what has to survive: a
        // regenerated one would be a new device to everyone who pinned the old.
        assert_eq!(back.did, did);
        assert_eq!(
            back.account.identity_keys().ed25519,
            device.account.identity_keys().ed25519
        );
        assert_eq!(back.curve(), curve);
    }

    #[test]
    fn a_profile_is_one_directory_and_its_text_cannot_escape_it() {
        let dir = scratch();
        let store = Store::new(&dir);
        let one = store.dir("https://grappa.example:4000/vjt");
        let two = store.dir("https://grappa.example:4001/vjt");
        assert_ne!(one, two, "two ports are two identities");
        assert!(
            one.to_string_lossy().starts_with(&*dir.to_string_lossy()),
            "a profile stays under the root: {}",
            one.display()
        );
        assert!(
            one.file_name().unwrap().to_string_lossy().chars().count() == one
                .file_name()
                .unwrap()
                .to_string_lossy()
                .chars()
                .filter(|c| *c != '/')
                .count(),
            "no separator survives: {}",
            one.display()
        );
        // The same profile is always the same directory, or nothing would be found on
        // the next launch.
        assert_eq!(store.dir("grappa/vjt"), store.dir("grappa/vjt"));
    }

    #[test]
    fn an_unreadable_key_file_is_a_refusal_and_keeps_its_bytes() {
        let store = Store::new(scratch());
        // A profile that has run once: the key exists and every pickle is sealed under it.
        let first = store.key("grappa/vjt").expect("a key");
        let path = store.dir("grappa/vjt").join("key");
        // A write that was cut short, a file restored by another user, a disk that
        // answered garbage: the key is there and it is not thirty-two bytes of base64.
        fs::write(&path, [0xffu8, 0xfe, 0x00]).expect("written");
        // Reading it again must refuse. Handing back a *new* key would orphan every
        // pickle written under the old one, and the device's `did` lives in them.
        let error = match store.key("grappa/vjt") {
            Ok(key) => panic!("an unreadable key was replaced by {key:?}"),
            Err(error) => error,
        };
        assert!(
            matches!(error, StoreError::Io(_) | StoreError::Format(_)),
            "{error}"
        );
        assert_eq!(
            fs::read(&path).expect("the file is still there"),
            [0xffu8, 0xfe, 0x00],
            "the unreadable key must not be overwritten"
        );
        // And the key a good read gives is the same one it always was.
        fs::write(&path, STANDARD.encode(first.as_ref())).expect("written");
        assert_eq!(store.key("grappa/vjt").expect("the key"), first);
    }

    #[test]
    fn the_pickle_key_is_created_once_and_kept() {
        let store = Store::new(scratch());
        let first = store.key("grappa/vjt").expect("a key");
        let again = store.key("grappa/vjt").expect("the same key");
        assert_eq!(first, again, "a new key would orphan every file");
        let path = store.dir("grappa/vjt").join("key");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(&path).expect("metadata").permissions().mode();
            assert_eq!(mode & 0o777, 0o600, "the key file is for its owner only");
        }
        let _ = path;
    }

    #[test]
    fn a_ratchet_survives_the_disk() {
        let store = Store::new(scratch());
        let alice = Device::create();
        let mut bob = Device::create();
        bob.account.generate_one_time_keys(1);
        let otk = *bob.account.one_time_keys().values().next().expect("a key");

        let first = sealable(&inner_text("ciao", None, None)).expect("text");
        let (mut alice_session, sealed) = seal_new(
            &alice.account,
            &bob.account.identity_keys().curve25519,
            &otk,
            &first,
        )
        .expect("sealed");
        let opened = open_prekey(
            &mut bob.account,
            &alice.account.identity_keys().curve25519,
            &sealed.body,
        )
        .expect("opened");
        assert_eq!(opened.plaintext, first);

        // Bob's side goes to the disk and comes back; what has to survive is where
        // the ratchet stands, and the only proof is that the far side still accepts
        // what this side sends next.
        let mut sessions = BTreeMap::new();
        sessions.insert(alice.curve(), opened.session);
        store.save_sessions("grappa/bob", &sessions).expect("saved");
        let mut back = store.load_sessions("grappa/bob").expect("read");
        let mut bob_session = back.remove(&alice.curve()).expect("the session");

        let second = sealable(&inner_text("e dopo un riavvio", None, None)).expect("text");
        let reply = seal_on(&mut bob_session, &second).expect("sealed");
        assert_eq!(reply.verb, crate::e2e::Verb::Msg, "the session is established");
        assert_eq!(
            open_on(&mut alice_session, &reply.body).expect("opened"),
            second
        );

        // And the other direction, which is the chain the ratchet counts: Alice can
        // now send a `MSG` of her own, and the session that survived the disk opens
        // it at the index it advanced to.
        let third = sealable(&inner_text("e ci siamo", None, None)).expect("text");
        let again = seal_on(&mut alice_session, &third).expect("sealed");
        assert_eq!(
            open_on(&mut bob_session, &again.body).expect("opened"),
            third
        );
    }

    #[test]
    fn a_file_this_build_did_not_write_is_refused() {
        let store = Store::new(scratch());
        store
            .write("grappa/vjt", "device.json", "{\"v\": 9}")
            .expect("written");
        let error = match store.load_device("grappa/vjt") {
            Ok(_) => panic!("a file from a later build must be refused, not half-read"),
            Err(error) => error,
        };
        assert!(matches!(error, StoreError::Format(_)), "{error}");
        // A truncated file is an error too, never a device conjured out of nothing.
        store
            .write("grappa/vjt", "device.json", "")
            .expect("written");
        assert!(store.load_device("grappa/vjt").is_err());
        // Nothing there is not an error: it is a profile that has not started yet.
        assert!(store.load_device("grappa/nobody").expect("empty").is_none());
    }

    #[test]
    fn pins_come_back_as_they_went_in() {
        let store = Store::new(scratch());
        let mut pins = Pins::new();
        let master = Ed25519Keypair::new();
        pins.check("Vjt-Claude", &master.public_key());
        pins.verify("vjt-claude");
        store.save_pins("grappa/vjt", &pins).expect("saved");

        let mut back = store.load_pins("grappa/vjt").expect("read");
        // The file is keyed by the fold, so a different spelling of the same nick
        // still lands on the same pin.
        assert_eq!(back.check("VJT-CLAUDE", &master.public_key()), PinCheck::Same);
        assert!(
            back.get("vjt-claude").expect("a pin").verified,
            "verification belongs to the master, and it survived"
        );
    }

    #[test]
    fn a_one_time_key_consumed_before_the_restart_stays_consumed() {
        let store = Store::new(scratch());
        let alice = Device::create();
        let mut bob = Device::create();
        bob.account.generate_one_time_keys(1);
        let curve = bob.account.identity_keys().curve25519;
        let otk_key = *bob.account.one_time_keys().values().next().expect("a key");
        // The bundle a peer would see, and the account it came from, on the disk.
        assert_eq!(otk_entry(&bob.account, &otk_key)["key"], otk_key.to_base64());
        store.save_device("bob", &bob).expect("saved");

        let text = sealable(&inner_text("ciao", None, None)).expect("text");
        let (_session, sealed) = seal_new(&alice.account, &curve, &otk_key, &text).expect("sealed");

        let mut bob = store.load_device("bob").expect("read").expect("a device");
        let opened = open_prekey(
            &mut bob.account,
            &alice.account.identity_keys().curve25519,
            &sealed.body,
        )
        .expect("opened");
        assert_eq!(opened.plaintext, text);
        // The key the body consumed is gone: a store that handed back the bundle
        // would let the same one-time key be claimed twice.
        assert!(bob.account.one_time_keys().is_empty());
    }
}
