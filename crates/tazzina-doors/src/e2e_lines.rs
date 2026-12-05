//! The three E2E screens: the lines an engine pass drew, the devices an identity
//! has, and the consent table a reader answers.
//!
//! What used to be `ui/src/e2eLines.ts`, `ui/src/e2eDevices.ts` and the clock-free
//! half of `ui/src/e2eRequests.ts`. All of it is a reading of an answer this crate
//! already carries: the engine's pass, `GET …/e2e/devices`, `GET …/e2e/requests`.
//! None of it needs a DOM, a keystroke, a browser ceremony or the reader's clock, so
//! none of it belongs in a webview that redid the same classification at every render.
//!
//! The seams, each a `Value -> Value` walker in the manner of [`crate::roster`]:
//!
//! | seam | the answer it dresses | what it adds |
//! |------|----------------------|--------------|
//! | [`with_e2e_pass`] | the `e2e_engine` pass | `lines` — each already placed in its window — and `notes` |
//! | [`with_e2e_devices`] | `e2e` kind `devices` | `label` and `lastSeen` on every device |
//! | [`with_consent`] | `e2e_requests`, all five kinds | the order, and per row what it means and what it offers |
//!
//! ## The three things that deliberately do not travel here
//!
//! - **The clock.** `expires_at` is an RFC3339 string and `now` is the reader's own
//!   machine: this crate holds no date parser and no clock, and a row that has to be
//!   re-decided on every keystroke cannot wait for a command boundary. So a consent row
//!   travels with **both** readings — what it means as it arrived, and what it becomes
//!   once its deadline passes ([`with_consent`]) — and the webview's only remaining
//!   duty is the comparison `Date.parse(expires_at) <= Date.now()`. That comparison is
//!   `ui/src/e2eRequests.ts`'s `lapsed`, and it is the only thing of that file left in
//!   the webview besides the typed nick's own check.
//! - **The announcements still open.** `ui/src/e2eTraffic.ts` keeps the map of the
//!   `msgid`s that are on their way, because that map is React state fed one frame at a
//!   time by `applied.e2eArriving`, and its count is what a header chip draws. Its
//!   *readers* are not missing from Rust: they are
//!   [`tazzina_core::digest::arriving_of`], [`tazzina_core::digest::lost_of`] and
//!   [`tazzina_core::digest::dropped_of`], which is where the fold that fills those
//!   frames already reads them. The copies in the webview are gone; the tests at the
//!   bottom pin the same six cases against the Rust ones, so nothing the deleted tests
//!   said has stopped being true.
//! - **The sentences.** Every string here is a catalogue *key*; the words are in
//!   `ui/src/locales/`. The same rule holds for a dropped send's reason, which
//!   [`tazzina_core::digest::Dropped`] carries as the server's token on purpose.
//!
//! ## Why a line is placed by the frame
//!
//! A line lands where it was **sent**, not where the reader happened to be looking:
//! `network/channel` for a channel, `network/peer` for a direct message, using the ids
//! `/boot` gives a window — so a line joins a thread that already exists instead of
//! creating one this module invented. [`window_id`] is that rule, and it is why [`Line`]
//! carries its own `window`: the screen indexes by it and computes nothing.

use serde_json::{json, Map, Value};

/// The catalogue key of «a peer's master changed under a pinned nick».
pub const NOTE_ALARM: &str = "live.e2eAlarm";

/// The catalogue key of «that peer could not read what we sent».
pub const NOTE_REFUSED: &str = "live.e2eRefused";

/// The catalogue key of «this build cannot open that row».
pub const NOTE_UNREADABLE: &str = "live.e2eUnreadable";

/// The catalogue key of «an inner message this build does not draw».
pub const NOTE_UNSUPPORTED: &str = "live.e2eUnsupported";

/// The body a consent line carries: a hint at the protocol version, never a proof.
pub const CONSENT_PAYLOAD: &str = "{\"v\":2}";

/// The body a **dismissal** carries, if any: the device and the payload when the reader
/// names a device, and nothing at all otherwise.
///
/// `DELETE …/e2e/requests/:id` is two calls in one: a plain dismissal — an answer, or a
/// lapsed asking, which just goes — and a **CANCEL**, which is a line to the peer and
/// therefore needs `{from, payload}`. Half a pair is not a smaller body, it is the first
/// call, and that is the mistake this function exists to make impossible: a caller that
/// names a device gets the same one-line hint `ask` and `accept` carry, so the peer hears
/// about the withdrawal instead of waiting for an answer that never comes.
pub fn dismissal(from: Option<&str>, payload: Option<&str>) -> Option<(String, String)> {
    consent_pair(from, payload)
}

/// The body a **refusal** carries, if any: the device and the payload when the reader
/// answers from a device, and nothing at all otherwise.
///
/// A bodiless refuse is not a mistake: grappa sends it from `*`, for the user, which is
/// the one answer an account with no identity can give. A refuse that names a device is
/// a line **from that device**, and half a pair is not a smaller body — the wire reads
/// (a `from`, no payload) as no body at all, so the peer would be told «no» by nobody
/// and the device the reader chose would never appear on the line. Same rule, same
/// payload as [`dismissal`].
pub fn refusal(from: Option<&str>, payload: Option<&str>) -> Option<(String, String)> {
    consent_pair(from, payload)
}

/// A consent line's `{from, payload}` pair: the caller's payload, or the one-line hint
/// `ask` and `accept` send when it did not give one.
fn consent_pair(from: Option<&str>, payload: Option<&str>) -> Option<(String, String)> {
    let from = from?;
    Some((
        from.to_string(),
        payload.unwrap_or(CONSENT_PAYLOAD).to_string(),
    ))
}

/// The state of a request that waits for **this** reader's answer.
pub const STATE_INCOMING: &str = "incoming";

/// The state of a request this reader asked, still unanswered.
pub const STATE_OUTGOING: &str = "outgoing";

/// The state of a request that was answered yes.
pub const STATE_ACCEPTED: &str = "accepted";

/// The state of a request that was answered no.
pub const STATE_REFUSED: &str = "refused";

/// The state a **question** takes once its deadline passes: derived, never stored
/// (`CLIENT_PROTOCOL.md` §4i).
pub const STATE_EXPIRED: &str = "expired";

