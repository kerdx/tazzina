//! The frames that name something instead of changing a window.
//!
//! A whois, a `NAMES` burst, an `/info` answer, a settings push, a `/LIST` scan:
//! none of them has state of its own to fold, but each one arrives with fields
//! that have to be read the same way in every shell. Reading them wrong is not a
//! crash, it is a client that shows a bundle with an empty hash or a scan that
//! says «running» for ever, so the rules live here once and are tested.
//!
//! The rule they share: **a frame that is there and wrong is dropped whole.** A
//! missing `target` is not a whois about nobody, and a `null` setting is a
//! meaning rather than an absence.

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// The four user-topic pushes that carry a setting (§4d, §4d-bis).
///
/// The protocol says it in capitals: the key is always present and `null` is a
/// meaning, not an absence. `null` is how «I cleared it» travels, so a client
/// that read a missing key as the same thing as a `null` one — or that coalesced
/// `null` into the last known value — would show a setting the server never uses.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum SettingsPush {
    /// Three states in one scalar: `null` = the server's own default decides,
    /// `0` = auto-away off, any other count = seconds of silence.
    AutoAwayDebounce {
        seconds: Option<i64>,
    },
    AutoAwayReason {
        reason: Option<String>,
    },
    QuitPartReason {
        reason: Option<String>,
    },
    AwayNickSuffix {
        suffix: Option<String>,
    },
}

/// The push a frame is, or `None` when it is not one of the four.
///
/// `payload` is the whole frame (it carries `kind` and `network` beside the
/// field), which is why the field is looked up by name rather than by shape.
pub fn settings_push(kind: &str, payload: &Value) -> Option<SettingsPush> {
    // The key has to be *present*: `Value::get` answers `Some(&Null)` for a key the
    // server sent as null and `None` for one it did not send at all, and the whole
    // point of §4d is that those two are different frames.
    let field = |key: &str| payload.get(key).cloned();
    match kind {
        "auto_away_debounce_changed" => Some(SettingsPush::AutoAwayDebounce {
            seconds: count_of_value(field("auto_away_debounce_seconds")?)?,
        }),
        "auto_away_reason_changed" => Some(SettingsPush::AutoAwayReason {
            reason: text_of_value(field("auto_away_reason")?)?,
        }),
        "quit_part_reason_changed" => Some(SettingsPush::QuitPartReason {
            reason: text_of_value(field("quit_part_reason")?)?,
        }),
        "away_nick_suffix_changed" => Some(SettingsPush::AwayNickSuffix {
            suffix: text_of_value(field("away_nick_suffix")?)?,
        }),
        _ => None,
    }
}

/// A `null` setting carries itself; a string carries itself; anything else is a
/// server this build does not understand.
fn text_of_value(value: Value) -> Option<Option<String>> {
    match value {
        Value::Null => Some(None),
        Value::String(text) => Some(Some(text)),
        _ => None,
    }
}

/// `number`, `null`, or nothing — a string where a count belongs is not one.
fn count_of_value(value: Value) -> Option<Option<i64>> {
    match value {
        Value::Null => Some(None),
        Value::Number(number) => number.as_i64().filter(|n| *n >= 0).map(Some),
        _ => None,
    }
}

/// The three shapes a settings push can refuse in; kept for readability at the
/// call sites that need «present and understood» apart from «present and null».
impl SettingsPush {
    /// The wire spelling of the push, so a caller can file it without matching.
    pub fn kind(&self) -> &'static str {
        match self {
            SettingsPush::AutoAwayDebounce { .. } => "auto_away_debounce",
            SettingsPush::AutoAwayReason { .. } => "auto_away_reason",
            SettingsPush::QuitPartReason { .. } => "quit_part_reason",
            SettingsPush::AwayNickSuffix { .. } => "away_nick_suffix",
        }
    }
}

/// One `/LIST` scan, as far as this client can tell.
///
/// `CLIENT_PROTOCOL.md` §9 lists the three pushes on the user topic, all named by
/// the network's slug. None of them carries a row — the snapshot itself is
/// `GET …/directory` — so they are the *state of a scan*, and the reason is kept
/// as the server spelled it: a client that mapped `timeout` to a word of its own
/// would be inventing a diagnosis.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum Scan {
    Idle,
    Running { count: u32 },
    Done { total: u32 },
    Failed { reason: String },
}