// ---- what the engine produced ----------------------------------------------

/// One decrypted line, ready to be drawn.
///
/// `own` means one of this account's **other** devices sent it: it is drawn as sent,
/// because it is, and showing it as received would say somebody wrote to us.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Line {
    pub network: String,
    /// The nick the line is from — or, when `own`, the nick it was sent to.
    pub peer: String,
    /// The channel it was sent to, or `None` for a direct message.
    pub channel: Option<String>,
    pub body: String,
    pub own: bool,
    pub msgid: String,
    /// The window it belongs to, already spelled the way `/boot` spells one.
    pub window: String,
}

impl Line {
    fn json(&self) -> Value {
        json!({
            "network": self.network,
            "peer": self.peer,
            "channel": self.channel,
            "body": self.body,
            "own": self.own,
            "msgid": self.msgid,
            "window": self.window,
        })
    }
}

/// The window a line belongs to: `network/channel` for a channel message,
/// `network/peer` for a direct one.
pub fn window_id(network: &str, channel: Option<&str>, peer: &str) -> String {
    format!("{network}/{}", channel.unwrap_or(peer))
}

/// The `line` effects of an engine pass, as rows.
///
/// Two rules, both about not lying:
///
/// - an **empty body** is not a line: `t: text` with nothing in it is a message a
///   person did not write, and an empty row reads as a rendering bug;
/// - `own` is a fact of the frame, not a hint about its author.
///
/// Anything that is not an `effect: "line"` object — an `ack`, a note, a shape a later
/// engine grows — is not a row here. `Value::Null` and a non-array are «no effects»,
/// not an error.
pub fn lines_of(effects: &Value) -> Vec<Line> {
    let Some(items) = effects.as_array() else {
        return Vec::new();
    };
    let mut lines = Vec::new();
    for effect in items {
        let Some(fields) = effect.as_object() else {
            continue;
        };
        if fields.get("effect").and_then(Value::as_str) != Some("line") {
            continue;
        }
        let body = text(fields, "body");
        if body.is_empty() {
            continue;
        }
        let network = text(fields, "network");
        let peer = text(fields, "peer");
        let channel = fields.get("channel").and_then(Value::as_str).map(str::to_string);
        let window = window_id(&network, channel.as_deref(), &peer);
        let own = fields.get("own").and_then(Value::as_bool).unwrap_or(false);
        let msgid = text(fields, "msgid");
        lines.push(Line { network, peer, channel, body, own, msgid, window });
    }
    lines
}

/// A sentence to draw where a line could not be, and the words to fill it.
///
/// `key` is one of [`NOTE_ALARM`], [`NOTE_REFUSED`], [`NOTE_UNREADABLE`],
/// [`NOTE_UNSUPPORTED`]; the text is the locale catalogue's.
#[derive(Debug, Clone, PartialEq)]
pub struct Note {
    pub key: &'static str,
    pub params: Map<String, Value>,
}

impl Note {
    /// One note, with the words its sentence names.
    fn of(key: &'static str, params: &[(&str, String)]) -> Self {
        let mut filled = Map::new();
        for (name, value) in params {
            filled.insert((*name).to_string(), Value::String(value.clone()));
        }
        Self { key, params: filled }
    }

    fn json(&self) -> Value {
        json!({ "key": self.key, "params": self.params })
    }
}

/// The effects that are **not** lines, as sentences.
///
/// None of the four is an error of this client: an alarm is a peer whose master
/// changed, a refusal is a peer that could not read what we sent, an unreadable row is
/// one this build cannot open, and an unsupported one is an inner message it does not
/// draw — all four are news a reader can act on. A `line` is drawn rather than said,
/// and an `ack` was consumed by the shell before this walk.
pub fn notes_of(effects: &Value) -> Vec<Note> {
    let Some(items) = effects.as_array() else {
        return Vec::new();
    };
    let mut notes = Vec::new();
    for effect in items {
        let Some(fields) = effect.as_object() else {
            continue;
        };
        let note = match fields.get("effect").and_then(Value::as_str).unwrap_or("") {
            // An alarm is the one note a reader has to act on: it names the key that
            // changed hands (`pinned`) and the one that was seen, which is what a re-pin
            // is decided about. Both travel, so the row can carry the decision.
            "alarm" => Note::of(
                NOTE_ALARM,
                &[("peer", text(fields, "peer")), ("seen", text(fields, "seen"))],
            ),
            "refused" => Note::of(
                NOTE_REFUSED,
                &[("peer", text(fields, "peer")), ("msgid", text(fields, "msgid"))],
            ),
            "unreadable" => Note::of(
                NOTE_UNREADABLE,
                &[("peer", text(fields, "peer")), ("why", text(fields, "why"))],
            ),
            "unsupported" => Note::of(NOTE_UNSUPPORTED, &[("kind", text(fields, "kind"))]),
            _ => continue,
        };
        notes.push(note);
    }
    notes
}

/// The profile an identity lives under: one E2E identity per (account, network), and
/// the server in the key so two installations never share a device.
///
/// `account` is `None` before `/me` answers, and that is a real profile — a session
/// that has not said who it is yet still has to be able to open what arrives, and a
/// suffix that changed once the name landed would be a second device.
pub fn profile_of(server: &str, account: Option<&str>, network: &str) -> String {
    format!("{server}|{}|{network}", account.unwrap_or(""))
}

/// The engine's pass, with what a screen reads already resolved.
///
/// Any object carrying an `effects` array gains:
///
/// - `lines`: the rows of [`lines_of`], each with its `window`;
/// - `notes`: the sentences of [`notes_of`], as `{key, params}`.
///
/// `effects` itself is left where it is: a shell that still wants to walk the raw
/// effects can, and this walk adds rather than replaces. Unlike
/// [`crate::roster::with_roster`] this seam is **not** for
/// [`crate::dress`](crate) — a pass is not a frame off `/boot`, and walking every
/// socket value for an `effects` key would be looking for a word nothing else uses.
pub fn with_e2e_pass(value: Value) -> Value {
    match value {
        Value::Object(mut map) => {
            if let Some(effects) = map.get("effects") {
                if effects.is_array() {
                    let lines: Vec<Value> = lines_of(effects).iter().map(Line::json).collect();
                    let notes: Vec<Value> = notes_of(effects).iter().map(Note::json).collect();
                    map.insert("lines".into(), Value::Array(lines));
                    map.insert("notes".into(), Value::Array(notes));
                }
            }
            let walked: Map<String, Value> =
                map.into_iter().map(|(key, value)| (key, with_e2e_pass(value))).collect();
            Value::Object(walked)
        }
        Value::Array(items) => Value::Array(items.into_iter().map(with_e2e_pass).collect()),
        other => other,
    }
}

// ---- the identity's devices -------------------------------------------------

/// The name a device is drawn by: the `did` grappa derived, or — for a read old
/// enough to have no `did` — the first eight characters of the key.
///
/// Eleven characters is already short, so nothing is shortened; a row with neither
/// answers `""` rather than inventing a name, and the pane says «senza nome».
pub fn device_label(device: &Value) -> String {
    let did = trimmed(device, "did");
    if !did.is_empty() {
        return did;
    }
    trimmed(device, "ed25519").chars().take(8).collect()
}

/// The key a device is recognised by, in groups of four so a person can read it back.
///
/// The `did` routes and is what `label` draws, but the key is the identity — the thing
/// the other device shows and a verification compares. A row that carried only the `did`
/// leaves «which one is that» unanswered for a device the server never named, so the key
/// travels with it. The cut is taken on **characters**, never on bytes: a value that is
/// not the base64 this function expects must not be split in the middle of one.
pub fn device_fingerprint(device: &Value) -> String {
    let key = trimmed(device, "ed25519");
    let mut out = String::with_capacity(key.len() + key.len() / 4);
    for (index, character) in key.chars().enumerate() {
        if index > 0 && index % 4 == 0 {
            out.push(' ');
        }
        out.push(character);
    }
    out
}

/// When a device was last seen reading its own inbox, or `None`.
///
/// `null` and absent are the same answer — an older server omits the field and a newer
/// one sends `null` — and neither is «just now».
pub fn last_seen(device: &Value) -> Option<String> {
    let at = trimmed(device, "last_seen_at");
    if at.is_empty() {
        None
    } else {
        Some(at)
    }
}

/// The devices, each with the two answers a screen derives from it.
///
/// Every **object** in a `devices` array gains `label` and `lastSeen`. An entry that is
/// not an object is a key of the signed list (`GET …/e2e/list` answers the same field
/// name with strings), not a device, and is left alone. Nothing is sorted: the order is
/// the server's, oldest first, and it is worth keeping — the first row is the device
/// that created the identity, and «which one do I revoke» is a question about age as
/// much as about names.
pub fn with_e2e_devices(value: Value) -> Value {
    match value {
        Value::Object(map) => {
            let walked: Map<String, Value> = map
                .into_iter()
                .map(|(key, entry)| match (key.as_str(), entry) {
                    ("devices", Value::Array(items)) => {
                        let rows = items.into_iter().map(dressed_device).collect();
                        (key, Value::Array(rows))
                    }
                    (_, entry) => (key, with_e2e_devices(entry)),
                })
                .collect();
            Value::Object(walked)
        }
        Value::Array(items) => Value::Array(items.into_iter().map(with_e2e_devices).collect()),
        other => other,
    }
}

fn dressed_device(entry: Value) -> Value {
    if !entry.is_object() {
        return entry;
    }
    let label = device_label(&entry);
    let seen = last_seen(&entry);
    let fingerprint = device_fingerprint(&entry);
    let mut entry = entry;
    if let Value::Object(fields) = &mut entry {
        fields.insert("label".into(), Value::String(label));
        fields.insert("lastSeen".into(), json!(seen));
        fields.insert("fingerprint".into(), Value::String(fingerprint));
    }
    entry
}

// ---- the consent table ------------------------------------------------------

/// The group a row is drawn in, lowest first: `0` waits for an answer, `1` waits for a
/// dismissal (a live asking, and a lapsed one), `2` is news or a word this build does
/// not know.
///
/// The rank is a fact of the **state**, which is why it can be baked into a row while
/// the clock stays in the webview: a state does not move between groups as time passes —
/// only a question stops being visible ([`hides_when_late`]).
pub fn rank(state: &str) -> u32 {
    match state {
        STATE_INCOMING => 0,
        STATE_OUTGOING | STATE_EXPIRED => 1,
        _ => 2,
    }
}

/// Whether a state can lapse at all.
///
/// A question lapses — an `incoming` one is not even listed past its deadline, and an
/// `outgoing` one becomes `expired`. An **answer** has no deadline: `accepted` and
/// `refused` are news that stay until somebody dismisses them, whenever they arrived. A
/// word this build does not know does not lapse either: guessing a deadline for it would
/// hide a row the server still holds.
pub fn lapses(state: &str) -> bool {
    matches!(state, STATE_INCOMING | STATE_OUTGOING)
}

/// The state a row has, given whether its deadline has passed.
///
/// `late` is the webview's comparison (`expires_at` against its own clock); everything
/// else — that only a question lapses, and which word it takes — is here.
pub fn state_of(state: &str, late: bool) -> &str {
    if late && lapses(state) {
        STATE_EXPIRED
    } else {
        state
    }
}

/// Whether a lapsed row disappears instead of turning «scaduta».
///
/// Only an `incoming` one: grappa stops listing it at the same moment, so a client
/// holding it from a moment ago must apply the same rule or it shows a banner that no
/// longer exists. An `outgoing` one stays and says it expired, because only the reader
/// can dismiss it.
pub fn hides_when_late(state: &str) -> bool {
    state == STATE_INCOMING
}

/// The catalogue key for a state, or `None` when the wire said something this client
/// does not know.
///
/// `None` rather than a fallback: a state a later grappa grows must render as its own
/// word, not as `expired` — a row mislabelled «scaduta» would be dismissed by somebody
/// who meant to answer it.
pub fn state_key(state: &str) -> Option<&'static str> {
    Some(match state {
        STATE_INCOMING => "shell.e2e.request.state.incoming",
        STATE_OUTGOING => "shell.e2e.request.state.outgoing",
        STATE_ACCEPTED => "shell.e2e.request.state.accepted",
        STATE_REFUSED => "shell.e2e.request.state.refused",
        STATE_EXPIRED => "shell.e2e.request.state.expired",
        _ => return None,
    })
}