impl Scan {
    /// Only a scan that is over leaves the door open: a second `refresh` while one
    /// is streaming is a request the server answers `202` and ignores.
    pub fn can_refresh(&self) -> bool {
        !matches!(self, Scan::Running { .. })
    }
}

/// The scan a frame says, or `None` when it is not one of the three.
pub fn scan_of(kind: &str, payload: &Value) -> Option<Scan> {
    match kind {
        "directory_progress" => Some(Scan::Running {
            count: tally(payload.get("count"))?,
        }),
        "directory_complete" => Some(Scan::Done {
            total: tally(payload.get("total"))?,
        }),
        "directory_failed" => {
            let reason = payload.get("reason").and_then(Value::as_str).unwrap_or("");
            (!reason.is_empty()).then(|| Scan::Failed {
                reason: reason.to_string(),
            })
        }
        _ => None,
    }
}

/// A tally: a finite, non-negative integer, or nothing at all.
fn tally(value: Option<&Value>) -> Option<u32> {
    let number = value?.as_u64()?;
    u32::try_from(number).ok()
}

/// One announcement of an encrypted message on its way, narrowed.
///
/// Tracked as state and not as a row: a thread that grew a line per announcement
/// would be narrating its own plumbing.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Arriving {
    pub network: String,
    /// The peer's nick, as the wire spelled it — a routing hint, not an identity.
    pub from: String,
    pub from_did: String,
    /// The device this copy is for: our `did`, or `*` for every listed one.
    pub to: String,
    pub msgid: String,
}

/// The key an announcement and its loss share: a msgid is unique per sender.
pub fn arrival_key(from_did: &str, msgid: &str) -> String {
    format!("{from_did}/{msgid}")
}

pub fn arriving_of(payload: &Value) -> Option<Arriving> {
    let network = text(payload, "network");
    let msgid = text(payload, "msgid");
    let from_did = text(payload, "from_did");
    if network.is_empty() || msgid.is_empty() || from_did.is_empty() {
        return None;
    }
    Some(Arriving {
        network,
        from: text(payload, "from"),
        from_did,
        to: text(payload, "to"),
        msgid,
    })
}

/// A loss, narrowed. It names no nick and needs none.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Lost {
    pub network: String,
    pub from_did: String,
    pub to: String,
    pub msgid: String,
}

pub fn lost_of(payload: &Value) -> Option<Lost> {
    let network = text(payload, "network");
    let msgid = text(payload, "msgid");
    let from_did = text(payload, "from_did");
    if network.is_empty() || msgid.is_empty() || from_did.is_empty() {
        return None;
    }
    Some(Lost {
        network,
        from_did,
        to: text(payload, "to"),
        msgid,
    })
}

/// What a send the server accepted and then lost names: who it was for, which
/// message it was, and why (`202` means accepted, not delivered — §4f).
///
/// The reason is carried as the server's token (`late`, `send_failed`,
/// `session_ended`): the words are the reader's language, and the shell that
/// draws them owns that.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Dropped {
    pub network: String,
    pub target: String,
    pub msgid: String,
    pub reason: String,
}

pub fn dropped_of(payload: &Value) -> Option<Dropped> {
    let network = text(payload, "network");
    let msgid = text(payload, "msgid");
    if network.is_empty() || msgid.is_empty() {
        return None;
    }
    Some(Dropped {
        network,
        target: text(payload, "target"),
        msgid,
        reason: text(payload, "reason"),
    })
}

/// A string field, `""` when it is missing or some other kind of value.
fn text(payload: &Value, key: &str) -> String {
    payload
        .get(key)
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string()
}

/// One upload ceiling, in bytes; `None` where the operator set nothing.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UploadCaps {
    pub image: Option<u64>,
    pub document: Option<u64>,
    pub audio: Option<u64>,
    pub video: Option<u64>,
    /// `video_max_duration_seconds`: a ceiling in time beside the one in bytes.
    pub video_seconds: Option<u64>,
    /// The whole-storage ceiling, and one account's share of it.
    pub global: Option<u64>,
    pub per_user: Option<u64>,
}

/// The operator's block of `server_settings_changed`, whatever arrived.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerFacts {
    /// `auto_away.default_debounce_seconds` — the number behind «as the server decides».
    pub auto_away_default: Option<u64>,
    pub upload: Option<UploadCaps>,
    pub hosts: Vec<String>,
}