/// What the reader can do with a row.
///
/// `accept` needs a **listed device** — it starts a key exchange — while `refuse` and
/// `dismiss` do not. A live `outgoing` row offers `cancel` and not `dismiss`, because
/// dismissing it is a CANCEL: a line to the peer, which is why it needs a device too.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Actions {
    pub accept: bool,
    pub refuse: bool,
    pub dismiss: bool,
    pub cancel: bool,
}

impl Actions {
    fn json(self) -> Value {
        json!({
            "accept": self.accept,
            "refuse": self.refuse,
            "dismiss": self.dismiss,
            "cancel": self.cancel,
        })
    }
}

/// What each state allows.
///
/// A lapsed asking, and an answer, just go: `dismiss`, and no line travels for it. A
/// state this build does not know takes the same branch — dismissing a row is the one
/// action that cannot be wrong about it, whereas an accept would claim consent for a
/// request this client cannot read.
pub fn actions_of(state: &str) -> Actions {
    match state {
        STATE_INCOMING => Actions { accept: true, refuse: true, dismiss: false, cancel: false },
        STATE_OUTGOING => Actions { accept: false, refuse: false, dismiss: false, cancel: true },
        _ => Actions { accept: false, refuse: false, dismiss: true, cancel: false },
    }
}

/// What a row offers once its deadline has passed.
///
/// The **word** changes — an own asking reads `expired` — but the action does not: an
/// asking past its deadline is still *withdrawn*, not archived. The deadline is the
/// reader's own clock, and a clock a few minutes fast would otherwise turn the one
/// action that tells the peer («I take it back», a `CANCEL` with `{from, payload}`) into
/// a dismissal, while the server still holds the row as `outgoing` and the peer still
/// shows the banner. Everything else lapses into a plain dismissal.
pub fn actions_when_late(state: &str) -> Actions {
    if state == STATE_OUTGOING {
        actions_of(STATE_OUTGOING)
    } else {
        actions_of(STATE_EXPIRED)
    }
}

/// The rows in the order a reader needs, not the order the table has.
///
/// The sort is **stable**, so the wire's own order survives inside a group: the table is
/// oldest first and a reorder under a finger is the one thing a list must not do.
/// Visibility is not decided here — that is the clock's — but the order is, because a
/// rank never changes with time.
pub fn ordered(rows: Vec<Value>) -> Vec<Value> {
    let mut rows = rows;
    rows.sort_by_key(|row| rank(row_state(row)));
    rows
}

/// The consent table, read for a reader: the order, and per row what it means and what
/// it offers.
///
/// Both shapes `e2e_requests` answers with are dressed — `{requests: [...]}` for the
/// read and `{request: {...}}` for a write that returns the row it wrote. Added:
///
/// - the `requests` array **ordered** by [`ordered`];
/// - on every row `rank`, `stateKey` and `actions`, which are the answers for the state
///   the wire sent;
/// - on a row that can lapse, an `expired` object — `{state, key, actions, hidden}` —
///   holding the reading to use once the reader's clock passes `expires_at`.
///
/// With that, a webview that re-renders on its own clock needs one comparison and two
/// lookups and none of the five states' rules: `late ? row.expired.key : row.stateKey`,
/// and the same on `actions`. A row with no `expired` cannot lapse. A word this build
/// does not know comes back with `stateKey: null` and the dismiss-only `actions`, so the
/// screen shows the server's own word and can still take the row away.
pub fn with_consent(value: Value) -> Value {
    match value {
        Value::Object(mut map) => {
            if let Some(Value::Array(rows)) = map.get("requests").cloned() {
                let dressed = ordered(rows).into_iter().map(consent_row).collect();
                map.insert("requests".into(), Value::Array(dressed));
            }
            if let Some(row) = map.get("request").cloned() {
                map.insert("request".into(), consent_row(row));
            }
            let walked: Map<String, Value> =
                map.into_iter().map(|(key, value)| (key, with_consent(value))).collect();
            Value::Object(walked)
        }
        Value::Array(items) => Value::Array(items.into_iter().map(with_consent).collect()),
        other => other,
    }
}

fn consent_row(row: Value) -> Value {
    let Value::Object(mut fields) = row else {
        return row;
    };
    let state = fields.get("state").and_then(Value::as_str).unwrap_or("").to_string();
    fields.insert("rank".into(), json!(rank(&state)));
    fields.insert("stateKey".into(), json!(state_key(&state)));
    fields.insert("actions".into(), actions_of(&state).json());
    if lapses(&state) {
        let late = state_of(&state, true).to_string();
        fields.insert(
            "expired".into(),
            json!({
                "state": late,
                "key": state_key(&late),
                "actions": actions_when_late(&state).json(),
                "hidden": hides_when_late(&state),
            }),
        );
    }
    Value::Object(fields)
}

// ---- helpers ----------------------------------------------------------------

/// A string field, `""` when it is missing or some other kind of value.
fn text(fields: &Map<String, Value>, key: &str) -> String {
    fields.get(key).and_then(Value::as_str).unwrap_or("").to_string()
}

/// A string field with its edges trimmed, `""` when it is absent.
fn trimmed(value: &Value, key: &str) -> String {
    value.get(key).and_then(Value::as_str).unwrap_or("").trim().to_string()
}