/// The operator's block, read the same way whether it came from a REST read or a
/// push. An absent block is an empty answer rather than a refusal: the pane draws
/// what it has and no ceiling is a legitimate state.
pub fn facts_of(value: &Value) -> ServerFacts {
    let empty = ServerFacts {
        auto_away_default: None,
        upload: None,
        hosts: vec![],
    };
    let Some(block) = value.as_object() else {
        return empty;
    };
    let away = block.get("auto_away").and_then(Value::as_object);
    let upload = block.get("upload").and_then(Value::as_object);
    ServerFacts {
        auto_away_default: away
            .and_then(|away| away.get("default_debounce_seconds"))
            .and_then(Value::as_u64),
        upload: upload.map(|upload| UploadCaps {
            image: bytes(upload, "image_per_file_cap_bytes"),
            document: bytes(upload, "document_per_file_cap_bytes"),
            audio: bytes(upload, "audio_per_file_cap_bytes"),
            video: bytes(upload, "video_per_file_cap_bytes"),
            video_seconds: bytes(upload, "video_max_duration_seconds"),
            global: bytes(upload, "global_cap_bytes"),
            per_user: bytes(upload, "per_user_cap_bytes"),
        }),
        hosts: block
            .get("http_host_aliases")
            .and_then(Value::as_array)
            .map(|hosts| {
                hosts
                    .iter()
                    .filter_map(Value::as_str)
                    .map(str::to_string)
                    .collect()
            })
            .unwrap_or_default(),
    }
}

fn bytes(block: &serde_json::Map<String, Value>, key: &str) -> Option<u64> {
    block.get(key).and_then(Value::as_u64)
}

/// The front-end bundle the server serves, and its version.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Bundle {
    pub hash: String,
    pub version: String,
}