/// The wire's own word for a row's state, untrimmed and unguessed.
fn row_state(row: &Value) -> &str {
    row.get("state").and_then(Value::as_str).unwrap_or("")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn line_effect(over: Value) -> Value {
        let mut base = Map::new();
        base.insert("network".into(), json!("azzurra"));
        base.insert("peer".into(), json!("vjt-claude"));
        base.insert("channel".into(), Value::Null);
        base.insert("body".into(), json!("ciao"));
        base.insert("own".into(), json!(false));
        base.insert("msgid".into(), json!("m1"));
        base.insert("effect".into(), json!("line"));
        if let Value::Object(over) = over {
            for (key, value) in over {
                base.insert(key, value);
            }
        }
        Value::Object(base)
    }

    fn devices(items: Value) -> Value {
        json!({ "devices": items })
    }

    fn request(id: i64, state: &str, over: Value) -> Value {
        let mut map = Map::new();
        map.insert("id".into(), json!(id));
        map.insert("peer".into(), json!("alice"));
        map.insert("state".into(), json!(state));
        map.insert("at".into(), json!("2026-11-01T14:00:00Z"));
        map.insert("expires_at".into(), json!("2026-11-02T14:00:00Z"));
        if let Value::Object(over) = over {
            for (key, value) in over {
                map.insert(key, value);
            }
        }
        Value::Object(map)
    }

    fn ids(rows: &[Value]) -> Vec<i64> {
        rows.iter().filter_map(|row| row.get("id").and_then(Value::as_i64)).collect()
    }

    // ---- the pass, as a screen reads it -------------------------------------

    /// The whole job of `linesOf`: a `line` effect is the row, with the frame it came in
    /// as it was — and now with the window it belongs to, resolved.
    #[test]
    fn a_line_effect_becomes_the_row_to_draw() {
        let lines = lines_of(&json!([line_effect(json!({}))]));
        assert_eq!(
            lines,
            [Line {
                network: "azzurra".into(),
                peer: "vjt-claude".into(),
                channel: None,
                body: "ciao".into(),
                own: false,
                msgid: "m1".into(),
                window: "azzurra/vjt-claude".into(),
            }]
        );
    }

    /// `t: text` with nothing in it renders as a blank line, which reads as a bug in the
    /// client rather than as a message — so it is not a row. An absent body is the same
    /// answer, and a body of spaces is a body.
    #[test]
    fn an_empty_body_is_not_a_line() {
        assert!(lines_of(&json!([line_effect(json!({ "body": "" }))])).is_empty());
        assert!(lines_of(&json!([line_effect(json!({ "body": Value::Null }))])).is_empty());
        assert_eq!(lines_of(&json!([line_effect(json!({ "body": " " }))])).len(), 1);
        // And no effects at all is no rows, not an error.
        assert!(lines_of(&Value::Null).is_empty());
        assert!(lines_of(&json!({})).is_empty());
    }

    /// A copy of one of our own devices is drawn as **sent**: `own` decides the author,
    /// and the peer is the nick it went to.
    #[test]
    fn a_copy_is_kept_as_sent_because_own_decides_the_author() {
        let lines = lines_of(&json!([line_effect(
            json!({ "own": true, "peer": "carol", "body": "l ho detto io" })
        )]));
        assert!(lines[0].own);
        assert_eq!(lines[0].peer, "carol");
        // `own` is only true when the frame says so: a missing one is a message from the
        // peer, never a copy.
        assert!(!lines_of(&json!([line_effect(json!({ "own": Value::Null }))]))[0].own);
    }

    /// A line sent to a channel belongs to the channel: the peer is who wrote it, and a
    /// thread at `azzurra/vjt-claude` would be a conversation that never happened.
    #[test]
    fn a_channel_line_lands_in_the_channel_and_a_direct_one_in_the_peer() {
        let in_channel = lines_of(&json!([line_effect(json!({ "channel": "#tazzina" }))]));
        assert_eq!(in_channel[0].window, "azzurra/#tazzina");
        assert_eq!(in_channel[0].channel.as_deref(), Some("#tazzina"));
        let direct = lines_of(&json!([line_effect(json!({}))]));
        assert_eq!(direct[0].window, "azzurra/vjt-claude");
        assert_eq!(window_id("azzurra", None, "vjt-claude"), "azzurra/vjt-claude");
    }

    /// The four things that are not lines, said; and silence about the rest. The words
    /// of each sentence are the catalogue's, so only the key and the holes travel.
    #[test]
    fn the_four_notes_are_said_and_the_rest_is_silent() {
        let notes = notes_of(&json!([
            { "effect": "ack", "id": 7 },
            { "effect": "alarm", "peer": "vjt", "pinned": "aa", "seen": "bb" },
            { "effect": "refused", "peer": "vjt", "msgid": "m2" },
            { "effect": "unreadable", "peer": "vjt", "msgid": "m3", "why": "no session" },
            { "effect": "unsupported", "peer": "vjt", "kind": "file" },
        ]));
        let keys: Vec<&str> = notes.iter().map(|note| note.key).collect();
        assert_eq!(keys, [NOTE_ALARM, NOTE_REFUSED, NOTE_UNREADABLE, NOTE_UNSUPPORTED]);
        assert_eq!(
            notes[2].params,
            Map::from_iter([("peer".to_string(), json!("vjt")), ("why".to_string(), json!("no session"))])
        );
        assert_eq!(notes[3].params["kind"], json!("file"));
        // The alarm carries the key the re-pin is about, so the row can offer one.
        assert_eq!(notes[0].params["peer"], json!("vjt"));
        assert_eq!(
            notes[0].params["seen"],
            json!("bb"),
            "a re-pin needs the master the alarm saw"
        );
        // The lines are drawn, not said, and an `ack` was consumed by the shell.
        assert!(notes_of(&json!([line_effect(json!({})), { "effect": "ack", "id": 1 }])).is_empty());
        assert!(notes_of(&Value::Null).is_empty());
    }

    /// One identity per (account, network), with the server in the key; and a name not
    /// yet known is still one profile, because a suffix that changed once `/me` answered
    /// would be a second device.
    #[test]
    fn a_profile_is_server_account_and_network() {
        let server = "https://grappa.example";
        assert_eq!(profile_of(server, Some("vjt"), "azzurra"), "https://grappa.example|vjt|azzurra");
        assert_eq!(profile_of(server, None, "azzurra"), "https://grappa.example||azzurra");
    }

    /// The seam: a pass gains `lines` and `notes` and keeps the `effects` it came with,
    /// so a shell that still wants the raw array can have it.
    #[test]
    fn a_pass_arrives_with_its_lines_and_its_notes() {
        let pass = json!({
            "effects": [
                line_effect(json!({ "channel": "#tazzina" })),
                { "effect": "alarm", "peer": "vjt" },
            ],
            "acks": [3],
            "refusals": [],
        });
        let dressed = with_e2e_pass(pass);
        assert_eq!(dressed["lines"][0]["window"].as_str(), Some("azzurra/#tazzina"));
        assert_eq!(dressed["lines"][0]["channel"].as_str(), Some("#tazzina"));
        assert_eq!(dressed["notes"][0]["key"].as_str(), Some(NOTE_ALARM));
        assert_eq!(dressed["notes"][0]["params"]["peer"].as_str(), Some("vjt"));
        assert_eq!(
            dressed["notes"][0]["params"]["seen"].as_str(),
            Some(""),
            "an alarm with no key still says its peer, and says the key is empty"
        );
        assert_eq!(dressed["acks"], json!([3]));
        assert_eq!(dressed["effects"].as_array().map(Vec::len), Some(2));
        // A value that is not a pass is not touched.
        assert_eq!(with_e2e_pass(json!({ "windows": [] })), json!({ "windows": [] }));
    }

    // ---- the devices ---------------------------------------------------------

    /// The `did` grappa derived, the key it fell back to on an older read, and no name
    /// invented when a row has neither.
    #[test]
    fn the_label_is_the_did_or_the_first_eight_of_the_key() {
        let did = json!({ "did": "YcY6_-_L6m8", "ed25519": "abc" });
        assert_eq!(device_label(&did), "YcY6_-_L6m8");
        let key = json!({ "ed25519": "HSn3NEK6/JE+JxZe0ywk" });
        assert_eq!(device_label(&key), "HSn3NEK6");
        assert_eq!(device_label(&json!({})), "");
        // A blank `did` is not a name: the key decides, and then nothing does.
        assert_eq!(device_label(&json!({ "did": "  ", "ed25519": "abcdefghij" })), "abcdefgh");
    }

    /// `null` and absent are the same answer, and neither is «just now».
    #[test]
    fn last_seen_is_absent_or_null_and_never_just_now() {
        assert_eq!(last_seen(&json!({ "last_seen_at": null })), None);
        assert_eq!(last_seen(&json!({})), None);
        assert_eq!(
            last_seen(&json!({ "last_seen_at": "2026-11-30T20:28:41Z" })),
            Some("2026-11-30T20:28:41Z".to_string())
        );
    }

    /// The order is the server's, oldest first, and every device in an answer comes out
    /// with its two answers; the signed list's keys are not devices and are left alone.
    #[test]
    fn the_devices_keep_the_servers_order_and_gain_two_answers() {
        let answer = with_e2e_devices(devices(json!([
            { "did": "first", "last_seen_at": "2026-11-30T20:28:41Z" },
            { "did": "second" },
        ])));
        let rows = answer["devices"].as_array().expect("a list of devices");
        assert_eq!(rows[0]["did"].as_str(), Some("first"));
        assert_eq!(rows[1]["did"].as_str(), Some("second"));
        assert_eq!(rows[0]["label"].as_str(), Some("first"));
        assert_eq!(rows[0]["lastSeen"].as_str(), Some("2026-11-30T20:28:41Z"));
        assert!(rows[1]["lastSeen"].is_null());

        // `GET …/e2e/list` answers the same field name with keys, not devices.
        assert_eq!(with_e2e_devices(devices(json!(["k1", "k2"]))), devices(json!(["k1", "k2"])));
        // No devices at all is the answer it came in as.
        assert_eq!(with_e2e_devices(json!({})), json!({}));
        assert_eq!(with_e2e_devices(devices(json!([]))), devices(json!([])));
    }

    /// The `did` is a routing label the wire derives; the key is what a reader checks
    /// against the other device. A row has to carry both, or «which one is that» has no
    /// answer for a device the server never named.
    #[test]
    fn every_device_carries_its_key_as_a_fingerprint() {
        // The published vector: the RFC 8032 test-1 key, in groups of four.
        let key = "11qYAYKxCrfVS/7TyWQHOg7hcvPapiMlrwIaaPcHURo";
        let answer = with_e2e_devices(devices(json!([
            { "did": "If4x36FUomE", "ed25519": key },
            { "did": "noname" },
        ])));
        let rows = answer["devices"].as_array().expect("a list of devices");
        assert_eq!(
            rows[0]["fingerprint"].as_str(),
            Some("11qY AYKx CrfV S/7T yWQH Og7h cvPa piMl rwIa aPcH URo")
        );
        // A row with no key has no fingerprint — `""`, never a made-up one.
        assert_eq!(rows[1]["fingerprint"].as_str(), Some(""));

        // The cut is taken on characters, not bytes: a value that is not base64 must
        // not split a multi-byte one in half, and must not panic on it either.
        let wide = json!({ "devices": [{ "did": "d", "ed25519": "àèìòùàèìòù" }] });
        let row = with_e2e_devices(wide);
        assert_eq!(row["devices"][0]["fingerprint"].as_str(), Some("àèìò ùàèì òù"));
    }

    // ---- the dismissals ------------------------------------------------------

    /// A dismissal that names a device is a **CANCEL**, and a CANCEL is a line: the
    /// body has to travel or the peer is never told. Half a pair is not a smaller
    /// body — `DELETE …/e2e/requests/:id` is either a plain dismissal (no body) or a
    /// withdrawal (both fields), and `from` alone used to collapse to the first.
    #[test]
    fn a_dismissal_that_names_a_device_carries_the_consent_payload() {
        assert_eq!(
            dismissal(Some("If4x36FUomE"), None),
            Some(("If4x36FUomE".to_string(), CONSENT_PAYLOAD.to_string())),
            "a withdrawal with no payload would reach the peer as a dismissal"
        );
        // A payload the caller sent is kept, not replaced.
        assert_eq!(
            dismissal(Some("did"), Some("{\"v\":2,\"note\":\"x\"}")),
            Some(("did".to_string(), "{\"v\":2,\"note\":\"x\"}".to_string()))
        );
        // No device, no line: an answer or a lapsed asking just goes.
        assert_eq!(dismissal(None, None), None);
        assert_eq!(dismissal(None, Some(CONSENT_PAYLOAD)), None);
    }

    /// A refuse from a device is a line from it, and half a pair reaches the wire as
    /// none at all: the peer would be told «no» by nobody.
    #[test]
    fn a_refusal_that_names_a_device_carries_the_consent_payload() {
        assert_eq!(
            refusal(Some("If4x36FUomE"), None),
            Some(("If4x36FUomE".to_string(), CONSENT_PAYLOAD.to_string()))
        );
        assert_eq!(
            refusal(Some("did"), Some("{\"v\":2}")),
            Some(("did".to_string(), "{\"v\":2}".to_string()))
        );
        // «No», for the user, from `*`: the answer an account with no device can give.
        assert_eq!(refusal(None, None), None);
        assert_eq!(refusal(None, Some(CONSENT_PAYLOAD)), None);
    }

    // ---- the consent table ---------------------------------------------------


    /// What waits for an answer comes first, then what waits for a dismissal, then the
    /// news — whatever order the table had.
    #[test]
    fn the_order_waits_for_an_answer_first() {
        let rows = vec![
            request(1, STATE_ACCEPTED, json!({ "expires_at": Value::Null })),
            request(2, STATE_OUTGOING, json!({})),
            request(3, STATE_INCOMING, json!({})),
        ];
        assert_eq!(ids(&ordered(rows)), [3, 2, 1]);
        assert_eq!(rank(STATE_INCOMING), 0);
        assert_eq!(rank(STATE_OUTGOING), 1);
        assert_eq!(rank(STATE_EXPIRED), 1);
        assert_eq!(rank(STATE_ACCEPTED), 2);
        assert_eq!(rank(STATE_REFUSED), 2);
        // A word this build does not know is news, not a request.
        assert_eq!(rank("pending_review"), 2);
    }

    /// The sort is stable, so the wire's order survives inside a group and no row moves
    /// under a finger.
    #[test]
    fn a_group_keeps_the_wire_order() {
        let rows = [
            request(10, STATE_INCOMING, json!({})),
            request(11, STATE_INCOMING, json!({})),
            request(12, STATE_INCOMING, json!({})),
        ];
        assert_eq!(ids(&ordered(rows.to_vec())), [10, 11, 12]);
    }

    /// Accept and refuse on an incoming row; a live dismissal of our own asking is a
    /// CANCEL, because it is a line to the peer; and a lapsed asking or an answer just
    /// goes, with no line for it.
    #[test]
    fn each_state_offers_what_it_can_do() {
        assert_eq!(
            actions_of(STATE_INCOMING),
            Actions { accept: true, refuse: true, dismiss: false, cancel: false }
        );
        assert_eq!(
            actions_of(STATE_OUTGOING),
            Actions { accept: false, refuse: false, dismiss: false, cancel: true }
        );
        for state in [STATE_ACCEPTED, STATE_REFUSED, STATE_EXPIRED, "pending_review"] {
            assert_eq!(
                actions_of(state),
                Actions { accept: false, refuse: false, dismiss: true, cancel: false },
                "{state} is dismissed and nothing more"
            );
        }
    }

    /// The five states the wire has, each with the catalogue key that names it — and
    /// `None` for a word this build does not know, so the row shows the server's own word
    /// instead of a lie like «scaduta».
    #[test]
    fn the_state_keys_are_the_five_the_wire_has() {
        let keys: Vec<Option<&str>> = [
            STATE_INCOMING,
            STATE_OUTGOING,
            STATE_ACCEPTED,
            STATE_REFUSED,
            STATE_EXPIRED,
        ]
        .iter()
        .map(|state| state_key(state))
        .collect();
        assert_eq!(
            keys,
            [
                Some("shell.e2e.request.state.incoming"),
                Some("shell.e2e.request.state.outgoing"),
                Some("shell.e2e.request.state.accepted"),
                Some("shell.e2e.request.state.refused"),
                Some("shell.e2e.request.state.expired"),
            ]
        );
        assert_eq!(state_key("pending_review"), None);
    }

    /// Only a **question** lapses: an own asking past its deadline is `expired`, an answer
    /// is itself whenever it arrived. And only an `incoming` one disappears when it
    /// lapses — grappa stops listing it, so the client applies the same rule.
    #[test]
    fn only_a_question_lapses_and_only_an_incoming_hides() {
        assert_eq!(state_of(STATE_OUTGOING, true), STATE_EXPIRED);
        assert_eq!(state_of(STATE_OUTGOING, false), STATE_OUTGOING);
        assert!(lapses(STATE_INCOMING));
        // An answer has no deadline at all, whenever it arrived.
        assert_eq!(state_of(STATE_ACCEPTED, true), STATE_ACCEPTED);
        assert_eq!(state_of(STATE_REFUSED, true), STATE_REFUSED);
        // A word this build does not know is not sent to the bin by a guess.
        assert!(!lapses("pending_review"));
        assert_eq!(state_of("pending_review", true), "pending_review");

        assert!(hides_when_late(STATE_INCOMING));
        assert!(!hides_when_late(STATE_OUTGOING));
        assert!(!hides_when_late(STATE_ACCEPTED));
    }

    /// A deadline on the reader's clock must not take the CANCEL away: an asking the
    /// client now calls `expired` may still be `outgoing` on the server, and a body-less
    /// dismissal would leave the peer's banner up for ever.
    #[test]
    fn an_expired_asking_is_still_withdrawn_not_archived() {
        let rows = with_consent(json!({
            "requests": [request(5, STATE_OUTGOING, json!({}))]
        }));
        let row = &rows["requests"][0];
        // The live row, and the lapsed one, offer the same action.
        assert_eq!(row["actions"]["cancel"].as_bool(), Some(true));
        assert_eq!(
            row["expired"]["state"].as_str(),
            Some(STATE_EXPIRED),
            "the word changes"
        );
        assert_eq!(
            row["expired"]["actions"]["cancel"].as_bool(),
            Some(true),
            "the withdrawal does not: it is the only action that tells the peer"
        );
        assert_eq!(row["expired"]["actions"]["dismiss"].as_bool(), Some(false));
        assert_eq!(row["expired"]["hidden"].as_bool(), Some(false));
        // A lapsed asking is a dismissal: nothing is left to tell anybody.
        let lapsed = with_consent(json!({
            "requests": [request(6, STATE_INCOMING, json!({}))]
        }));
        assert_eq!(
            lapsed["requests"][0]["expired"]["actions"]["dismiss"].as_bool(),
            Some(true)
        );
        assert_eq!(
            lapsed["requests"][0]["expired"]["actions"]["cancel"].as_bool(),
            Some(false)
        );
    }

    /// The consent body is a hint, not a proof: the protocol version and nothing else.
    #[test]
    fn the_consent_payload_is_a_hint() {
        let parsed: Value = serde_json::from_str(CONSENT_PAYLOAD).expect("a JSON object");
        assert_eq!(parsed, json!({ "v": 2 }));
    }

    /// The seam, end to end: the read's rows arrive ordered and read, the write's single
    /// row too, and a row that can lapse carries the reading to use once it has.
    #[test]
    fn the_consent_table_arrives_ordered_and_read() {
        let answer = json!({
            "requests": [
                request(1, STATE_ACCEPTED, json!({ "expires_at": Value::Null })),
                request(2, STATE_OUTGOING, json!({})),
                request(3, STATE_INCOMING, json!({})),
            ]
        });
        let dressed = with_consent(answer);
        let rows = dressed["requests"].as_array().expect("a table");
        assert_eq!(ids(rows), [3, 2, 1]);

        // The incoming one: what it is now, and what it becomes once it lapses.
        assert_eq!(rows[0]["rank"].as_u64(), Some(0));
        assert_eq!(rows[0]["stateKey"].as_str(), Some("shell.e2e.request.state.incoming"));
        assert_eq!(rows[0]["actions"]["accept"].as_bool(), Some(true));
        assert_eq!(rows[0]["expired"]["state"].as_str(), Some(STATE_EXPIRED));
        assert_eq!(rows[0]["expired"]["key"].as_str(), Some("shell.e2e.request.state.expired"));
        assert_eq!(rows[0]["expired"]["actions"]["dismiss"].as_bool(), Some(true));
        assert_eq!(rows[0]["expired"]["actions"]["cancel"].as_bool(), Some(false));
        assert_eq!(rows[0]["expired"]["hidden"].as_bool(), Some(true));

        // The own asking: it lapses, and it stays there to be dismissed.
        assert_eq!(rows[1]["actions"]["cancel"].as_bool(), Some(true));
        assert_eq!(rows[1]["expired"]["hidden"].as_bool(), Some(false));

        // An answer has no deadline, so no `expired` at all.
        assert_eq!(rows[2]["stateKey"].as_str(), Some("shell.e2e.request.state.accepted"));
        assert!(rows[2].get("expired").is_none());

        // A write answers `{request: …}`: one row, dressed the same way.
        let written = with_consent(json!({ "request": request(9, STATE_INCOMING, json!({})) }));
        assert_eq!(written["request"]["stateKey"].as_str(), Some("shell.e2e.request.state.incoming"));
        assert_eq!(written["request"]["rank"].as_u64(), Some(0));

        // A word this build does not know: no key, and the one action that cannot be
        // wrong about it.
        let unknown = with_consent(json!({ "requests": [request(4, "pending_review", json!({}))] }));
        assert!(unknown["requests"][0]["stateKey"].is_null());
        assert_eq!(unknown["requests"][0]["actions"]["dismiss"].as_bool(), Some(true));
        assert!(unknown["requests"][0].get("expired").is_none());

        // Not a consent answer: untouched.
        assert_eq!(with_consent(json!({ "windows": [] })), json!({ "windows": [] }));
    }

    // ---- the announcements, which were already read in `digest` -------------

    /// The six cases `ui/src/e2eTraffic.test.ts` used to pin about the frames themselves —
    /// an announcement, a loss, their shared key — are pinned by
    /// [`tazzina_core::digest`], where the fold that fills `applied.e2eArriving` already
    /// calls them. Repeated here so that deleting the webview's copies is on the record:
    /// if one of these stops being true, the screen that draws the news has lost
    /// something.
    #[test]
    fn an_announcement_and_a_loss_are_read_by_the_fold_that_ships_them() {
        use tazzina_core::digest;

        // «carries the peer, the two devices and the msgid — and no text»
        let frame = json!({ "kind": "e2e_incoming", "network": "azzurra", "from": "vjt-claude",
                            "from_did": "AaZaARRDyBk", "to": "*", "msgid": "q83vEjRWeJA" });
        let arriving = digest::arriving_of(&frame).expect("an announcement");
        assert_eq!(arriving.network, "azzurra");
        assert_eq!(arriving.from, "vjt-claude");
        assert_eq!(arriving.from_did, "AaZaARRDyBk");
        assert_eq!(arriving.to, "*");
        assert_eq!(arriving.msgid, "q83vEjRWeJA");

        // «refuses a frame without the three fields it cannot do without»
        let no_msgid = json!({ "network": "azzurra", "from_did": "x", "msgid": "" });
        assert_eq!(digest::arriving_of(&no_msgid), None);
        assert_eq!(digest::arriving_of(&json!({ "network": "azzurra", "msgid": "m" })), None);
        assert_eq!(digest::arriving_of(&Value::Null), None);

        // «is keyed by sender and msgid together, because a msgid is per sender»
        assert_eq!(digest::arrival_key("aa", "m1"), "aa/m1");

        // «reads a loss without a nick, because the server no longer has one»
        let loss = json!({ "kind": "e2e_incoming_lost", "network": "azzurra",
                           "from_did": "aa", "to": "*", "msgid": "m1" });
        let lost = digest::lost_of(&loss).expect("a loss");
        assert_eq!(lost.network, "azzurra");
        assert_eq!(lost.from_did, "aa");
        assert_eq!(lost.to, "*");
        assert_eq!(lost.msgid, "m1");
        assert_eq!(digest::arrival_key(&lost.from_did, &lost.msgid), "aa/m1");
    }

    /// The two cases about an `e2e_send_dropped`: the peer, the msgid and why — and a
    /// frame with no msgid is no drop, because there is nothing to correlate it with.
    #[test]
    fn a_drop_names_the_peer_and_keeps_the_servers_reason_token() {
        use tazzina_core::digest;

        let dropped = digest::dropped_of(&json!({
            "kind": "e2e_send_dropped", "network": "azzurra", "target": "vjt-claude",
            "msgid": "Zm9vYmFyMDE", "reason": "late"
        }))
        .expect("a drop");
        assert_eq!(dropped.network, "azzurra");
        assert_eq!(dropped.target, "vjt-claude");
        assert_eq!(dropped.msgid, "Zm9vYmFyMDE");
        // The token is the server's and stays verbatim: the words are the shell's.
        assert_eq!(dropped.reason, "late");

        let no_msgid = json!({ "kind": "e2e_send_dropped", "network": "azzurra", "target": "vjt" });
        assert_eq!(digest::dropped_of(&no_msgid), None);
    }
}