/// `bundle_hash`, or `None` when the frame names neither a hash nor a version.
pub fn bundle_of(value: &Value) -> Option<Bundle> {
    let block = value.as_object()?;
    let hash = block
        .get("hash")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let version = block
        .get("version")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    (!hash.is_empty() || !version.is_empty()).then_some(Bundle { hash, version })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_setting_push_needs_its_key_and_carries_a_null_as_a_meaning() {
        // `null` says «I cleared it»; a frame without the key says nothing at all.
        assert_eq!(
            settings_push(
                "quit_part_reason_changed",
                &json!({ "quit_part_reason": null })
            ),
            Some(SettingsPush::QuitPartReason { reason: None })
        );
        assert_eq!(
            settings_push(
                "quit_part_reason_changed",
                &json!({ "kind": "quit_part_reason_changed" })
            ),
            None
        );
        assert_eq!(
            settings_push(
                "away_nick_suffix_changed",
                &json!({ "away_nick_suffix": "afk" })
            ),
            Some(SettingsPush::AwayNickSuffix {
                suffix: Some("afk".into())
            })
        );
    }

    #[test]
    fn a_debounce_is_three_states_and_a_zero_is_not_a_missing_setting() {
        let push = |value: Value| {
            settings_push(
                "auto_away_debounce_changed",
                &json!({ "auto_away_debounce_seconds": value }),
            )
        };
        assert_eq!(
            push(json!(null)),
            Some(SettingsPush::AutoAwayDebounce { seconds: None })
        );
        assert_eq!(
            push(json!(0)),
            Some(SettingsPush::AutoAwayDebounce { seconds: Some(0) })
        );
        assert_eq!(
            push(json!(600)),
            Some(SettingsPush::AutoAwayDebounce { seconds: Some(600) })
        );
        // A string where a count belongs is a server this build does not know.
        assert_eq!(push(json!("600")), None);
        assert_eq!(push(json!(-1)), None);
    }

    #[test]
    fn a_scan_is_one_of_three_shapes_and_only_an_over_scan_opens_the_door() {
        let running = scan_of("directory_progress", &json!({ "count": 42 })).expect("a scan");
        assert_eq!(running, Scan::Running { count: 42 });
        assert!(!running.can_refresh());
        let done = scan_of("directory_complete", &json!({ "total": 42 })).expect("a scan");
        assert_eq!(done, Scan::Done { total: 42 });
        assert!(done.can_refresh());
        assert_eq!(
            scan_of("directory_failed", &json!({ "reason": "timeout" })),
            Some(Scan::Failed {
                reason: "timeout".into()
            })
        );
        // A count that is not a count is not a scan.
        assert_eq!(
            scan_of("directory_progress", &json!({ "count": "42" })),
            None
        );
        assert_eq!(scan_of("directory_failed", &json!({ "reason": "" })), None);
        assert!(scan_of("message", &json!({})).is_none());
    }

    #[test]
    fn an_announcement_needs_a_network_a_sender_and_a_msgid() {
        let frame = json!({ "network": "azzurra", "from": "vjt", "from_did": "did:1",
                            "to": "*", "msgid": "m-1" });
        let arriving = arriving_of(&frame).expect("an announcement");
        assert_eq!(arriving.from, "vjt");
        assert_eq!(
            arrival_key(&arriving.from_did, &arriving.msgid),
            "did:1/m-1"
        );
        // The loss has the same key and no nick, which is why the key is the pair.
        let lost = lost_of(&frame).expect("a loss");
        assert_eq!(arrival_key(&lost.from_did, &lost.msgid), "did:1/m-1");
        assert_eq!(
            arriving_of(&json!({ "network": "azzurra", "msgid": "m-1" })),
            None
        );
    }

    #[test]
    fn a_drop_keeps_the_servers_own_reason_token() {
        // `late`, `send_failed`, `session_ended` are a closed set, and the sentence
        // belongs to the shell that shows it: hiding one behind «failed» would lose
        // the only difference the server bothered to make.
        let dropped = dropped_of(&json!({ "network": "azzurra", "target": "pluto",
                                          "msgid": "m-2", "reason": "late" }))
        .expect("a drop");
        assert_eq!(dropped.reason, "late");
        assert_eq!(dropped.target, "pluto");
        assert_eq!(dropped_of(&json!({ "network": "azzurra" })), None);
    }

    #[test]
    fn the_operators_block_is_read_once_for_a_read_and_for_a_push() {
        let facts = facts_of(&json!({
            "auto_away": { "default_debounce_seconds": 600 },
            "upload": { "image_per_file_cap_bytes": 10_485_760, "global_cap_bytes": 1_073_741_824 },
            "http_host_aliases": ["irc.example", 7],
        }));
        assert_eq!(facts.auto_away_default, Some(600));
        assert_eq!(
            facts.upload.as_ref().and_then(|u| u.image),
            Some(10_485_760)
        );
        // A cap the operator did not set is absent, not zero: zero would draw a
        // ceiling of no bytes at all.
        assert_eq!(facts.upload.as_ref().and_then(|u| u.video), None);
        assert_eq!(facts.hosts, vec!["irc.example".to_string()]);

        // No block is an empty answer rather than a refusal.
        let empty = facts_of(&json!(null));
        assert_eq!(empty.auto_away_default, None);
        assert!(empty.upload.is_none() && empty.hosts.is_empty());
    }

    #[test]
    fn a_bundle_needs_a_hash_or_a_version_and_is_never_compared_to_this_shell() {
        assert_eq!(
            bundle_of(&json!({ "hash": "abc", "version": "1.2" })),
            Some(Bundle {
                hash: "abc".into(),
                version: "1.2".into()
            })
        );
        assert_eq!(bundle_of(&json!({ "hash": "", "version": "" })), None);
        assert_eq!(bundle_of(&json!({})), None);
    }
}

/// A frame that names something rather than changing a window.
///
/// The field names are the ones the components already read, so a shell can hand
/// the digest up as it is; the tag is the wire `kind` the frame arrived with.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Frame {
    /// A whois answer: no window of its own, because the caller knows which window asked.
    #[serde(rename_all = "camelCase")]
    Whois {
        target: String,
        bundle: Value,
    },
    /// The same shape with one field fewer (`wire.ex`): `not_found` is the 406 answer.
    #[serde(rename_all = "camelCase")]
    Whowas {
        target: String,
        bundle: Value,
    },
    /// The one ephemeral answer a whole 353/366 burst drains into, as the server has it.
    #[serde(rename_all = "camelCase")]
    Names {
        network: String,
        channel: String,
        members: Vec<Value>,
    },
    #[serde(rename_all = "camelCase")]
    Who {
        target: String,
        users: Vec<Value>,
    },
    /// Twelve integers and the whole network's tally: every key that is not a
    /// number is not a count.
    #[serde(rename_all = "camelCase")]
    Lusers {
        network: String,
        counts: std::collections::BTreeMap<String, i64>,
    },
    /// A setting the operator edited elsewhere, pushed so a second device learns it.
    Setting {
        push: SettingsPush,
    },
    #[serde(rename_all = "camelCase")]
    Banlist {
        channel: String,
        mode: String,
        entries: Vec<Value>,
    },
    /// Whether the session is identified to services, and as whom.
    #[serde(rename_all = "camelCase")]
    Identity {
        network_id: u64,
        account: Option<String>,
        identified: bool,
    },
    /// `reason` is a closed set with one member, so anything else is a server this
    /// build does not know and is dropped before it gets here.
    #[serde(rename_all = "camelCase")]
    PresenceError {
        network_id: u64,
        detail: String,
    },
    /// The bundle the server serves its own webview — not this shell's version.
    Bundle {
        hash: String,
        version: String,
    },
    #[serde(rename_all = "camelCase")]
    ServerFacts {
        facts: ServerFacts,
    },
    #[serde(rename_all = "camelCase")]
    NoSuchNick {
        network: String,
        nick: String,
    },
    #[serde(rename_all = "camelCase")]
    Directory {
        network: String,
        scan: Scan,
    },
    /// The 341 is not on the wire: grappa answers `INVITE` with this frame on the user
    /// topic, named by slug, so the window is spelled in the payload.
    #[serde(rename_all = "camelCase")]
    InviteAck {
        network: String,
        channel: String,
        peer: String,
    },
    /// Consent is a REST read on purpose, so the frame says which row changed.
    #[serde(rename_all = "camelCase")]
    E2eRequest {
        network: String,
        id: u64,
        gone: bool,
    },
    #[serde(rename_all = "camelCase")]
    E2eWhole {
        network: String,
        from_did: String,
        msgid: String,
    },
    E2eArriving {
        arriving: Arriving,
    },
    E2eLost {
        lost: Lost,
    },
    /// Pairing (§4g): a rendezvous offered to the account's other devices, the
    /// doorbell that the other side posted message `seq`, and the close.
    ///
    /// The payload of a pairing message is never on the wire: it is a REST read the
    /// two sides alone can make, and this push reaches every device of the account.
    #[serde(rename_all = "camelCase")]
    PairingOffered {
        rendezvous_id: String,
        curve: String,
        expires_at: String,
    },
    #[serde(rename_all = "camelCase")]
    PairingMessage {
        rendezvous_id: String,
        seq: i64,
        from: String,
    },
    #[serde(rename_all = "camelCase")]
    PairingClosed {
        rendezvous_id: String,
        reason: String,
    },
    /// A patch for a card already on screen: the same person again, one field more.
    #[serde(rename_all = "camelCase")]
    PeerAvatar {
        network: String,
        nick: String,
        route: String,
    },
}

impl Frame {
    /// Whether the frame names nothing — a whois with no target, a `NAMES` with no
    /// channel, an id that is not one. Such a frame is dropped whole rather than
    /// opened as a card with no name on it.
    pub fn names_nothing(&self) -> bool {
        match self {
            Frame::Whois { target, .. }
            | Frame::Whowas { target, .. }
            | Frame::Who { target, .. } => target.is_empty(),
            Frame::Names {
                network, channel, ..
            } => network.is_empty() || channel.is_empty(),
            Frame::Lusers { counts, .. } => counts.is_empty(),
            Frame::Banlist { channel, .. } => channel.is_empty(),
            Frame::Identity { network_id, .. } | Frame::PresenceError { network_id, .. } => {
                *network_id == 0
            }
            Frame::Bundle { hash, version } => hash.is_empty() && version.is_empty(),
            Frame::NoSuchNick { nick, .. } => nick.is_empty(),
            Frame::InviteAck { channel, peer, .. } => channel.is_empty() || peer.is_empty(),
            Frame::E2eRequest { id, .. } => *id == 0,
            Frame::E2eWhole {
                network,
                from_did,
                msgid,
            } => network.is_empty() || from_did.is_empty() || msgid.is_empty(),
            Frame::PeerAvatar {
                network,
                nick,
                route,
            } => network.is_empty() || nick.is_empty() || route.is_empty(),
            // A rendezvous named by nothing is not one this client can show.
            Frame::PairingOffered { rendezvous_id, .. }
            | Frame::PairingMessage { rendezvous_id, .. }
            | Frame::PairingClosed { rendezvous_id, .. } => rendezvous_id.is_empty(),
            // A scan is a scan whatever the server said, and the connected set is not
            // this frame's business: `in_reply_to` is checked by the caller that asked.
            Frame::ServerFacts { .. }
            | Frame::Setting { .. }
            | Frame::Directory { .. }
            | Frame::E2eArriving { .. }
            | Frame::E2eLost { .. } => false,
        }
    }
}
