//! The REST half: resources are read (and written) over plain HTTPS.
//!
//! Two habits are baked in because the contract asks for them:
//!
//! - **`X-Grappa-Client-Id`, a UUID v4 per installation.** The server's `:api`
//!   pipeline reads it on every request, login included, and derives a
//!   per-(client, network) cap from it.
//! - **Cold boot is two requests, flat in the size of the account**: `GET /boot`
//!   for networks + channels + newest page per channel, `GET /me` for read
//!   cursors, unread counts and the badge. Fanning out one request per channel
//!   is how a reverse proxy answers 503 to a client that looked fine locally.

use std::sync::OnceLock;

use reqwest::{Client, RequestBuilder};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use thiserror::Error;
use url::Url;

use crate::proto::ServerConfig;
use crate::wire::{Boot, Directory, Featured, Me, Row, Subject};

/// The header the server's `:api` pipeline reads on every request.
pub const CLIENT_ID_HEADER: &str = "x-grappa-client-id";

/// One installation id per process. The server binds a TOTP challenge to the
/// `x-grappa-client-id` that asked for it (measured: a verify under a different
/// id answers 401 `invalid_two_factor`), so a shell that mints a fresh id per
/// request could never answer its own challenge.
pub fn installation_id() -> &'static str {
    static ID: OnceLock<String> = OnceLock::new();
    ID.get_or_init(|| uuid::Uuid::new_v4().to_string())
}

#[derive(Debug, Error)]
pub enum RestError {
    #[error(transparent)]
    Transport(#[from] reqwest::Error),
    #[error(transparent)]
    Url(#[from] url::ParseError),
    #[error("base64 non valido: {0}")]
    BadBase64(#[from] base64::DecodeError),
    #[error("{0}")]
    Api(ApiError),
}

impl RestError {
    /// Every layer of the failure, joined with «: ».
    ///
    /// `Display` stops at the outermost sentence («error sending request for url
    /// (…)»), which names the request and nothing about why it failed: a name
    /// that does not resolve, a port with nobody on it and an expired
    /// certificate all reach the door as the same line. The cause chain already
    /// says which one it is; this refuses to throw it away.
    pub fn detail(&self) -> String {
        detail(self)
    }
}

/// The layers of an error, from the outermost to the root cause.
pub fn detail(error: &(dyn std::error::Error + 'static)) -> String {
    let mut text = error.to_string();
    let mut source = std::error::Error::source(error);
    while let Some(cause) = source {
        text.push_str(": ");
        text.push_str(&cause.to_string());
        source = std::error::Error::source(cause);
    }
    text
}

/// A non-2xx answer, kept in the shape the contract documents.
#[derive(Debug, Clone, PartialEq)]
pub struct ApiError {
    pub status: u16,
    /// The `error` token, when the body carries one (`invalid_credentials`,
    /// `client_token_scope`, `upgrade_required`, …).
    pub code: Option<String>,
    pub body: Value,
    /// `retry_after_ms` from the body, or `Retry-After` from the headers.
    pub retry_after_ms: Option<u64>,
}

impl ApiError {
    pub fn is(&self, code: &str) -> bool {
        self.code.as_deref() == Some(code)
    }

    /// A bad credential: fix it, do not retry.
    pub fn is_bad_credential(&self) -> bool {
        self.status == 401 && self.is("invalid_credentials")
    }

    /// The credential is a per-client token and this surface needs a browser
    /// session. Neither a 401 nor a transient failure; retrying cannot help.
    pub fn is_client_token_scope(&self) -> bool {
        self.status == 403 && self.is("client_token_scope")
    }

    /// The socket upgrade floor. Distinct from a 403: upgrade the client.
    pub fn is_upgrade_required(&self) -> bool {
        self.status == 426
    }

    /// The `(protocol_version, min_protocol_version)` a 426 body names.
    pub fn protocol_floor(&self) -> Option<(u32, u32)> {
        let version = self.body.get("protocol_version")?.as_u64()? as u32;
        let floor = self.body.get("min_protocol_version")?.as_u64()? as u32;
        Some((version, floor))
    }
}

impl std::fmt::Display for ApiError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "http {} ", self.status)?;
        if let Some(code) = &self.code {
            write!(f, "`{code}` ")?;
        }
        write!(f, "{}", self.body)
    }
}

#[derive(Debug, Clone, Deserialize)]
pub struct Login {
    pub token: String,
    #[serde(default)]
    pub subject: Option<Subject>,
}

/// One step of the sign-in: the account's token, or a TOTP challenge waiting
/// for its code. Measured on grappa: the 202 body is
/// `{"two_factor_required": true, "challenge_token": "…"}`, no `error` field.
#[derive(Debug, Clone)]
pub enum LoginStep {
    Done(Login),
    Totp { challenge_token: String },
    /// The second factor is a **passkey**, not a code: the answer carries the
    /// WebAuthn options instead of a challenge token, and the assertion is posted to
    /// `/auth/passkeys/second-factor` (`auth_controller.ex`, `passkey_second_factor/2`).
    ///
    /// The options are kept as the [`Value`] the server sent, not decoded into a
    /// struct: they are the browser's `PublicKeyCredentialRequestOptions` with
    /// base64url strings, and a client that re-shaped them would be inventing a
    /// second format for the same thing.
    Passkey { options: Value },
}

/// One per-key setting of `/me/settings/*`, with both of its spellings.
///
/// The path spells the key with dashes and the body spells it with underscores,
/// so each variant carries both: a client that derives one from the other writes
/// nothing and is told `200`, which is the failure this type exists to make
/// impossible.
///
/// `NotificationPrefs` is the odd one out — a nine-key map (five booleans, two
/// whitelists, one mute map, one sound name) rather than a scalar — but it rides
/// the same envelope, so it rides the same door.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Setting {
    /// `nick` | `host` | `user_host`: what `/kb` and the member menu build.
    BanMaskForm,
    /// `null` = no preference, `0` = off, else seconds (1…86 400).
    AutoAwayDebounce,
    /// What the bouncer says when IT marks the subject away.
    AutoAwayReason,
    /// Appended to the nick while that away is held (`<nick>-away`).
    AwayNickSuffix,
    /// The remembered QUIT/PART message; `""` and `null` both clear it.
    QuitPartReason,
    /// The nine-key notification map (`UserSettings.notification_prefs/0`).
    NotificationPrefs,
}

impl Setting {
    pub fn path(self) -> &'static str {
        match self {
            Setting::BanMaskForm => "/me/settings/ban-mask-form",
            Setting::AutoAwayDebounce => "/me/settings/auto-away-debounce-seconds",
            Setting::AutoAwayReason => "/me/settings/auto-away-reason",
            Setting::AwayNickSuffix => "/me/settings/away-nick-suffix",
            Setting::QuitPartReason => "/me/settings/quit-part-reason",
            Setting::NotificationPrefs => "/me/settings/notification-prefs",
        }
    }

    pub fn field(self) -> &'static str {
        match self {
            Setting::BanMaskForm => "ban_mask_form",
            Setting::AutoAwayDebounce => "auto_away_debounce_seconds",
            Setting::AutoAwayReason => "auto_away_reason",
            Setting::AwayNickSuffix => "away_nick_suffix",
            Setting::QuitPartReason => "quit_part_reason",
            Setting::NotificationPrefs => "notification_prefs",
        }
    }

    /// The name a shell's control line uses, so the two shells spell one word.
    pub fn name(self) -> &'static str {
        match self {
            Setting::BanMaskForm => "ban_mask_form",
            Setting::AutoAwayDebounce => "auto_away_debounce",
            Setting::AutoAwayReason => "auto_away_reason",
            Setting::AwayNickSuffix => "away_nick_suffix",
            Setting::QuitPartReason => "quit_part_reason",
            Setting::NotificationPrefs => "notification_prefs",
        }
    }

    /// The setting a control line names, or `None` for a word this core has not
    /// heard — a shell answers that, it does not guess a key.
    pub fn from_name(name: &str) -> Option<Setting> {
        Some(match name {
            "ban_mask_form" => Setting::BanMaskForm,
            "auto_away_debounce" => Setting::AutoAwayDebounce,
            "auto_away_reason" => Setting::AutoAwayReason,
            "away_nick_suffix" => Setting::AwayNickSuffix,
            "quit_part_reason" => Setting::QuitPartReason,
            "notification_prefs" => Setting::NotificationPrefs,
            _ => return None,
        })
    }
}

/// The three words `ban-mask-form` accepts.
pub const BAN_MASK_FORMS: &[&str] = &["nick", "host", "user_host"];

/// One theme as `/themes` and `/me/theme` carry it.
///
/// `payload` stays raw: the tokens are a closed vocabulary (`colors` with 27
/// hexes, `font_family`, `background`), and a client that decoded them into a
/// struct would drop the next token the server adds. What this client *reads* is
/// `payload.colors` — see `serverTheme.ts`, which projects the vocabulary onto
/// this shell's tokens and ignores the rest.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ThemeSlot {
    pub id: i64,
    pub name: String,
    #[serde(default)]
    pub author: Option<String>,
    #[serde(default)]
    pub built_in: bool,
    #[serde(default)]
    pub published: bool,
    #[serde(default)]
    pub apply_count: i64,
    /// How many people are using it right now (`Themes.count_theme_usage/1`).
    #[serde(default)]
    pub in_use: i64,
    #[serde(default)]
    pub mine: bool,
    #[serde(default)]
    pub payload: Value,
    #[serde(default)]
    pub inserted_at: Option<String>,
}

/// One row of `GET /networks/:slug/e2e/requests` — the consent table.
///
/// `state` is the wire's word, kept verbatim: `incoming`, `outgoing`, `accepted`,
/// `refused`, `expired`. `payload` is the peer's opaque string, `null` on one of
/// your own askings (grappa keeps no copy of what you sent), and `expires_at` is
/// `null` on an answer — an answer has no deadline and waits until a client
/// dismisses it.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct E2eRequest {
    pub id: i64,
    pub peer: String,
    pub state: String,
    #[serde(default)]
    pub payload: Option<String>,
    #[serde(default)]
    pub at: Option<String>,
    #[serde(default)]
    pub expires_at: Option<String>,
}

/// `GET /networks/:slug/e2e/requests` — the table, wrapped, oldest first.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct E2eRequests {
    pub requests: Vec<E2eRequest>,
}

/// `POST /networks/:slug/e2e/requests` — the row the asking wrote, `202`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct E2eRequestReply {
    pub request: E2eRequest,
}

/// `POST /themes/background` — the slug the stored image answers with.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ThemeBackground {
    pub image_id: String,
}

/// `GET /themes` — the gallery, wrapped (`{themes: [...]}`).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ThemesView {
    #[serde(default)]
    pub themes: Vec<ThemeSlot>,
}

/// `GET/PUT /me/theme` — the active pair, either slot `null`.
///
/// `light` and `dark` are separate slots because a theme is chosen per scheme:
/// the reader who picks one gets it on both only if the server stores it twice.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ActiveTheme {
    #[serde(default)]
    pub light: Option<ThemeSlot>,
    #[serde(default)]
    pub dark: Option<ThemeSlot>,
}

/// The answer of `POST /api/uploads`. The `url` carries the server's own
/// public origin, which is not necessarily the address the reader typed.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Upload {
    pub url: String,
    pub slug: String,
    #[serde(default)]
    pub expires_at: Option<String>,
}

/// One row of `GET /networks/:slug/notify`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NotifyEntry {
    pub network_id: u64,
    pub nick: String,
    #[serde(default)]
    pub added_at: Option<String>,
}

/// The watch list of one network, plus the presence the server already knows:
/// measured `{"entries": [{network_id, nick, added_at}], "presence": {"ax":
/// "offline"}}`. The live truth arrives on the user topic (`notify_list`,
/// `presence_snapshot`, `presence_changed`); this is the cold read and the
/// write path's answer.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NotifyState {
    #[serde(default)]
    pub entries: Vec<NotifyEntry>,
    #[serde(default)]
    pub presence: std::collections::HashMap<String, String>,
}

/// One allowed vhost in the self-service view (`user_settings_json.ex`).
///
/// `name` is the reverse-DNS label, resolved server-side and never persisted, so
/// it is always a string — falling back to the raw `address` when no PTR record
/// exists. `granted` separates a subject-specific grant from the pool everyone
/// may use, and `in_pool` says whether the address is in that pool at all.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VhostOption {
    pub address: String,
    #[serde(default)]
    pub in_pool: bool,
    #[serde(default)]
    pub granted: bool,
    #[serde(default)]
    pub name: String,
}

/// `GET/PUT /me/settings/vhost` — what the subject may bind, and what it chose.
///
/// `selection` is a list of addresses, not a single one: a source-bind can list
/// candidates in the order the network should try them.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct VhostView {
    #[serde(default)]
    pub available: Vec<VhostOption>,
    #[serde(default)]
    pub selection: Vec<String>,
}

/// The alias map of one identity: `name → expansion`, as
/// `user_settings_json.ex` renders it (`{aliases: {…}}`, an empty map when none
/// was ever defined).
///
/// The server only normalises and validates the **shape** (lower-cased names,
/// trimmed expansions, a count cap): expanding an alias is the client's job, and
/// this crate keeps the map as data for that.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct AliasMap {
    #[serde(default)]
    pub aliases: std::collections::BTreeMap<String, String>,
}

/// Where a network can be put: awake upstream, or parked with a QUIT reason.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ConnectionState {
    Connected,
    Parked,
}

impl ConnectionState {
    /// The wire spelling `parse_connection_state/1` accepts, and nothing else.
    pub fn as_str(self) -> &'static str {
        match self {
            ConnectionState::Connected => "connected",
            ConnectionState::Parked => "parked",
        }
    }
}

/// The three identity fields, each optional: omitted is «leave it», `""` is
/// «clear it».
///
/// `skip_serializing_if` is the whole point: a `null` would be a value the
/// server has to refuse, and a missing key is the request that means «non
/// toccare».
#[derive(Debug, Clone, Default, Serialize)]
pub struct IdentityChange {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub nick: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ident: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub realname: Option<String>,
}

/// The five CTCP USERINFO fields, same omit-versus-blank contract as
/// [`IdentityChange`].
#[derive(Debug, Clone, Default, Serialize)]
pub struct ProfileChange {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub age: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub gender: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub location: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub languages: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub custom: Option<String>,
}

/// One `(subject, network)` credential, as `credential_to_json/1` renders it.
///
/// The same row `/boot` is built from, which is why every settings write answers
/// with it: a client that saved something can draw the saved value instead of
/// its own guess.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Credential {
    pub network: String,
    #[serde(default)]
    pub nick: Option<String>,
    #[serde(default)]
    pub ident: Option<String>,
    #[serde(default)]
    pub realname: Option<String>,
    #[serde(default)]
    pub sasl_user: Option<String>,
    #[serde(default)]
    pub auth_method: Option<String>,
    #[serde(default)]
    pub auth_command_template: Option<String>,
    #[serde(default)]
    pub autojoin_channels: Vec<String>,
    #[serde(default)]
    pub connection_state: Option<String>,
    #[serde(default)]
    pub connection_state_reason: Option<String>,
    #[serde(default)]
    pub connection_state_changed_at: Option<String>,
    // The CTCP USERINFO profile is un-prefixed on the wire; the `profile_`
    // prefix is a storage column, not a name a client should learn.
    #[serde(default)]
    pub age: Option<String>,
    #[serde(default)]
    pub gender: Option<String>,
    #[serde(default)]
    pub location: Option<String>,
    #[serde(default)]
    pub languages: Option<String>,
    #[serde(default)]
    pub custom: Option<String>,
    #[serde(default)]
    pub keep_nick: bool,
    #[serde(default)]
    pub avatar_url: Option<String>,
    #[serde(default)]
    pub inserted_at: Option<String>,
    #[serde(default)]
    pub updated_at: Option<String>,
}

/// One row of `GET /networks`, as `network_with_nick_to_json/4` renders it.
///
/// Not a [`Credential`]: the list row carries the network's own id, slug and
/// A peer's cached avatar, in the one shape both shells hand a webview.
///
/// Bytes travel base64 for the same reason an upload's do: the webview and the
/// desktop shell send and receive one shape, and neither has to grow a binary
/// door of its own.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PeerAvatar {
    /// The mime from `content-type`. The route also sends `nosniff`, so this
    /// header is the truth about the bytes and sniffing them would invent a
    /// second opinion.
    pub mime: String,
    pub data_b64: String,
}

/// `services_flavor`, adds the live connection, and omits the SASL and autojoin
/// columns. It does carry the whole settings surface — identity, profile,
/// `keep_nick` — which is why the settings screen can open on real values
/// instead of asking the writer to guess them.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct NetworkRow {
    /// `user` or `visitor`: the same row serving the two subject kinds.
    #[serde(default)]
    pub kind: Option<String>,
    #[serde(default)]
    pub id: Option<i64>,
    pub slug: String,
    #[serde(default)]
    pub services_flavor: Option<String>,
    /// The **live** nick when a session is up, the credential's otherwise.
    #[serde(default)]
    pub nick: Option<String>,
    #[serde(default)]
    pub ident: Option<String>,
    #[serde(default)]
    pub realname: Option<String>,
    #[serde(default)]
    pub connection_state: Option<String>,
    #[serde(default)]
    pub connection_state_reason: Option<String>,
    #[serde(default)]
    pub connection_state_changed_at: Option<String>,
    #[serde(default)]
    pub connection: Option<serde_json::Value>,
    #[serde(default)]
    pub age: Option<String>,
    #[serde(default)]
    pub gender: Option<String>,
    #[serde(default)]
    pub location: Option<String>,
    #[serde(default)]
    pub languages: Option<String>,
    #[serde(default)]
    pub custom: Option<String>,
    #[serde(default)]
    pub keep_nick: bool,
    #[serde(default)]
    pub avatar_url: Option<String>,
    #[serde(default)]
    pub inserted_at: Option<String>,
    #[serde(default)]
    pub updated_at: Option<String>,
}

/// The perform surface of one network, as `networks_json.ex` renders it.
///
/// `perform_list` is one **string**, newline-separated: the lines are raw IRC
/// text run server-side at 001, before the built-in identify and autojoin, and
/// the server never parses them into a list. `oper_pass` is write-only, so the
/// only thing a reader can know about it is whether one is stored.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Perform {
    #[serde(default)]
    pub perform_list: Option<String>,
    #[serde(default)]
    pub oper_pass_set: bool,
}

/// `GET/PUT /networks/:slug/server_pass` — the registration secret, as the wire
/// reports it: **set-ness only**, never the value.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ServerPass {
    #[serde(default)]
    pub server_pass_set: bool,
}

/// `GET/PUT /me/settings/upload-ttl-seconds` — `{upload_ttl_seconds}`.
///
/// `None` is not «unknown»: it is the sentinel that means «the host's default»,
/// and it travels as a JSON `null` in both directions.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct UploadTtl {
    #[serde(default)]
    pub upload_ttl_seconds: Option<u32>,
}

/// `GET/PUT /me/settings/show-peer-profiles` — one switch, and the server's own
/// default is `false`.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ShowPeerProfiles {
    #[serde(default)]
    pub show_peer_profiles: bool,
}

/// `GET/PUT /me/settings/upload-confirm-enabled` — one switch, default `false`.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct UploadConfirm {
    #[serde(default)]
    pub upload_confirm_enabled: bool,
}

/// The closed sets `display_prefs` validates against (`Grappa.UserSettings`).
///
/// They cross a JSON boundary as **strings** — the server bans `String.to_atom/1`
/// on user input — so the client keeps them as strings too and never invents a
/// fourth spelling for `hm`.
pub const DISPLAY_TIME_FORMATS: [&str; 2] = ["hms", "hm"];
pub const DISPLAY_DATE_FORMATS: [&str; 4] = ["auto", "dmy", "mdy", "ymd"];
pub const DISPLAY_PRESENCE_VALUES: [&str; 2] = ["show", "hide"];

/// `GET/PUT /me/settings/display-prefs` — the eight keys of §8a (§449).
///
/// A **full-map** surface on purpose: the `PUT` replaces the whole blob, so a
/// client that only honours some keys must send the others back as it read them
/// or it would quietly erase another device's settings. That is what
/// `presence_filter` makes unavoidable and what the panes below rely on.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DisplayPrefs {
    /// `hms` or `hm`.
    pub time_format: String,
    pub colored_nicklist: bool,
    /// Channel → `show` / `hide`. A key that is **absent** is the third state
    /// («the size default»), and it is never flattened into one of the two.
    #[serde(default)]
    pub presence_filter: std::collections::BTreeMap<String, String>,
    pub show_bottom_bar: bool,
    pub strip_formatting: bool,
    pub show_event_badge: bool,
    pub bold_mentions: bool,
    /// `auto`, `dmy`, `mdy` or `ymd`.
    pub date_format: String,
}

impl Default for DisplayPrefs {
    /// The server's own defaults (`UserSettings.default_display_prefs/0`), for a
    /// subject who has never written the blob: a client that opened a form on
    /// zeros would write down a configuration nobody chose.
    fn default() -> Self {
        Self {
            time_format: "hms".into(),
            colored_nicklist: false,
            presence_filter: std::collections::BTreeMap::new(),
            show_bottom_bar: true,
            strip_formatting: false,
            show_event_badge: false,
            bold_mentions: true,
            date_format: "auto".into(),
        }
    }
}

/// The envelope both display-prefs routes answer with.
///
/// `persisted` is not decoration: it is how a client tells «never written» from
/// «written and equal to the defaults», which is the difference between seeding
/// the blob once and clobbering another device's configuration.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct DisplayPrefsView {
    pub display_prefs: DisplayPrefs,
    #[serde(default)]
    pub persisted: bool,
}

/// `GET …/dcc_offers` — the offers a session is holding, in the same shape the
/// live `dcc_offer` event carries.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct DccOffers {
    #[serde(default)]
    pub offers: Vec<DccOffer>,
}

/// One inbound `DCC SEND` waiting for consent (`CLIENT_PROTOCOL.md` §4b).
///
/// Every field beyond the handle is tolerant on the way in: an unknown one is
/// ignored, and a missing one is not a reason to drop the banner — the prompt says
/// «alice offers holiday.jpg», and a client that refused to draw it because a
/// field it does not use was absent would leave the peer unanswered.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct DccOffer {
    /// The handle both answers take. Not the address, not the file.
    pub offer_id: String,
    /// The nick offering, as the peer wrote it.
    #[serde(default)]
    pub from: Option<String>,
    #[serde(default)]
    pub filename: Option<String>,
    #[serde(default)]
    pub size: Option<u64>,
    /// Where to **draw** the prompt: very often `$server`, because a CTCP from a
    /// stranger mints no window (§4b). Never a window to create.
    #[serde(default)]
    pub channel: Option<String>,
    #[serde(default)]
    pub network: Option<String>,
}

/// `GET`/`PUT …/dcc-auto-accept` — the per-network opt-in of `CLIENT_PROTOCOL.md`
/// §4c.
///
/// One key, and it is not the whole gate: `enabled` means *auto-accept from peers
/// this network already has a conversation with*, and the server holds the other
/// half. A client that drew the switch as «accept every file» would be promising
/// something the wire never offered, so the copy around it has to say which
/// peers qualify.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct DccAutoAccept {
    #[serde(default)]
    pub enabled: bool,
}

/// `GET /push/vapid-public-key` — the key a browser hands to
/// `PushManager.subscribe({applicationServerKey})`.
///
/// Unauthenticated by design: the SPA registers a subscription before anyone logs
/// in, and the key is published material per the W3C Push spec. Read as a string
/// field rather than a decoded blob — what the client does with it is the
/// browser's business, and `public_key` is the only name on the wire.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct VapidKey {
    #[serde(default)]
    pub public_key: String,
}

/// One registered push device, as `GET /push/subscriptions` lists it.
///
/// A **summary**, not the subscription: the endpoint and the keys never come back,
/// so a client cannot re-derive another device's credentials from the list. Every
/// field but `id` is optional because the list is a device roster first —
/// `user_agent` is best-effort at the server and `label` is only there once
/// somebody renamed the row (#964).
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct PushDevice {
    pub id: serde_json::Value,
    /// `webpush` or `unifiedpush`: which door the device registered through. The
    /// delivery path never branches on it, but the roster shows it.
    #[serde(default)]
    pub provider: Option<String>,
    #[serde(default)]
    pub user_agent: Option<String>,
    #[serde(default)]
    pub label: Option<String>,
    #[serde(default)]
    pub created_at: Option<String>,
    #[serde(default)]
    pub last_used_at: Option<String>,
}

/// The answer to `POST /push/subscriptions`: `201 {id, created_at}`, and nothing
/// else — the endpoint and the keys are not echoed, the same reason the roster does
/// not carry them.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct PushCreated {
    pub id: serde_json::Value,
    #[serde(default)]
    pub created_at: Option<String>,
}

/// The device roster: `{"subscriptions": [...]}`. An empty list is a real answer
/// — an account that never opted in — and not the same thing as a refusal.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct PushDevices {
    #[serde(default)]
    pub subscriptions: Vec<PushDevice>,
}

/// One registered E2E device, as `GET …/e2e/devices` lists it: the id block plus
/// the two instants grappa keeps.
///
/// `last_seen_at` is when that device last read its own inbox (protocol 56), and
/// `inserted_at` when grappa first registered it (protocol 57) — both ISO 8601, and
/// both absent from a server older than the number beside them.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct E2eDevice {
    #[serde(default)]
    pub did: Option<String>,
    #[serde(default)]
    pub ed25519: Option<String>,
    #[serde(default)]
    pub curve25519: Option<String>,
    #[serde(default)]
    pub last_seen_at: Option<String>,
    #[serde(default)]
    pub inserted_at: Option<String>,
}

/// `GET …/e2e/devices` — the account's devices on one network, oldest first.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct E2eDevices {
    #[serde(default)]
    pub devices: Vec<E2eDevice>,
}

/// One queued message, as the device's inbox holds it: the same shape the live
/// `e2e_message` event carries, because the inbox is that event kept for later.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct E2eMessage {
    #[serde(default)]
    pub id: Option<i64>,
    #[serde(default)]
    pub msgid: Option<String>,
    #[serde(default)]
    pub from: Option<String>,
    /// The sending **device** (`*` on a `keys`), which is the identity a payload is
    /// opened against (§4f).
    #[serde(default)]
    pub from_did: Option<String>,
    #[serde(default)]
    pub to: Option<String>,
    /// The device of ours this copy is for.
    #[serde(default)]
    pub to_did: Option<String>,
    #[serde(default)]
    pub verb: Option<String>,
    #[serde(default)]
    pub payload: Option<String>,
    #[serde(default)]
    pub channel: Option<String>,
    /// `true` on a copy of a message one of our own devices sent (§4f `own`).
    #[serde(default)]
    pub own: Option<bool>,
}

/// `GET …/e2e/devices/:did/inbox` — oldest first, at most 100, paged by `after`.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct E2eInbox {
    #[serde(default)]
    pub messages: Vec<E2eMessage>,
}

/// The two fields `PUT …/perform` accepts. Separate from [`Perform`] because a
/// secret is write-only: `oper_pass` goes out and never comes back, and `None`
/// means "leave the stored one alone" while `Some("")` means "clear it".
#[derive(Debug, Clone, Default, Serialize)]
pub struct PerformChange {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub perform_list: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub oper_pass: Option<String>,
}

/// One row of `GET /networks/:slug/ignores`.
///
/// The pair *is* the entry, not a decoration on the mask: the same mask may
/// appear twice with two text patterns, and `text_pattern` is `null` when the
/// rule is the mask alone. Read off `grappa_web/controllers/ignores_json.ex`,
/// which always emits the key.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct IgnoreEntry {
    pub mask: String,
    #[serde(default)]
    pub text_pattern: Option<String>,
}

/// The ignore list of one network. `masks` is the server's plain list, `entries`
/// the same rules with their pattern; both come in every answer, including the
/// mutation envelopes, and nothing broadcasts a change — the answer is the
/// state, exactly like the highlight list.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IgnoreState {
    #[serde(default)]
    pub masks: Vec<String>,
    #[serde(default)]
    pub entries: Vec<IgnoreEntry>,
}

/// One row of `GET /networks/:slug/archive`.
///
/// `target` is the **display name** of the window (a sigil-prefixed channel or a
/// peer nick), and it is what the `DELETE` takes: there is no id and no url
/// (`archive_controller.ex`). `last_activity` is the newest `server_time` in the
/// window, in **milliseconds**, the same unit as a row's.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ArchiveEntry {
    pub target: String,
    #[serde(default)]
    pub kind: Option<String>,
    #[serde(default)]
    pub last_activity: Option<i64>,
}

/// `GET /networks/:slug/archive` — what the network keeps, newest activity
/// first, with the joined channels and the open queries already excluded.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ArchiveList {
    #[serde(default)]
    pub archive: Vec<ArchiveEntry>,
}

/// The body `POST /auth/login` takes: the credential, and the one flag beside it.
///
/// A **blank password is a guest**, not an omission — `{"identifier": nick,
/// "password": ""}` answers a `visitor` subject (measured against a live grappa,
/// 2026-12-01) — so the blank travels as an empty string, never as a missing key
/// or a `null`. `incognito: true` asks the server to delete the session and its
/// history when the client goes away, and the flag comes back as sent in
/// `subject.incognito`.
fn login_body(identifier: &str, password: &str, incognito: bool) -> Value {
    serde_json::json!({
        "identifier": identifier,
        "password": password,
        "incognito": incognito
    })
}

/// The measured 202 shape, decoded: `two_factor_required` with a
/// `challenge_token` is a question, not a refusal. A legacy 2xx body with an
/// `error` token stays a refusal.
fn login_step_of(value: Value) -> Result<LoginStep, RestError> {
    if value.get("two_factor_required").is_some() {
        if let Some(challenge_token) = value.get("challenge_token").and_then(Value::as_str) {
            return Ok(LoginStep::Totp {
                challenge_token: challenge_token.to_string(),
            });
        }
        // No challenge token and options present: the second factor is a passkey. A
        // reply with neither is not a step this client knows, and the error below
        // says so rather than pretending the login finished.
        if let Some(options) = value.get("passkey_options") {
            return Ok(LoginStep::Passkey {
                options: options.clone(),
            });
        }
    }
    if value.get("error").is_some() {
        return Err(RestError::Api(ApiError {
            status: 202,
            code: value
                .get("error")
                .and_then(Value::as_str)
                .map(str::to_string),
            retry_after_ms: None,
            body: value,
        }));
    }
    Ok(LoginStep::Done(serde_json::from_value(value)?))
}

/// A logged-in-ish REST client: the base URL, an optional bearer, and the
/// installation id it presents on every call.
#[derive(Debug, Clone)]
pub struct Rest {
    http: Client,
    base: Url,
    token: Option<String>,
    client_id: String,
}

/// The wait a refusal asks for, in **milliseconds**.
///
/// Two sources answer it and they do not share a unit: the body's own `retry_after_ms`
/// is already milliseconds, and the `Retry-After` header is a count of seconds (RFC 7231
/// §7.1.3). The field is one field, so the conversion happens here rather than at every
/// reader — a caller that waited `30` as if it were milliseconds would retry a rate
/// limiter a thousand times too early.
fn retry_after(body: Option<u64>, header_seconds: Option<u64>) -> Option<u64> {
    body.or_else(|| header_seconds.map(|seconds| seconds.saturating_mul(1000)))
}

impl Rest {
    pub fn new(base: Url) -> Result<Self, RestError> {
        Ok(Self {
            http: Client::builder()
                .user_agent(concat!("tazzina/", env!("CARGO_PKG_VERSION")))
                .build()?,
            base,
            token: None,
            client_id: uuid::Uuid::new_v4().to_string(),
        })
    }

    pub fn with_token(mut self, token: impl Into<String>) -> Self {
        self.token = Some(token.into());
        self
    }

    /// Pin the installation id, so a restart does not look like a new client to
    /// the server's per-client cap.
    pub fn with_client_id(mut self, client_id: impl Into<String>) -> Self {
        self.client_id = client_id.into();
        self
    }

    pub fn client_id(&self) -> &str {
        &self.client_id
    }

    pub fn token(&self) -> Option<&str> {
        self.token.as_deref()
    }

    fn url(&self, path: &str) -> Result<Url, RestError> {
        Ok(self.base.join(path.trim_start_matches('/'))?)
    }

    fn request(&self, path: &str) -> Result<RequestBuilder, RestError> {
        let mut request = self
            .http
            .get(self.url(path)?)
            .header(CLIENT_ID_HEADER, &self.client_id);
        if let Some(token) = &self.token {
            request = request.bearer_auth(token);
        }
        Ok(request)
    }

    async fn get_value(&self, path: &str) -> Result<Value, RestError> {
        let request = self.request(path)?;
        self.finish(request).await
    }

    async fn delete_value(&self, path: &str) -> Result<Value, RestError> {
        let mut request = self
            .http
            .delete(self.url(path)?)
            .header(CLIENT_ID_HEADER, &self.client_id);
        if let Some(token) = &self.token {
            request = request.bearer_auth(token);
        }
        self.finish(request).await
    }

    /// A `DELETE` that may carry a body.
    ///
    /// `DELETE /networks/:slug/e2e/requests/:id` is either a dismissal (no body
    /// needed) or a **CANCEL**, which is a line sent to the peer and therefore
    /// needs `{from, payload}` — the same "both or neither" rule every other route
    /// in that family follows. `None` sends no body at all rather than `null`.
    async fn delete_json(&self, path: &str, body: Option<Value>) -> Result<Value, RestError> {
        let mut request = self
            .http
            .delete(self.url(path)?)
            .header(CLIENT_ID_HEADER, &self.client_id);
        if let Some(body) = body {
            request = request.json(&body);
        }
        if let Some(token) = &self.token {
            request = request.bearer_auth(token);
        }
        self.finish(request).await
    }

    async fn post_value(&self, path: &str, body: Value) -> Result<Value, RestError> {
        let mut request = self
            .http
            .post(self.url(path)?)
            .json(&body)
            .header(CLIENT_ID_HEADER, &self.client_id);
        if let Some(token) = &self.token {
            request = request.bearer_auth(token);
        }
        self.finish(request).await
    }

    /// A `PATCH`, which is how the network settings speak: the body names the
    /// fields to change, and an omitted one is left alone.
    async fn patch_value(&self, path: &str, body: Value) -> Result<Value, RestError> {
        let mut request = self
            .http
            .patch(self.url(path)?)
            .json(&body)
            .header(CLIENT_ID_HEADER, &self.client_id);
        if let Some(token) = &self.token {
            request = request.bearer_auth(token);
        }
        self.finish(request).await
    }

    /// A `PUT`, which is how grappa's settings surfaces speak: the body replaces
    /// what is stored, and `""` clears a text field.
    async fn put_value(&self, path: &str, body: Value) -> Result<Value, RestError> {
        let mut request = self
            .http
            .put(self.url(path)?)
            .json(&body)
            .header(CLIENT_ID_HEADER, &self.client_id);
        if let Some(token) = &self.token {
            request = request.bearer_auth(token);
        }
        self.finish(request).await
    }

    async fn finish(&self, request: RequestBuilder) -> Result<Value, RestError> {
        let response = request.send().await?;
        let status = response.status();
        let retry_after_header = response
            .headers()
            .get("retry-after")
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.trim().parse::<u64>().ok());
        let body = response.bytes().await?;
        let body: Value = if body.is_empty() {
            Value::Null
        } else {
            serde_json::from_slice(&body)
                .unwrap_or_else(|_| Value::String(String::from_utf8_lossy(&body).into_owned()))
        };
        if status.is_success() {
            return Ok(body);
        }
        Err(RestError::Api(ApiError {
            status: status.as_u16(),
            code: body
                .get("error")
                .and_then(Value::as_str)
                .map(str::to_string),
            retry_after_ms: retry_after(
                body.get("retry_after_ms").and_then(Value::as_u64),
                retry_after_header,
            ),
            body,
        }))
    }

    /// Unauthenticated, public by design: identity, protocol floor, push
    /// capability. The first call of any client.
    pub async fn config(&self) -> Result<ServerConfig, RestError> {
        let value = self.get_value("/api/config").await?;
        Ok(serde_json::from_value(value)?)
    }

    pub async fn login(&self, identifier: &str, password: &str) -> Result<Login, RestError> {
        match self.login_step(identifier, password).await? {
            LoginStep::Done(login) => Ok(login),
            // A TOTP account is not a refusal: it is a second question, and a
            // caller that cannot ask it gets the code, not a parsed-away body.
            LoginStep::Totp { .. } | LoginStep::Passkey { .. } => {
                Err(RestError::Api(ApiError {
                    status: 202,
                    code: Some("two_factor_required".to_string()),
                    retry_after_ms: None,
                    body: serde_json::json!({"error": "two_factor_required"}),
                }))
            }
        }
    }

    /// `POST /auth/login`, one step at a time. A 202 carries no `error` field:
    /// `two_factor_required: true` plus the `challenge_token` the second
    /// factor is answered against.
    pub async fn login_step(&self, identifier: &str, password: &str) -> Result<LoginStep, RestError> {
        self.login_step_with(identifier, password, false).await
    }

    /// The same door, with the one flag the body carries beside the credential:
    /// an **ephemeral session** the server deletes, history and all, when the
    /// client goes away.
    pub async fn login_step_with(
        &self,
        identifier: &str,
        password: &str,
        incognito: bool,
    ) -> Result<LoginStep, RestError> {
        let value = self
            .post_value("/auth/login", login_body(identifier, password, incognito))
            .await?;
        login_step_of(value)
    }

    /// `POST /auth/totp/verify` — the second factor. A wrong code is a 401
    /// `invalid_two_factor` and burns the challenge: the caller starts a fresh
    /// login to get a new one.
    pub async fn totp_verify(&self, challenge_token: &str, code: &str) -> Result<Login, RestError> {
        let value = self
            .post_value(
                "/auth/totp/verify",
                serde_json::json!({"challenge_token": challenge_token, "code": code}),
            )
            .await?;
        // A non-2xx is already an `ApiError` out of `finish`; a 2xx without a
        // token is not a login reply, and `from_value` says so.
        Ok(serde_json::from_value(value)?)
    }

    /// `POST /auth/passkeys/options` — `{identifier}`, answered with the WebAuthn
    /// options for a **passwordless** account: `{challenge_id, public_key:
    /// {challenge, rp_id, timeout, user_verification, allow_credentials?}}`, the
    /// inner object in W3C *snake_case* rather than the browser's camelCase.
    ///
    /// Only passwordless accounts answer: every other identifier is a
    /// `invalid_credentials`, deliberately identical to a wrong password — this door
    /// must not tell an attacker which nicks have a passkey. Every call is counted,
    /// not just the failures, because the abuse here is allocation.
    pub async fn passkey_options(&self, identifier: &str) -> Result<Value, RestError> {
        self.post_value(
            "/auth/passkeys/options",
            serde_json::json!({ "identifier": identifier }),
        )
        .await
    }

    /// `POST /auth/passkeys/verify` — the assertion `navigator.credentials.get`
    /// produced, answered with the login envelope.
    ///
    /// The body is **grappa's flat snake_case**, not the W3C JSON of a
    /// `PublicKeyCredential`: `{challenge_id, raw_id, authenticator_data,
    /// client_data_json, signature, user_handle}`, base64url, where `challenge_id`
    /// is the id that came back with the options (`webauthn.ex`, `authenticate/3`).
    /// Rebuilding that from the browser's camelCase credential is
    /// `ui/src/passkeys.ts`'s job; this client carries the result and does not look
    /// inside it.
    ///
    /// `challenge_id` is also the field the ceremony store keys on, and its absence
    /// is a **500** rather than a refusal (`take/2` has no clause for `nil`); an
    /// unknown id is a clean `401 invalid_two_factor`. Measured, `docs/STATE.md` §3.
    pub async fn passkey_verify(&self, assertion: Value) -> Result<Login, RestError> {
        let value = self.post_value("/auth/passkeys/verify", assertion).await?;
        Ok(serde_json::from_value(value)?)
    }

    /// `POST /auth/passkeys/second-factor` — the same assertion, for an account whose
    /// second factor is a passkey rather than a TOTP code.
    pub async fn passkey_second_factor(&self, assertion: Value) -> Result<Login, RestError> {
        let value = self
            .post_value("/auth/passkeys/second-factor", assertion)
            .await?;
        Ok(serde_json::from_value(value)?)
    }

    /// `POST /auth/passkeys/recover` — `{identifier, recovery_code}`, the way back in
    /// for a passwordless account that lost its authenticator.
    ///
    /// A recovery code is spent by use, so a caller that gets this wrong burns one —
    /// the copy in front of the button has to say so.
    pub async fn passkey_recover(
        &self,
        identifier: &str,
        recovery_code: &str,
    ) -> Result<Login, RestError> {
        let value = self
            .post_value(
                "/auth/passkeys/recover",
                serde_json::json!({ "identifier": identifier, "recovery_code": recovery_code }),
            )
            .await?;
        Ok(serde_json::from_value(value)?)
    }

    /// `POST /auth/share/consume` — the visitor's half of a share link.
    ///
    /// Body `{token}`, answer `{token, subject}`: the **login envelope**, not a
    /// second hand-rolled copy of it (`share_token_controller.ex`, whose
    /// `mint_session/3` says so), which is why this decodes into [`Login`]. No
    /// second factor is asked: the link was minted by a session that had already
    /// cleared one, so the redeem door is a login without the questions.
    ///
    /// Unauthenticated on purpose — the link *is* the credential. The token
    /// rides the URL **fragment** (`https://<host>/share#<token>`), never a
    /// query: the fragment is the one part a browser keeps to itself.
    ///
    /// One-shot and short-lived. A token already redeemed answers `410
    /// share_token_consumed`, an expired one `410 share_token_expired`, a forged
    /// one `401 unauthorized`, a subject row gone `404`, and the per-address
    /// failure window `429 too_many_attempts` (ten in fifteen minutes, the same
    /// policy the other credential doors run).
    pub async fn share_consume(&self, token: &str) -> Result<Login, RestError> {
        let value = self
            .post_value("/auth/share/consume", serde_json::json!({ "token": token }))
            .await?;
        Ok(serde_json::from_value(value)?)
    }

    /// `DELETE /auth/logout` — revoke the web session and close the socket.
    ///
    /// Answers **204 with no body**, so there is nothing to decode: success is
    /// the absence of an error. What it does *not* do is tear the upstream
    /// connection down — for a registered subject the bouncer keeps the session
    /// (and the IRC link) alive, which is the difference between «Esci» and
    /// «quit»; a client that wants the latter parks its networks first
    /// (`PATCH /networks/:slug`). Every later call with this token is a `401`.
    pub async fn logout(&self) -> Result<(), RestError> {
        self.delete_value("/auth/logout").await?;
        Ok(())
    }

    /// Everything a cold boot needs for unread state, in one request.
    pub async fn me(&self) -> Result<Value, RestError> {
        self.get_value("/me").await
    }

    /// The same request, decoded: the badge, the per-window counters and the
    /// read cursors. Two decoders over one body would drift, so this one reads
    /// what `me` returns.
    pub async fn me_state(&self) -> Result<Me, RestError> {
        let value = self.me().await?;
        Ok(serde_json::from_value(value)?)
    }

    /// `GET /networks/:slug/channels/:channel_id/messages` — one page of
    /// scrollback, **newest first**, as a bare array of rows.
    ///
    /// One cursor at a time: the server answers `400` to any two of `before`,
    /// `after`, `around`, `before_time`, `after_time`, `around_time` together.
    /// Paging back is `before = <oldest id you hold>`; resuming a gap is
    /// `after = <newest id you hold>`.
    pub async fn history(
        &self,
        network: &str,
        channel: &str,
        page: Page,
    ) -> Result<Vec<Row>, RestError> {
        let path = format!(
            "/networks/{}/channels/{}/messages{}",
            escape_path(network),
            escape_path(channel),
            page.query()
        );
        let value = self.get_value(&path).await?;
        Ok(serde_json::from_value(value)?)
    }

    /// `GET …/messages/count?after=<id>&cap=<n>` — the gap probe (§5e).
    ///
    /// The anchor is required by the server and non-negative (`0` means «from
    /// the beginning»); the cap is optional and strictly positive, and a `cap=0`
    /// is a `400` rather than an agreement with «count everything». A capped
    /// answer is `{count}` alone — no split — so the caller must read
    /// `count == cap` as «at least cap», which is what the threshold asks.
    pub async fn message_count(
        &self,
        network: &str,
        channel: &str,
        after: i64,
        cap: Option<u32>,
    ) -> Result<MessageCount, RestError> {
        let mut path = format!(
            "networks/{}/channels/{}/messages/count?after={after}",
            escape_path(network),
            escape_path(channel)
        );
        if let Some(cap) = cap {
            path.push_str(&format!("&cap={cap}"));
        }
        let value = self.get_value(&path).await?;
        Ok(serde_json::from_value(value)?)
    }

    /// Networks + channels + the newest page of each, in one request.
    pub async fn boot(&self) -> Result<Boot, RestError> {
        let value = self.get_value("/boot").await?;
        Ok(serde_json::from_value(value)?)
    }

    /// `POST /session/networks` — attach an **additional** network to this
    /// subject and spawn its session.
    ///
    /// Body `{"network": "<slug>"}`, answer **204 with no body at all**, which is
    /// why this returns the raw [`Value`] instead of a parsed reply: there is
    /// nothing to parse, and inventing an `{ok: true}` here would be a shape the
    /// server never sent.
    ///
    /// The slug must be a network the **operator** put in the self-serve
    /// (`visitor_enabled`) allowlist — the gate is a property of the network and
    /// not of the subject, so a user accretes exactly as a visitor does
    /// (`session_controller.ex`, #481). A blank slug is a `400`, a network
    /// outside the allowlist `403 network_not_visitor_enabled`, one already
    /// attached `409 already_attached`, a full per-IP/network budget `503`, and an
    /// upstream that will not come up `502`.
    ///
    /// Its sibling `DELETE /session/networks/:slug` is *not* here on purpose:
    /// detaching is credential management, sits in the `:full_session` scope, and
    /// answers a per-client token `403 client_token_scope`.
    pub async fn session_attach(&self, network: &str) -> Result<Value, RestError> {
        self.post_value("/session/networks", serde_json::json!({ "network": network }))
            .await
    }

    /// `POST …/messages` with `notice_target`: a NOTICE, filed in the window it
    /// was typed in but addressed to whoever `target` names (a channel or a
    /// nick). Measured on protocol 68: `201` with a `notice` row. Same door as
    /// a message, one field apart.
    pub async fn send_notice(
        &self,
        network: &str,
        channel: &str,
        target: &str,
        body: &str,
    ) -> Result<Value, RestError> {
        let path = format!(
            "networks/{}/channels/{}/messages",
            escape_path(network),
            escape_path(channel)
        );
        self.post_value(
            &path,
            serde_json::json!({ "body": one_line(body), "notice_target": target }),
        )
        .await
    }

    /// One line from a body that may hold more than one.
    ///
    /// RFC 2812 §2.3 forbids CR and LF in a middle parameter, and this door hands the text
    /// to an IRC line: a draft with a newline in it (Shift+Enter, or a paste) would either
    /// be split into two commands upstream or refused. A bouncer has nowhere to put a
    /// second line, so a line break becomes the space a reader meant by it.
    ///
    /// `POST /networks/:slug/channels/:channel_id/messages` — the send door.
    ///
    /// `201` answers with the echo row (and quietly advances your read cursor to
    /// it); `202` means a services target, accepted with no row. The body is
    /// `{"body": …}`. Contract §5a also allows `ctcp_target` (measured: this
    /// build refuses every shape with `400`) and `notice_target` (see
    /// `send_notice`); sending both is a `400`.
    ///
    /// The row that comes back is grappa's echo, not the ircd's; whether the
    /// message reached the network is only answered by the channel topic.
    pub async fn send_message(
        &self,
        network: &str,
        channel: &str,
        body: &str,
    ) -> Result<Value, RestError> {
        let path = format!(
            "networks/{}/channels/{}/messages",
            escape_path(network),
            escape_path(channel)
        );
        self.post_value(&path, serde_json::json!({ "body": one_line(body) }))
            .await
    }

    /// `POST /api/uploads` — multipart `file` + optional `expire` (seconds,
    /// default about a day). Measured on the local grappa: **201**
    /// `{"url": "…/uploads/<slug>.<ext>", "slug": "…", "expires_at": "…"}`;
    /// over the cap (10 MiB here) it is `413 {"error":"file_too_large",
    /// "max_bytes":…}`, and bytes it cannot infer are `415
    /// unsupported_media_type`. The bytes travel base64 so the webview and
    /// the desktop shell send one shape.
    pub async fn upload_b64(
        &self,
        filename: &str,
        mime: Option<&str>,
        data_b64: &str,
        expire_secs: Option<u64>,
    ) -> Result<Upload, RestError> {
        use base64::Engine;
        let bytes = base64::engine::general_purpose::STANDARD.decode(data_b64)?;
        let part = reqwest::multipart::Part::bytes(bytes)
            .file_name(filename.to_string())
            .mime_str(mime.unwrap_or("application/octet-stream"))
            .map_err(RestError::Transport)?;
        let mut form = reqwest::multipart::Form::new().part("file", part);
        if let Some(expire) = expire_secs {
            form = form.text("expire", expire.to_string());
        }
        let value = self.post_multipart("/api/uploads", form).await?;
        Ok(serde_json::from_value(value)?)
    }

    /// `POST /api/uploads/encrypted` — ciphertext the server never decrypts.
    ///
    /// The door is the plain one's twin with three differences the wire insists
    /// on: no MIME is sent or stored (the row IS the marker — `application/
    /// octet-stream`, which the plain door's allowlist refuses, so the type is
    /// derived rather than kept in step), the public `url` carries no extension
    /// (`MimeExt` maps no octet-stream) and `GET /uploads/:slug` serves it as an
    /// `attachment`. The per-file cap is the largest category cap plus the 16
    /// bytes of an AES-GCM tag (`Uploads.encrypted_per_file_cap_bytes/0`), which
    /// is why a client seals first and asks about the cap never.
    pub async fn upload_encrypted_b64(
        &self,
        filename: &str,
        data_b64: &str,
        expire_secs: Option<u64>,
    ) -> Result<Upload, RestError> {
        use base64::Engine;
        let bytes = base64::engine::general_purpose::STANDARD.decode(data_b64)?;
        let part = reqwest::multipart::Part::bytes(bytes)
            .file_name(filename.to_string())
            .mime_str("application/octet-stream")
            .map_err(RestError::Transport)?;
        let mut form = reqwest::multipart::Form::new().part("file", part);
        if let Some(expire) = expire_secs {
            form = form.text("expire", expire.to_string());
        }
        let value = self.post_multipart("/api/uploads/encrypted", form).await?;
        Ok(serde_json::from_value(value)?)
    }

    /// `PUT /networks/:slug/avatar` — the credential's own avatar, multipart
    /// field `file`, and only an image MIME is accepted.
    ///
    /// The answer is the credential, so a client draws the URL the server built
    /// instead of guessing one. Nothing bounces: an avatar is read when a peer
    /// asks, so a live session keeps running.
    pub async fn avatar_put(
        &self,
        network: &str,
        filename: &str,
        mime: &str,
        data_b64: &str,
    ) -> Result<Credential, RestError> {
        use base64::Engine;
        let bytes = base64::engine::general_purpose::STANDARD.decode(data_b64)?;
        let part = reqwest::multipart::Part::bytes(bytes)
            .file_name(filename.to_string())
            .mime_str(mime)
            .map_err(RestError::Transport)?;
        let form = reqwest::multipart::Form::new().part("file", part);
        let path = format!("/networks/{}/avatar", escape_path(network));
        let value = self.put_multipart(&path, form).await?;
        Ok(serde_json::from_value(value)?)
    }

    /// `DELETE /networks/:slug/avatar` — clear it, and a no-op success when there
    /// was none: the row that comes back says `avatar_url: null` either way.
    pub async fn avatar_delete(&self, network: &str) -> Result<Credential, RestError> {
        let path = format!("/networks/{}/avatar", escape_path(network));
        let value = self.delete_value(&path).await?;
        Ok(serde_json::from_value(value)?)
    }

    /// `GET /networks/:id/peer_avatar/:slug` — a **peer's** cached avatar.
    ///
    /// `route` is the `avatar_url` that `whois_bundle` carries and that
    /// `whois_avatar_ready` patches a card with: a path, not a URL, and one
    /// naming the network **id** rather than its slug. It is passed through as
    /// it arrived — rebuilding it here would mean a second spelling of the same
    /// address, and the two would drift.
    ///
    /// Bytes, not JSON: `content-type` is the mime the server stored (it also
    /// answers `x-content-type-options: nosniff`, so the header is the truth and
    /// sniffing the bytes would only invent a second opinion). A `404
    /// not_found` is the ordinary answer — the cache is best-effort, filled when
    /// a peer answers a CTCP AVATAR, so «no avatar» is what most peers give.
    pub async fn peer_avatar(&self, route: &str) -> Result<PeerAvatar, RestError> {
        use base64::Engine;
        let response = self.request(route)?.send().await?;
        let status = response.status();
        let mime = response
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|value| value.to_str().ok())
            .unwrap_or("application/octet-stream")
            .to_string();
        let bytes = response.bytes().await?;
        if !status.is_success() {
            let body: Value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
            return Err(RestError::Api(ApiError {
                status: status.as_u16(),
                code: body
                    .get("error")
                    .and_then(Value::as_str)
                    .map(str::to_string),
                body,
                retry_after_ms: None,
            }));
        }
        Ok(PeerAvatar {
            mime,
            data_b64: base64::engine::general_purpose::STANDARD.encode(&bytes),
        })
    }

    async fn put_multipart(
        &self,
        path: &str,
        form: reqwest::multipart::Form,
    ) -> Result<Value, RestError> {
        let mut request = self
            .http
            .put(self.url(path)?)
            .multipart(form)
            .header(CLIENT_ID_HEADER, &self.client_id);
        if let Some(token) = &self.token {
            request = request.bearer_auth(token);
        }
        self.finish(request).await
    }

    async fn post_multipart(
        &self,
        path: &str,
        form: reqwest::multipart::Form,
    ) -> Result<Value, RestError> {
        let mut request = self
            .http
            .post(self.url(path)?)
            .multipart(form)
            .header(CLIENT_ID_HEADER, &self.client_id);
        if let Some(token) = &self.token {
            request = request.bearer_auth(token);
        }
        self.finish(request).await
    }

    /// `GET /networks/:slug/channels/:channel_id/members` —
    /// `{"members": [{"nick": "tazzina", "modes": ["@"], "gender": null}]}`.
    /// `modes` are the prefix sigils the network advertises in ISUPPORT
    /// (`@%+` on a grappa default), which is why they are read, never assumed.
    pub async fn members(&self, network: &str, channel: &str) -> Result<Value, RestError> {
        let path = format!(
            "/networks/{}/channels/{}/members",
            escape_path(network),
            escape_path(channel)
        );
        self.get_value(&path).await
    }

    /// `GET /networks/:slug/dcc_offers` — the offers this session is **holding**
    /// right now: `{"offers": [...]}`, each in the same shape the live
    /// `dcc_offer` event carried (`{offer_id, from, filename, size, network,
    /// channel}`).
    ///
    /// This is the cold path and it is not optional: an offer is announced once
    /// and PubSub does not replay, so a client that was not on the socket when it
    /// arrived loses the banner while the hold keeps running (`docs/
    /// CLIENT_PROTOCOL.md` §4b). A network that is **down** answers `503
    /// no_session` rather than an empty list — «holding nothing» and «nothing is
    /// holding» are different facts, and only one of them is good news.
    ///
    /// An offer is not a window: `channel` says where to *draw* the prompt and
    /// nothing more, and no `state` field exists because an offer is not window
    /// state.
    pub async fn dcc_offers(&self, network: &str) -> Result<DccOffers, RestError> {
        let path = format!("/networks/{}/dcc_offers", escape_path(network));
        let value = self.get_value(&path).await?;
        Ok(serde_json::from_value(value)?)
    }

    /// `POST …/dcc_offers/:offer_id/accept` — the operator consents.
    ///
    /// **202, not 200**: the transfer runs detached and the outcome arrives as an
    /// ordinary scrollback row from `Grappa.Dcc.Report`, so a 200 would claim an
    /// arrival nobody has observed. `accepted` means *admitted*, never *arrived*.
    /// The refusals the operator can act on: `429 rate_limited` (the daily accept
    /// allowance), `507 insufficient_storage` (the spool budget), `404 not_held`
    /// (the hold lapsed, or another device answered).
    pub async fn dcc_accept(&self, network: &str, offer_id: &str) -> Result<Value, RestError> {
        let path = format!(
            "/networks/{}/dcc_offers/{}/accept",
            escape_path(network),
            escape_path(offer_id)
        );
        self.post_value(&path, serde_json::json!({})).await
    }

    /// `DELETE …/dcc_offers/:offer_id` — the operator refuses.
    ///
    /// **200**, not 202: there is no detached work to await, so the state change
    /// is complete when this returns. Nothing is sent to the peer — IRC does have
    /// `DCC REJECT`, and not using it is a choice — so the copy in front of the
    /// button must say what the × *does*, not what it spares the sender.
    pub async fn dcc_refuse(&self, network: &str, offer_id: &str) -> Result<Value, RestError> {
        let path = format!(
            "/networks/{}/dcc_offers/{}",
            escape_path(network),
            escape_path(offer_id)
        );
        self.delete_value(&path).await
    }

    /// `GET /networks/:slug/dcc-auto-accept` — whether this network auto-accepts
    /// offers from peers it already talks to (`CLIENT_PROTOCOL.md` §4c).
    ///
    /// Per network, like `/ignores`, because the gate is about the peers on *this*
    /// network. A network that is down still answers the stored flag: the setting
    /// outlives the connection it applies to.
    pub async fn dcc_auto_accept(&self, network: &str) -> Result<DccAutoAccept, RestError> {
        let path = format!("/networks/{}/dcc-auto-accept", escape_path(network));
        let value = self.get_value(&path).await?;
        Ok(serde_json::from_value(value)?)
    }

    /// `PUT /networks/:slug/dcc-auto-accept` — `{"enabled": bool}`, answered with
    /// the stored value.
    ///
    /// The answer, not the request, is what the switch should draw: the write is a
    /// replacement, and a client that assumed its own body was stored would show a
    /// position the server never took. `protocol_version >= 22` — an older server
    /// 404s both routes, which is a fine «the feature is not here».
    pub async fn dcc_auto_accept_set(
        &self,
        network: &str,
        enabled: bool,
    ) -> Result<DccAutoAccept, RestError> {
        let path = format!("/networks/{}/dcc-auto-accept", escape_path(network));
        let value = self
            .put_value(&path, serde_json::json!({ "enabled": enabled }))
            .await?;
        Ok(serde_json::from_value(value)?)
    }

    /// `GET /push/vapid-public-key` — works without a token, which is the point.
    pub async fn vapid_public_key(&self) -> Result<VapidKey, RestError> {
        let value = self.get_value("/push/vapid-public-key").await?;
        Ok(serde_json::from_value(value)?)
    }

    /// `GET /push/subscriptions` — this subject's push devices.
    ///
    /// The roster is per **account**, not per client token, which is why it is a
    /// list: a phone and a laptop both push into the same window.
    pub async fn push_devices(&self) -> Result<PushDevices, RestError> {
        let value = self.get_value("/push/subscriptions").await?;
        Ok(serde_json::from_value(value)?)
    }

    /// `POST /push/subscriptions` — register this device's push subscription.
    ///
    /// The three values are the browser's, not ours: `endpoint` is a provider-opaque
    /// URL (`https` on a public host, or a host the operator exempted), `p256dh` the
    /// base64url of the subscription's uncompressed P-256 point, `auth` the base64url
    /// of its 16-byte secret. Nothing here invents or derives them — a client that
    /// could would be able to receive another device's pushes.
    ///
    /// `supersedes` is the endpoint being replaced, so a re-subscribe prunes the
    /// ghost row atomically instead of leaving both alive (#181). A replay of an
    /// endpoint already stored is a **422 with `field_errors.endpoint`**, which is how
    /// a client tells «I am already registered» from a refusal.
    pub async fn push_subscription_add(
        &self,
        endpoint: &str,
        p256dh: &str,
        auth: &str,
        provider: Option<&str>,
        supersedes: Option<&str>,
    ) -> Result<PushCreated, RestError> {
        let mut body = serde_json::json!({
            "endpoint": endpoint,
            "keys": { "p256dh": p256dh, "auth": auth },
        });
        if let Some(provider) = provider {
            body["provider"] = serde_json::json!(provider);
        }
        if let Some(ghost) = supersedes {
            body["supersedes"] = serde_json::json!(ghost);
        }
        let value = self.post_value("/push/subscriptions", body).await?;
        Ok(serde_json::from_value(value)?)
    }

    /// `PATCH /push/subscriptions/:id` — `{"label": …}`, the inline rename.
    ///
    /// The label is the only writable field on a subscription, and `""` does not mean
    /// «clear»: the wire gives it **two** meanings a client must not confuse — an absent field
    /// leaves the stored name alone, and a `null` clears it. `None` is the first and
    /// `Some(None)` the second; collapsing them — which `Option<&str>` did — turned
    /// every request that never mentioned the label into a request that erased it.
    pub async fn push_device_rename(
        &self,
        id: &str,
        label: Option<Option<&str>>,
    ) -> Result<Value, RestError> {
        let path = format!("/push/subscriptions/{}", escape_path(id));
        let body = match label {
            Some(label) => serde_json::json!({ "label": label }),
            None => serde_json::json!({}),
        };
        self.patch_value(&path, body).await
    }

    /// `DELETE /push/subscriptions/:id` — 204, and nothing is said to the device:
    /// forgetting a subscription is not unsubscribing the browser.
    ///
    /// A cross-subject or missing id is a **404 with the same body**, so this is
    /// not a way to learn whether someone else's device exists.
    pub async fn push_device_remove(&self, id: &str) -> Result<Value, RestError> {
        let path = format!("/push/subscriptions/{}", escape_path(id));
        self.delete_value(&path).await
    }

    /// `GET /networks/:slug/e2e/devices` — the account's E2E devices on this
    /// network, oldest first, listed or not.
    ///
    /// A device that a pairing never finished is still here: the list is what
    /// *vouches* for a device, and registration is not the same act.
    pub async fn e2e_devices(&self, network: &str) -> Result<E2eDevices, RestError> {
        let path = format!("/networks/{}/e2e/devices", escape_path(network));
        let value = self.get_value(&path).await?;
        Ok(serde_json::from_value(value)?)
    }

    /// `POST /networks/:slug/e2e/devices` — register this device's id block
    /// (`{ed25519, curve25519, sig}`), answered with the device including its `did`.
    ///
    /// Registering the same `ed25519` again replaces the key block and stays one
    /// device, keeping its first `inserted_at`: a re-install is not a second device.
    pub async fn e2e_device_add(&self, network: &str, block: Value) -> Result<Value, RestError> {
        let path = format!("/networks/{}/e2e/devices", escape_path(network));
        self.post_value(&path, block).await
    }

    /// `DELETE /networks/:slug/e2e/devices/:did` — forget one device.
    ///
    /// Two refusals worth knowing: `404 not_found` for a `did` that is not ours on
    /// this network, and `409 listed_device` for one the **list** names — that one
    /// leaves only with a list that leaves it out (`docs/E2E_PROTOCOL.md` §3).
    pub async fn e2e_device_remove(&self, network: &str, did: &str) -> Result<Value, RestError> {
        let path = format!(
            "/networks/{}/e2e/devices/{}",
            escape_path(network),
            escape_path(did)
        );
        self.delete_value(&path).await
    }

    /// `GET /networks/:slug/e2e/list` — the signed list grappa holds, or `404
    /// not_found` before one is put.
    pub async fn e2e_list(&self, network: &str) -> Result<Value, RestError> {
        let path = format!("/networks/{}/e2e/list", escape_path(network));
        self.get_value(&path).await
    }

    /// `PUT /networks/:slug/e2e/list` — `{master, ver, devices, sig}`, the one
    /// signature grappa itself verifies.
    ///
    /// The server is **stricter** than a receiver: at most three keys, `ver` an
    /// integer rising above the held list's, and every key a device registered
    /// there. `409 stale_list` is the version refusing to rise.
    pub async fn e2e_list_put(&self, network: &str, body: Value) -> Result<Value, RestError> {
        let path = format!("/networks/{}/e2e/list", escape_path(network));
        self.put_value(&path, body).await
    }

    /// `DELETE /networks/:slug/e2e/keys` — drop the **whole** identity: every device
    /// with its keys and queue, and the list.
    ///
    /// Destructive by design, and the reason a client does it only when the account
    /// starts over with a new master: every peer that pinned the old one must be
    /// handed the new one, and a key of the old one left behind is a key a peer
    /// might still encrypt to.
    pub async fn e2e_keys_drop(&self, network: &str) -> Result<Value, RestError> {
        let path = format!("/networks/{}/e2e/keys", escape_path(network));
        self.delete_value(&path).await
    }

    /// `GET /networks/:slug/e2e/devices/:did/inbox?after=` — the messages waiting
    /// for one device, oldest first, at most 100.
    ///
    /// The read moves the device's `last_seen_at`: an inbox nobody reads is how a
    /// peer learns this device is gone.
    pub async fn e2e_inbox(
        &self,
        network: &str,
        did: &str,
        after: Option<i64>,
    ) -> Result<E2eInbox, RestError> {
        let path = match after {
            Some(id) => format!(
                "/networks/{}/e2e/devices/{}/inbox?after={}",
                escape_path(network),
                escape_path(did),
                id
            ),
            None => format!(
                "/networks/{}/e2e/devices/{}/inbox",
                escape_path(network),
                escape_path(did)
            ),
        };
        let value = self.get_value(&path).await?;
        Ok(serde_json::from_value(value)?)
    }

    /// `POST …/e2e/devices/:did/inbox/ack` — `{"ids": [...]}`, 1 to 100 positive
    /// integers, answered `204`. Idempotent, and an id of another device is skipped.
    pub async fn e2e_inbox_ack(
        &self,
        network: &str,
        did: &str,
        ids: &[i64],
    ) -> Result<Value, RestError> {
        let path = format!(
            "/networks/{}/e2e/devices/{}/inbox/ack",
            escape_path(network),
            escape_path(did)
        );
        self.post_value(&path, serde_json::json!({ "ids": ids })).await
    }

    /// `POST …/e2e/devices/:did/keys` — publish this device's one-time keys and its
    /// fallback key.
    ///
    /// One-time keys are **added**, each once (`key` + `sig` over
    /// `irc-e2e:v1:otk:` + key), so retrying an upload is safe; the fallback
    /// **replaces** the one held, and stays after every one-time key is spent. Either
    /// field may be absent, not both. The answer is what the bundle holds now.
    pub async fn e2e_keys_upload(
        &self,
        network: &str,
        did: &str,
        one_time_keys: Vec<Value>,
        fallback: Option<Value>,
    ) -> Result<Value, RestError> {
        let path = format!(
            "/networks/{}/e2e/devices/{}/keys",
            escape_path(network),
            escape_path(did)
        );
        self.post_value(
            &path,
            serde_json::json!({ "one_time_keys": one_time_keys, "fallback": fallback }),
        )
        .await
    }

    /// `GET …/e2e/devices/:did/keys` — `{one_time_keys: N, fallback: bool}`: what is
    /// left to hand out. The keys themselves never come back out of grappa.
    pub async fn e2e_keys_read(&self, network: &str, did: &str) -> Result<Value, RestError> {
        let path = format!(
            "/networks/{}/e2e/devices/{}/keys",
            escape_path(network),
            escape_path(did)
        );
        self.get_value(&path).await
    }

    /// `POST …/e2e/devices/:did/claim` — `{"from_did"}`, answered `{keys: "…"}`: the
    /// `KEYS` text for **one sibling device**, which is how two devices of the same
    /// account open a session without IRC.
    ///
    /// The key is consumed exactly as on a `KEYREQ`, so a claim is a read that costs
    /// the sibling one one-time key.
    pub async fn e2e_claim(
        &self,
        network: &str,
        did: &str,
        from_did: &str,
    ) -> Result<Value, RestError> {
        let path = format!(
            "/networks/{}/e2e/devices/{}/claim",
            escape_path(network),
            escape_path(did)
        );
        self.post_value(&path, serde_json::json!({ "from_did": from_did }))
            .await
    }

    /// `POST …/e2e/devices/:did/copies` — `{from_did, verb, payload}`: a copy of what
    /// one of our devices sent a peer, queued for a sibling (`own: true`).
    ///
    /// The payload is the ciphertext **for the sibling**, on the session this device
    /// holds to it — never the ciphertext the peer got.
    pub async fn e2e_copies(
        &self,
        network: &str,
        did: &str,
        from_did: &str,
        verb: &str,
        payload: &str,
    ) -> Result<Value, RestError> {
        let path = format!(
            "/networks/{}/e2e/devices/{}/copies",
            escape_path(network),
            escape_path(did)
        );
        self.post_value(
            &path,
            serde_json::json!({ "from_did": from_did, "verb": verb, "payload": payload }),
        )
        .await
    }

    /// `POST /networks/:slug/e2e/messages` — hand one sealed message to the relay,
    /// answered `202 {"msgid": …}`: accepted, not delivered.
    ///
    /// The body is `{target, verb, from, to, payload, priority?, expires_at?}` and
    /// grappa holds no key: what the queue keeps is ciphertext.
    pub async fn e2e_send(&self, network: &str, body: Value) -> Result<Value, RestError> {
        let path = format!("/networks/{}/e2e/messages", escape_path(network));
        self.post_value(&path, body).await
    }

    /// `GET /networks/:slug/e2e/requests` — the consent table as of now, oldest
    /// first.
    ///
    /// `state` is one of `incoming` (the peer asked you), `outgoing` (you asked),
    /// `accepted`/`refused` (the peer's answer to your asking) and `expired` (your
    /// asking passed its deadline). `expired` is **derived, never stored**: no
    /// timer has to fire, and it stays until it is asked again or dismissed. An
    /// `incoming` past its deadline is not listed at all, and grappa withdraws it
    /// within the hour.
    ///
    /// A read of the table, not of the session: it answers with no session too, and
    /// it is not replayed — a client asks on every (re)connect.
    pub async fn e2e_requests(&self, network: &str) -> Result<E2eRequests, RestError> {
        let path = format!("/networks/{}/e2e/requests", escape_path(network));
        let value = self.get_value(&path).await?;
        Ok(serde_json::from_value(value)?)
    }

    /// `POST /networks/:slug/e2e/requests` — `{target, from, payload}`: ask a peer
    /// to start an encrypted chat, answered `202 {"request": …}`.
    ///
    /// `from` is the sending device's `did` and has to be **listed** (`422
    /// unknown_device` otherwise), because the request is a line from that device.
    /// The asking is CONSENT, not trust: keys still travel the ordinary way, and
    /// are pinned and checked as any key is.
    ///
    /// Asking again after an expiry or a refusal is a new request with a fresh 24 h
    /// deadline; when the target's own request is already waiting, grappa sends
    /// `ACCEPT` instead and the request reads `accepted` (a crossing).
    pub async fn e2e_request_ask(
        &self,
        network: &str,
        target: &str,
        from: &str,
        payload: &str,
    ) -> Result<E2eRequestReply, RestError> {
        let path = format!("/networks/{}/e2e/requests", escape_path(network));
        let value = self
            .post_value(
                &path,
                serde_json::json!({"target": target, "from": from, "payload": payload}),
            )
            .await?;
        Ok(serde_json::from_value(value)?)
    }

    /// `POST …/e2e/requests/:id/accept` — `{from, payload}`, a `202 {"msgid": …}`.
    ///
    /// An accept **starts the key exchange**, so unlike a refuse it cannot be sent
    /// for the user from `*`: it needs a listed device, and the body is required.
    pub async fn e2e_request_accept(
        &self,
        network: &str,
        id: i64,
        from: &str,
        payload: &str,
    ) -> Result<Value, RestError> {
        let path = format!("/networks/{}/e2e/requests/{}/accept", escape_path(network), id);
        self.post_value(&path, serde_json::json!({"from": from, "payload": payload}))
            .await
    }

    /// `POST …/e2e/requests/:id/refuse` — `{from, payload}` optional.
    ///
    /// Without a body grappa sends `REFUSE` from `*`, for the user, to the device
    /// that asked, with payload `{"v":2}`: saying no needs no encryption identity,
    /// which is why this one is the only answer a client with no device can give.
    pub async fn e2e_request_refuse(
        &self,
        network: &str,
        id: i64,
        from: Option<&str>,
        payload: Option<&str>,
    ) -> Result<Value, RestError> {
        let path = format!("/networks/{}/e2e/requests/{}/refuse", escape_path(network), id);
        let body = match (from, payload) {
            (Some(from), Some(payload)) => serde_json::json!({"from": from, "payload": payload}),
            // Both or neither, on every route: half a body is a `400`.
            _ => serde_json::json!({}),
        };
        self.post_value(&path, body).await
    }

    /// `DELETE …/e2e/requests/:id` — `204`. A live `outgoing` request is
    /// **CANCELLED** (a line to the peer, so `{from, payload}` is required and the
    /// peer's banner goes too); an answer, an `expired` request or a lapsed
    /// `incoming` one just goes, with no body.
    ///
    /// Dismissing is also the only way to free a room: a side is capped at 32 per
    /// network and one's own requests never lapse, so retrying later changes
    /// nothing.
    pub async fn e2e_request_dismiss(
        &self,
        network: &str,
        id: i64,
        from: Option<&str>,
        payload: Option<&str>,
    ) -> Result<Value, RestError> {
        let path = format!("/networks/{}/e2e/requests/{}", escape_path(network), id);
        let body = match (from, payload) {
            (Some(from), Some(payload)) => Some(serde_json::json!({"from": from, "payload": payload})),
            _ => None,
        };
        self.delete_json(&path, body).await
    }

    /// `POST /networks/:slug/channels` — `{"name": "#chan", "key": null}`, a
    /// `202 {"ok": true}`.
    ///
    /// The join is **not** the window: the answer says the request was accepted,
    /// and the window appears when `window_pending` then `joined` arrive on the
    /// user topic. A client that draws the channel from this reply draws a
    /// channel the ircd may refuse.
    pub async fn join_channel(
        &self,
        network: &str,
        channel: &str,
        key: Option<&str>,
    ) -> Result<Value, RestError> {
        let path = format!("/networks/{}/channels", escape_path(network));
        self.post_value(&path, serde_json::json!({ "name": channel, "key": key }))
            .await
    }

    /// `GET /networks/:slug/directory?limit=&cursor=` — the cached LIST scan,
    /// newest first, with an opaque cursor for the next page.
    pub async fn directory(
        &self,
        network: &str,
        limit: Option<u32>,
        cursor: Option<&str>,
    ) -> Result<Directory, RestError> {
        let mut query = String::new();
        if let Some(limit) = limit {
            query.push_str(&format!("?limit={limit}"));
        }
        if let Some(cursor) = cursor {
            let separator = if query.is_empty() { "?" } else { "&" };
            query.push_str(&format!("{separator}cursor={}", escape_path(cursor)));
        }
        let path = format!("/networks/{}/directory{}", escape_path(network), query);
        let value = self.get_value(&path).await?;
        Ok(serde_json::from_value(value)?)
    }

    /// `GET /api/server-settings` — the operator's own block: the auto-away
    /// default, the upload caps and the host aliases. Read-only from here: every
    /// key of it is written through a door of its own, and this client only ever
    /// shows what the server says it does. Measured on the local grappa: `200`
    /// with `{http_host_aliases, upload: {…9 caps}, auto_away:
    /// {default_debounce_seconds}}`, the same block `server_settings_changed`
    /// pushes when it moves.
    pub async fn server_settings(&self) -> Result<Value, RestError> {
        self.get_value("/api/server-settings").await
    }

    /// `GET /me/totp` — is a second factor armed? `{enabled: bool}`, and nothing
    /// about the secret: this route never exposes one.
    ///
    /// It sits in the `:full_session` scope, so a **per-client token** answers
    /// `403 client_token_scope` while the session bearer `POST /auth/login`
    /// answers gets through (measured 2026-12-01).
    pub async fn me_totp(&self) -> Result<Value, RestError> {
        self.get_value("/me/totp").await
    }

    /// `POST /me/totp/enrollment {password}` — start arming a second factor.
    ///
    /// Password-gated on purpose: confirming an enrolment revokes every other
    /// bearer session and hands out the recovery codes, so a borrowed token
    /// alone must not be able to arm a factor the owner does not hold. The
    /// answer is `{enrollment_token, secret, provisioning_uri}` and the secret
    /// stays **unarmed** until [`Self::totp_confirm`] answers. `409
    /// already_enabled` when one is armed already.
    pub async fn totp_enroll(&self, password: &str) -> Result<Value, RestError> {
        self.post_value(
            "/me/totp/enrollment",
            serde_json::json!({ "password": password }),
        )
        .await
    }

    /// `POST /me/totp/enrollment/confirm {enrollment_token, code}` — arm it.
    ///
    /// The token is the one the enrolment handed out (Phoenix-signed, ten
    /// minutes old at most) and `code` is the six digits the authenticator shows.
    /// The answer is `{enabled: true, recovery_codes: [...]}` — **shown once**,
    /// never readable again — and every other bearer session of the account is
    /// revoked while this one survives (`Accounts.confirm_totp_enrollment/5`).
    /// A wrong code or a stale token is `422 invalid_two_factor`.
    pub async fn totp_confirm(
        &self,
        enrollment_token: &str,
        code: &str,
    ) -> Result<Value, RestError> {
        self.post_value(
            "/me/totp/enrollment/confirm",
            serde_json::json!({ "enrollment_token": enrollment_token, "code": code }),
        )
        .await
    }

    /// `DELETE /me/totp {password}` — disarm the second factor.
    ///
    /// Password-gated like the enrolment, for the same reason and in the other
    /// direction: what a borrowed token could do here is turn a protection off.
    /// Answers `{enabled: false}`.
    pub async fn totp_disable(&self, password: &str) -> Result<Value, RestError> {
        self.delete_json("/me/totp", Some(serde_json::json!({ "password": password })))
            .await
    }

    /// `GET /me/client-tokens` — the account's own tokens, `{tokens: [...]}`,
    /// each `{handle, label, created_at, last_seen_at, ip, user_agent}` and
    /// **never** the secret: the token itself is answered once, at creation.
    pub async fn client_tokens(&self) -> Result<Value, RestError> {
        self.get_value("/me/client-tokens").await
    }

    /// `POST /me/client-tokens {label, password}` — mint one.
    ///
    /// The password is the confirmation, not the credential being stored: the
    /// answer is `{handle, label, token, …}` and `token` is the bearer, shown
    /// **once**. `422 invalid_credentials` for a wrong password, `409
    /// too_many_tokens` at the cap.
    pub async fn client_token_create(&self, label: &str, password: &str) -> Result<Value, RestError> {
        self.post_value(
            "/me/client-tokens",
            serde_json::json!({ "label": label, "password": password }),
        )
        .await
    }

    /// `DELETE /me/client-tokens/:handle` — revoke one. **204**, no body: the
    /// absence of an error is the answer.
    pub async fn client_token_delete(&self, handle: &str) -> Result<(), RestError> {
        self.delete_value(&format!("/me/client-tokens/{}", escape_path(handle)))
            .await
            .map(|_| ())
    }

    /// `POST /me/share-token` — mint a short-TTL link that hands this session to
    /// another device. `{token, expires_at}`, and the web app wraps the two in
    /// the URL whose fragment `/auth/share/consume` reads.
    pub async fn share_token_mint(&self) -> Result<Value, RestError> {
        self.post_value("/me/share-token", serde_json::json!({})).await
    }

    /// `POST /networks/:slug/directory/refresh` — ask the bouncer for a fresh
    /// `LIST` scan. Measured on the local grappa: `202 {}`, and the scan is a
    /// background job — the answer says it started, never that it finished. The
    /// three `directory_*` pushes and `GET …/directory`'s own `captured_at` are
    /// what say how it went, which is why nothing here reads the reply.
    pub async fn directory_refresh(&self, network: &str) -> Result<Value, RestError> {
        let path = format!("/networks/{}/directory/refresh", escape_path(network));
        self.post_value(&path, serde_json::json!({})).await
    }

    /// `GET /networks/:slug/featured` — the recommended channels of one network.
    pub async fn featured(&self, network: &str) -> Result<Featured, RestError> {
        let path = format!("/networks/{}/featured", escape_path(network));
        let value = self.get_value(&path).await?;
        Ok(serde_json::from_value(value)?)
    }

    /// `DELETE /networks/:slug/channels/:channel_id?reason=…` — the PART. It also
    /// drops the channel from autojoin, which is why the reason is validated (and
    /// defaulted) upstream.
    pub async fn part_channel(
        &self,
        network: &str,
        channel: &str,
        reason: Option<&str>,
    ) -> Result<Value, RestError> {
        let mut path = format!(
            "/networks/{}/channels/{}",
            escape_path(network),
            escape_path(channel)
        );
        if let Some(reason) = reason.filter(|text| !text.is_empty()) {
            path.push_str(&format!("?reason={}", urlencode(reason)));
        }
        self.delete_value(&path).await
    }

    /// `DELETE /networks/:slug/invites/:channel` — refuse an invitation.
    ///
    /// Nothing goes upstream: IRC has no DECLINE, so this drops the server's
    /// own `:invited` key and answers `{"ok": true}` (`invites_controller.ex`,
    /// which also broadcasts `window_invite_declined`). Accepting is the ordinary
    /// `POST …/channels`, so an invite needs no second route to say yes.
    pub async fn invite_decline(&self, network: &str, channel: &str) -> Result<Value, RestError> {
        let path = format!(
            "/networks/{}/invites/{}",
            escape_path(network),
            escape_path(channel)
        );
        self.delete_value(&path).await
    }

    /// `GET /networks/:slug/notify` — the watch list and the presence the
    /// server already knows. The live updates ride the user topic
    /// (`notify_list`, `presence_snapshot`, `presence_changed`).
    pub async fn notify_list(&self, network: &str) -> Result<NotifyState, RestError> {
        let path = format!("/networks/{}/notify", escape_path(network));
        let value = self.get_value(&path).await?;
        Ok(serde_json::from_value(value)?)
    }

    /// `POST /networks/:slug/notify` — `{"nicks": […]}`; 201 with the entries.
    pub async fn notify_add(&self, network: &str, nicks: &[String]) -> Result<Value, RestError> {
        let path = format!("/networks/{}/notify", escape_path(network));
        self.post_value(&path, serde_json::json!({ "nicks": nicks }))
            .await
    }

    /// `DELETE /networks/:slug/notify/:nick` — `200 {"ok": true}`.
    pub async fn notify_remove(&self, network: &str, nick: &str) -> Result<Value, RestError> {
        let path = format!(
            "/networks/{}/notify/{}",
            escape_path(network),
            escape_path(nick)
        );
        self.delete_value(&path).await
    }

    /// `DELETE /networks/:slug/notify` — empty the list.
    pub async fn notify_clear(&self, network: &str) -> Result<Value, RestError> {
        let path = format!("/networks/{}/notify", escape_path(network));
        self.delete_value(&path).await
    }

    /// `GET /networks/:slug/archive` — the windows the network still keeps but
    /// no longer shows: joined channels and open queries are excluded by the
    /// server, so every row here is something a reader parted or closed.
    pub async fn archive(&self, network: &str) -> Result<ArchiveList, RestError> {
        let path = format!("/networks/{}/archive", escape_path(network));
        let value = self.get_value(&path).await?;
        Ok(serde_json::from_value(value)?)
    }

    /// `DELETE /networks/:slug/archive/:target` — purge one target's scrollback.
    /// 204 and an empty body on success; `target` is the display name from the
    /// list (a channel name or a nick), not an id.
    pub async fn archive_purge(&self, network: &str, target: &str) -> Result<(), RestError> {
        let path = format!(
            "/networks/{}/archive/{}",
            escape_path(network),
            escape_path(target)
        );
        self.delete_value(&path).await.map(|_| ())
    }

    /// `GET /me/settings/upload-ttl-seconds` — how long this identity wants its
    /// uploads to live, in seconds.
    ///
    /// `null` is a **value here, not an absence**: it means «use the host's
    /// default», and the server round-trips it as such (`user_settings_json.ex`
    /// calls it the absence-of-preference sentinel). A client that turned `null`
    /// into a number would quietly pin the account to a TTL nobody chose.
    pub async fn upload_ttl(&self) -> Result<UploadTtl, RestError> {
        let value = self.get_value("/me/settings/upload-ttl-seconds").await?;
        Ok(serde_json::from_value(value)?)
    }

    /// `PUT /me/settings/upload-ttl-seconds` — `None` clears back to the host's
    /// default, `Some(seconds)` pins it.
    ///
    /// The server takes a positive integer up to a year (31 536 000) and answers
    /// `422 field_errors.upload_ttl_seconds` to anything else — `0` included.
    pub async fn upload_ttl_set(&self, seconds: Option<u32>) -> Result<UploadTtl, RestError> {
        let value = self
            .put_value(
                "/me/settings/upload-ttl-seconds",
                serde_json::json!({ "upload_ttl_seconds": seconds }),
            )
            .await?;
        Ok(serde_json::from_value(value)?)
    }

    /// `GET /me/settings/show-peer-profiles` — whether grappa may ask **other**
    /// people for their CTCP USERINFO profile.
    ///
    /// Off by default, and it takes effect at the session's next (re)spawn: the
    /// switch is on what the bouncer does upstream, not on what a client draws.
    pub async fn peer_profiles(&self) -> Result<ShowPeerProfiles, RestError> {
        let value = self.get_value("/me/settings/show-peer-profiles").await?;
        Ok(serde_json::from_value(value)?)
    }

    /// `PUT /me/settings/show-peer-profiles` — `{"show_peer_profiles": bool}`.
    pub async fn peer_profiles_set(&self, enabled: bool) -> Result<ShowPeerProfiles, RestError> {
        let value = self
            .put_value(
                "/me/settings/show-peer-profiles",
                serde_json::json!({ "show_peer_profiles": enabled }),
            )
            .await?;
        Ok(serde_json::from_value(value)?)
    }

    /// `GET /me/settings/upload-confirm-enabled` — whether an upload asks before
    /// it leaves the device.
    ///
    /// Off by default, and read by the client **at upload time**: a flip takes
    /// effect on the next upload with no session involvement.
    pub async fn upload_confirm(&self) -> Result<UploadConfirm, RestError> {
        let value = self
            .get_value("/me/settings/upload-confirm-enabled")
            .await?;
        Ok(serde_json::from_value(value)?)
    }

    /// `PUT /me/settings/upload-confirm-enabled` — `{"upload_confirm_enabled": bool}`.
    pub async fn upload_confirm_set(&self, enabled: bool) -> Result<UploadConfirm, RestError> {
        let value = self
            .put_value(
                "/me/settings/upload-confirm-enabled",
                serde_json::json!({ "upload_confirm_enabled": enabled }),
            )
            .await?;
        Ok(serde_json::from_value(value)?)
    }

    /// `GET /themes` — the gallery: published themes, built-ins included.
    pub async fn themes(&self) -> Result<ThemesView, RestError> {
        let value = self.get_value("/themes").await?;
        Ok(serde_json::from_value(value)?)
    }

    /// `GET /me/theme` — what this account is wearing, per scheme.
    ///
    /// Both slots may be `null`: a subject that never chose has no theme, and the
    /// client keeps its own palette. That is a real state, not an error.
    pub async fn me_theme(&self) -> Result<ActiveTheme, RestError> {
        let value = self.get_value("/me/theme").await?;
        Ok(serde_json::from_value(value)?)
    }

    /// `GET /me/themes` — the themes **this account owns**, published or not.
    ///
    /// Not the gallery: the gallery is what everybody may wear, this is what this
    /// account may edit, publish and delete. `mine` is `true` on every row here, which
    /// is what makes the two lists impossible to confuse.
    pub async fn my_themes(&self) -> Result<ThemesView, RestError> {
        let value = self.get_value("/me/themes").await?;
        Ok(serde_json::from_value(value)?)
    }

    /// `POST /themes/:id/copy` — take a copy of a gallery theme into this account,
    /// answered `201` with the new theme.
    ///
    /// The way to author without painting: a copy is a theme of yours, editable,
    /// and the original is untouched. Rate-limited and capped by account
    /// (`theme_cap_reached`), because a gallery that anyone may fork has to charge
    /// something for it.
    pub async fn theme_copy(&self, id: i64) -> Result<ThemeSlot, RestError> {
        let path = format!("/themes/{}/copy", id);
        let value = self.post_value(&path, serde_json::json!({})).await?;
        Ok(serde_json::from_value(value)?)
    }

    /// `POST /themes/:id/publish` — make one of ours visible in the gallery.
    pub async fn theme_publish(&self, id: i64) -> Result<ThemeSlot, RestError> {
        let path = format!("/themes/{}/publish", id);
        let value = self.post_value(&path, serde_json::json!({})).await?;
        Ok(serde_json::from_value(value)?)
    }

    /// `POST /themes/:id/unpublish` — take it out again. Somebody already wearing it
    /// keeps wearing it: the choice is stored by id, and an unpublished theme is
    /// still readable by the person who chose it.
    pub async fn theme_unpublish(&self, id: i64) -> Result<ThemeSlot, RestError> {
        let path = format!("/themes/{}/unpublish", id);
        let value = self.post_value(&path, serde_json::json!({})).await?;
        Ok(serde_json::from_value(value)?)
    }

    /// `DELETE /themes/:id` — 204, owner or admin only.
    pub async fn theme_delete(&self, id: i64) -> Result<Value, RestError> {
        let path = format!("/themes/{}", id);
        self.delete_value(&path).await
    }

    /// `POST /themes` — author a theme, `201` with the theme it made.
    ///
    /// The payload is the server's canonical model and it is **all of it**
    /// (`Grappa.Themes.TokenModel.sanitize/1`): `colors` with every one of the 27
    /// keys present and hex, `font_family` from the eight-family allowlist, and
    /// `background` with the always-required `opacity` plus at most one of
    /// `image_id`/`builtin` and a `size` of `cover`/`repeat`. Unknown keys are
    /// dropped and a missing one is `invalid_theme`, so a client cannot half-send a
    /// palette and hope the server fills the gaps — hence `payload` here is a
    /// [`Value`] the UI builds whole, not a struct this client half-owns.
    ///
    /// Rate-limited per subject and capped per account (`429`/`409
    /// theme_cap_reached`): copying has the same ceiling, because a gallery anyone
    /// may fork has to charge somebody.
    pub async fn theme_create(&self, name: &str, payload: Value) -> Result<ThemeSlot, RestError> {
        let value = self
            .post_value("/themes", serde_json::json!({"name": name, "payload": payload}))
            .await?;
        Ok(serde_json::from_value(value)?)
    }

    /// `PATCH /themes/:id` — rewrite one of ours. Owner or admin, `403` otherwise.
    ///
    /// The controller takes `name` and `payload` from the body and nothing else, so
    /// a partial patch is a full payload plus a new name: editing one colour means
    /// resending the other twenty-six, which is why the editor holds them all.
    pub async fn theme_update(
        &self,
        id: i64,
        name: &str,
        payload: Value,
    ) -> Result<ThemeSlot, RestError> {
        let value = self
            .patch_value(
                &format!("/themes/{}", id),
                serde_json::json!({"name": name, "payload": payload}),
            )
            .await?;
        Ok(serde_json::from_value(value)?)
    }

    /// `POST /themes/background` with `{url: …}` — the server fetches the image and
    /// re-hosts it, answering `{image_id}` (a slug, which is what `background.
    /// image_id` then carries).
    ///
    /// The URL is fetched by the **server**, so its refusals are its own: an
    /// `ssrf_blocked` for an address it will not dial, a `not_raster` for something
    /// that is not an image, a `fetch_failed`. This client sends the string and
    /// repeats the answer.
    pub async fn theme_background_url(&self, url: &str) -> Result<ThemeBackground, RestError> {
        let value = self
            .post_value("/themes/background", serde_json::json!({"url": url}))
            .await?;
        Ok(serde_json::from_value(value)?)
    }

    /// `POST /themes/background` with a `file` part — the same answer as the URL
    /// door, with the bytes travelling base64 so both shells send one shape (the
    /// convention `upload_b64` already follows).
    pub async fn theme_background_b64(
        &self,
        filename: &str,
        mime: Option<&str>,
        data_b64: &str,
    ) -> Result<ThemeBackground, RestError> {
        use base64::Engine;
        let bytes = base64::engine::general_purpose::STANDARD.decode(data_b64)?;
        let part = reqwest::multipart::Part::bytes(bytes)
            .file_name(filename.to_string())
            .mime_str(mime.unwrap_or("application/octet-stream"))
            .map_err(RestError::Transport)?;
        let form = reqwest::multipart::Form::new().part("file", part);
        let value = self.post_multipart("/themes/background", form).await?;
        Ok(serde_json::from_value(value)?)
    }

    /// `GET /themes/backgrounds` — the built-in catalogue (`{backgrounds: […]}`).
    ///
    /// The keys are usable as `background.builtin`; the image files themselves are
    /// served by whatever fronts grappa, and this client does not resolve them.
    pub async fn theme_backgrounds(&self) -> Result<Value, RestError> {
        self.get_value("/themes/backgrounds").await
    }

    /// `PUT /me/theme` — choose the pair by id.
    ///
    /// `light` is required by the controller (`%{"light" => light}`), `dark` is
    /// optional, and the answer is the resolved pair: the slots are read back
    /// through the wire, so a client draws what the server stored rather than
    /// what it asked for. An id that is not a theme is a `404`.
    pub async fn me_theme_set(
        &self,
        light: i64,
        dark: Option<i64>,
    ) -> Result<ActiveTheme, RestError> {
        let mut body = serde_json::json!({ "light": light });
        if let Some(dark) = dark {
            body["dark"] = serde_json::json!(dark);
        }
        let value = self.put_value("/me/theme", body).await?;
        Ok(serde_json::from_value(value)?)
    }

    /// One of the per-key settings whose answer is `{<field>: value}`.
    ///
    /// Six doors with one shape: read, write, answer the stored value. They are
    /// named by their path **and** by the field they answer with, because those
    /// differ in spelling (`auto-away-debounce-seconds` on the path,
    /// `auto_away_debounce_seconds` in the body) and a client that guessed one
    /// from the other would write nothing and be told `200`.
    pub async fn setting(&self, which: Setting) -> Result<Value, RestError> {
        self.get_value(which.path()).await
    }

    /// `PUT` the same door: body `{<field>: value}`, answer the stored value.
    ///
    /// Wrapped, not bare, so an empty string and a malformed body stay different
    /// events (the same reason `display-prefs` wraps its map). `null` is a real
    /// value at four of these doors — «no preference» — and is passed through.
    pub async fn setting_set(&self, which: Setting, value: Value) -> Result<Value, RestError> {
        let body = serde_json::json!({ which.field(): value });
        self.put_value(which.path(), body).await
    }

    /// `POST /me/settings/command-counts` — count one use of one verb, and take
    /// the whole map back.
    ///
    /// The body is `{"verb": "whois"}`; the answer is
    /// `{command_counts: {verb: count}}`, which is the map a composer orders its
    /// menu by. Nothing broadcasts a change: another device reads the counts at
    /// its next join of the user topic.
    pub async fn command_count(&self, verb: &str) -> Result<Value, RestError> {
        self.post_value("/me/settings/command-counts", serde_json::json!({ "verb": verb }))
            .await
    }

    /// `GET /me/settings/display-prefs` — the eight display keys, plus whether
    /// the subject ever wrote them.
    ///
    /// The answer is **complete**: the server fills any missing key from its own
    /// defaults, so a client can hand the map straight to a form. A subject who
    /// never wrote one still gets a full map, with `persisted: false`.
    pub async fn display_prefs(&self) -> Result<DisplayPrefsView, RestError> {
        let value = self.get_value("/me/settings/display-prefs").await?;
        Ok(serde_json::from_value(value)?)
    }

    /// `PUT /me/settings/display-prefs` — replace the whole blob.
    ///
    /// Body `{"display_prefs": {...}}`, wrapped so an empty object stays
    /// distinguishable from a malformed body. Full-map, no diff: the keys a
    /// caller does not understand travel back as it read them or they are gone.
    /// The closed sets are the server's (`DISPLAY_TIME_FORMATS`, …), and a
    /// rejected map is `422` with `field_errors.display_prefs` — never a silent
    /// normalisation, because «I typed `HM`» and «you chose `hm`» are not the
    /// same event.
    pub async fn display_prefs_set(
        &self,
        prefs: &DisplayPrefs,
    ) -> Result<DisplayPrefsView, RestError> {
        let value = self
            .put_value(
                "/me/settings/display-prefs",
                serde_json::json!({ "display_prefs": prefs }),
            )
            .await?;
        Ok(serde_json::from_value(value)?)
    }

    /// `GET /me/settings/aliases` — the command aliases of this identity.
    pub async fn aliases(&self) -> Result<AliasMap, RestError> {
        let value = self.get_value("/me/settings/aliases").await?;
        Ok(serde_json::from_value(value)?)
    }

    /// `PUT /me/settings/aliases` — replace the whole map.
    ///
    /// An empty map clears every alias, which is why the body is wrapped under an
    /// `aliases` key: a bare `{}` would be indistinguishable from a malformed
    /// request. A rejected entry is a 422 with `field_errors.aliases`.
    pub async fn aliases_save(
        &self,
        aliases: std::collections::BTreeMap<String, String>,
    ) -> Result<AliasMap, RestError> {
        let value = self
            .put_value(
                "/me/settings/aliases",
                serde_json::json!({ "aliases": aliases }),
            )
            .await?;
        Ok(serde_json::from_value(value)?)
    }

    /// `GET /networks` — every network this subject holds a credential on.
    ///
    /// The list the settings screen reads before it lets anyone write: the
    /// fields it edits are all here, so a form opens on stored values rather
    /// than on blanks that a save would turn into erasures.
    pub async fn networks(&self) -> Result<Vec<NetworkRow>, RestError> {
        let value = self.get_value("/networks").await?;
        Ok(serde_json::from_value(value)?)
    }

    /// `PATCH /networks/:slug` — park or connect the network.
    ///
    /// Body `{connection_state: "connected"|"parked", reason?}`: a park carries
    /// the QUIT reason upstream, so it is the same request the reference client
    /// sends when an operator puts a network to sleep. The answer is the
    /// credential, i.e. the row this client's `/boot` was built from.
    pub async fn network_state(
        &self,
        network: &str,
        state: crate::rest::ConnectionState,
        reason: Option<String>,
    ) -> Result<Credential, RestError> {
        let path = format!("/networks/{}", escape_path(network));
        let mut body = serde_json::json!({ "connection_state": state.as_str() });
        if let Some(reason) = reason {
            body["reason"] = serde_json::json!(reason);
        }
        let value = self.patch_value(&path, body).await?;
        Ok(serde_json::from_value(value)?)
    }

    /// `PATCH /networks/:slug/identity` — nick, ident, realname.
    ///
    /// Omitted keys are left alone, `""` clears: the same omit-versus-blank
    /// contract every settings door on this server keeps. Live-applied: the
    /// server bounces the upstream connection so the network sees the new nick.
    pub async fn network_identity(
        &self,
        network: &str,
        change: IdentityChange,
    ) -> Result<Credential, RestError> {
        let path = format!("/networks/{}/identity", escape_path(network));
        let value = self
            .patch_value(&path, serde_json::to_value(change)?)
            .await?;
        Ok(serde_json::from_value(value)?)
    }

    /// `PATCH /networks/:slug/profile` — the CTCP USERINFO profile.
    ///
    /// Unlike the identity this never bounces the session: the fields ride the
    /// settings bridge to the running one.
    pub async fn network_profile(
        &self,
        network: &str,
        change: ProfileChange,
    ) -> Result<Credential, RestError> {
        let path = format!("/networks/{}/profile", escape_path(network));
        let value = self
            .patch_value(&path, serde_json::to_value(change)?)
            .await?;
        Ok(serde_json::from_value(value)?)
    }

    /// `PATCH /networks/:slug/keep_nick` — the keepnick switch.
    ///
    /// A boolean and nothing else: silence is not «off», so the key is required
    /// and a missing one is a 400 the caller should never earn.
    pub async fn network_keep_nick(
        &self,
        network: &str,
        keep: bool,
    ) -> Result<Credential, RestError> {
        let path = format!("/networks/{}/keep_nick", escape_path(network));
        let value = self
            .patch_value(&path, serde_json::json!({ "keep_nick": keep }))
            .await?;
        Ok(serde_json::from_value(value)?)
    }

    /// `PUT /networks/:slug/password` — the services password the session
    /// identifies with.
    ///
    /// A password is **required** and a blank one is a 400, not «clear it»:
    /// leave-blank-to-keep lives in the client, which simply does not call this
    /// when the box is empty. Sending an empty string here would ask the server
    /// to erase the secret an account identifies with, and no form should be able
    /// to do that by accident.
    pub async fn password_set(
        &self,
        network: &str,
        password: &str,
    ) -> Result<Credential, RestError> {
        let path = format!("/networks/{}/password", escape_path(network));
        let value = self
            .put_value(&path, serde_json::json!({ "password": password }))
            .await?;
        Ok(serde_json::from_value(value)?)
    }

    /// `GET /networks/:slug/server_pass` — whether a registration secret is
    /// stored. The value itself never crosses: it is write-only.
    pub async fn server_pass(&self, network: &str) -> Result<ServerPass, RestError> {
        let path = format!("/networks/{}/server_pass", escape_path(network));
        let value = self.get_value(&path).await?;
        Ok(serde_json::from_value(value)?)
    }

    /// `PUT /networks/:slug/server_pass` — `Some("")` clears, `Some(value)` sets,
    /// and the caller never gets to see what it wrote.
    ///
    /// This secret is spent during **registration**, so it persists only: a live
    /// session picks it up on its next (re)connect, and nothing here bounces a
    /// working connection.
    pub async fn server_pass_set(
        &self,
        network: &str,
        secret: &str,
    ) -> Result<ServerPass, RestError> {
        let path = format!("/networks/{}/server_pass", escape_path(network));
        let value = self
            .put_value(&path, serde_json::json!({ "server_pass": secret }))
            .await?;
        Ok(serde_json::from_value(value)?)
    }

    /// `POST /networks/:slug/nick` — `{"nick": "…"}`, a `202 {"ok": true}`.
    ///
    /// This renames the **live session**; it is not the credential's nick. The
    /// two are different writes with different consequences: `PATCH …/identity`
    /// stores a nick and bounces the connection, while this one changes the nick
    /// the network knows right now, stores nothing, and reconnects nothing. The
    /// confirmation travels back as the `nick_change` event, because the ircd is
    /// the one that decides — the 202 only says the frame went out.
    ///
    /// A session that has not registered yet answers `503 not_registered` (a
    /// `NICK` before `001` is a different protocol state), an empty nick a `400`,
    /// and a `CR`/`LF`/`NUL` byte `400 invalid_line`. A visitor may also earn a
    /// `409 nick_in_use`, which is their login key and not ours to take.
    pub async fn nick_set(&self, network: &str, nick: &str) -> Result<Value, RestError> {
        let path = format!("/networks/{}/nick", escape_path(network));
        self.post_value(&path, serde_json::json!({ "nick": nick }))
            .await
    }

    /// `GET /me/settings/vhost` — the addresses this subject may bind, and the
    /// selection already stored.
    ///
    /// Not per network: a vhost is a property of the **subject**, and grappa
    /// answers one view for all of them (`user_settings_controller.ex`).
    pub async fn vhost(&self) -> Result<VhostView, RestError> {
        let value = self.get_value("/me/settings/vhost").await?;
        Ok(serde_json::from_value(value)?)
    }

    /// `PUT /me/settings/vhost` — `{selection: [address, …]}`.
    ///
    /// Every address must be in the allowed set: the server answers
    /// `403 forbidden_vhost` otherwise, so this is authz at the boundary and not
    /// a check the UI can skip.
    pub async fn vhost_set(&self, selection: Vec<String>) -> Result<VhostView, RestError> {
        let value = self
            .put_value("/me/settings/vhost", serde_json::json!({ "selection": selection }))
            .await?;
        Ok(serde_json::from_value(value)?)
    }

    /// `GET /networks/:slug/perform` — the lines grappa runs server-side at
    /// 001, and whether an oper password is stored (never the password).
    pub async fn perform(&self, network: &str) -> Result<Perform, RestError> {
        let path = format!("/networks/{}/perform", escape_path(network));
        let value = self.get_value(&path).await?;
        Ok(serde_json::from_value(value)?)
    }

    /// `PUT /networks/:slug/perform` — body `{perform_list?, oper_pass?}`.
    ///
    /// `perform_list` replaces the list (`""` clears it); `oper_pass` is
    /// **leave-blank-to-keep**, so an omitted key is not the same as an empty
    /// one and the caller must decide which it means. Persists only: the list is
    /// read at 001, so a live session picks it up on its next reconnect.
    pub async fn perform_save(&self, network: &str, body: Value) -> Result<Perform, RestError> {
        let path = format!("/networks/{}/perform", escape_path(network));
        let value = self.put_value(&path, body).await?;
        Ok(serde_json::from_value(value)?)
    }

    /// `GET /networks/:slug/ignores` — the mask rules of one network.
    pub async fn ignores(&self, network: &str) -> Result<IgnoreState, RestError> {
        let path = format!("/networks/{}/ignores", escape_path(network));
        let value = self.get_value(&path).await?;
        Ok(serde_json::from_value(value)?)
    }

    /// `POST /networks/:slug/ignores` — `{mask, text_pattern}`; 201 with the
    /// whole list back, and the server's `outcome` in the same envelope.
    pub async fn ignore_add(
        &self,
        network: &str,
        mask: &str,
        text_pattern: Option<&str>,
    ) -> Result<Value, RestError> {
        let path = format!("/networks/{}/ignores", escape_path(network));
        self.post_value(
            &path,
            serde_json::json!({ "mask": mask, "text_pattern": text_pattern }),
        )
        .await
    }

    /// `DELETE /networks/:slug/ignores/:mask[?text_pattern=…]` — the pattern
    /// rides the query, not the path: it is not part of the entry's identity
    /// segment, and the server normalises both sides before comparing.
    pub async fn ignore_remove(
        &self,
        network: &str,
        mask: &str,
        text_pattern: Option<&str>,
    ) -> Result<Value, RestError> {
        let path = ignore_path(network, mask, text_pattern);
        self.delete_value(&path).await
    }

    /// `POST /networks/:slug/channels/:channel_id/read-cursor`.
    pub async fn read_cursor(
        &self,
        network: &str,
        channel: &str,
        message_id: i64,
    ) -> Result<Value, RestError> {
        let path = format!(
            "networks/{}/channels/{}/read-cursor",
            escape_path(network),
            escape_path(channel)
        );
        self.post_value(&path, serde_json::json!({ "message_id": message_id }))
            .await
    }
}

/// The one cursor a page may name (§5i).
///
/// The six are **one** mutually exclusive set on the wire — two together is a
/// `400` — so the exclusion is a type here rather than a rule to remember at
/// every call site. Three are row ids, three are epoch milliseconds: ids because
/// a same-millisecond tie straddling a page boundary would skip a row
/// (`?before=<id>` was milliseconds before CP29 R-2), and times because a
/// caller coming from a timestamp (a date, an archive line) has no id to name.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Cursor {
    /// Rows older than this id — paging back.
    Before(i64),
    /// Rows newer than this id — resuming a gap after a reconnect.
    After(i64),
    /// Rows straddling this id, half either side.
    Around(i64),
    /// Rows strictly older than this epoch-ms `server_time`.
    BeforeTime(i64),
    /// Rows strictly newer than this epoch-ms `server_time`.
    AfterTime(i64),
    /// Rows straddling this epoch-ms `server_time`.
    AroundTime(i64),
}

impl Cursor {
    /// The parameter name the controller reads, and the value it gets.
    fn named(self) -> (&'static str, i64) {
        match self {
            Cursor::Before(id) => ("before", id),
            Cursor::After(id) => ("after", id),
            Cursor::Around(id) => ("around", id),
            Cursor::BeforeTime(t) => ("before_time", t),
            Cursor::AfterTime(t) => ("after_time", t),
            Cursor::AroundTime(t) => ("around_time", t),
        }
    }
}

/// One page of scrollback. At most one cursor is set; `limit` is capped by the
/// server at 200, and a new client asks for less than that.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Page {
    pub cursor: Option<Cursor>,
    pub limit: Option<u32>,
}

impl Page {
    /// The query string, leading `?` included, or an empty string.
    pub fn query(self) -> String {
        let mut parts: Vec<String> = Vec::new();
        if let Some(cursor) = self.cursor {
            let (name, value) = cursor.named();
            parts.push(format!("{name}={value}"));
        }
        if let Some(limit) = self.limit {
            parts.push(format!("limit={limit}"));
        }
        if parts.is_empty() {
            String::new()
        } else {
            format!("?{}", parts.join("&"))
        }
    }
}

/// `GET …/messages/count?after=<id>&cap=<n>` — the gap probe (§5e).
///
/// `count` is the raw number of rows after the anchor, own-authored included:
/// it answers «is contiguous paging achievable», not «how much is there to
/// read». The display split (`messages` + `events`) is the same partition `/me`
/// seeds the unread pills with, and it is **absent** when the caller sent a
/// `cap` — the capped mode is the threshold alone, and a missing key is not a
/// zero to paper over.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, serde::Deserialize, serde::Serialize)]
pub struct MessageCount {
    pub count: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub messages: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub events: Option<u64>,
}

/// One path segment, percent-encoded. A channel starts with `#`, which is a
/// fragment delimiter to every url parser: `#it-opers` must go out as
/// `%23it-opers` or the server sees a channel named "" and a fragment. Only
/// the unreserved set survives unescaped, so `&`, `+` and `!` in a channel
/// name travel intact too.
/// A query value, percent-encoded. Same rule as a path segment: everything but
/// the unreserved set travels escaped, so a reason with `&` or `#` cannot end the
/// parameter early.
fn urlencode(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for byte in value.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' => {
                out.push(byte as char)
            }
            _ => out.push_str(&format!("%{byte:02X}")),
        }
    }
    out
}

fn escape_path(segment: &str) -> String {
    let mut out = String::with_capacity(segment.len());
    for byte in segment.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' => {
                out.push(byte as char)
            }
            other => out.push_str(&format!("%{other:02X}")),
        }
    }
    out
}

/// The path of one ignore entry: the mask is a segment, the text pattern a query
/// value. Both are percent-encoded, because a mask carries `!`/`@` and the
/// pattern can carry anything at all — an unencoded `?` there would silently
/// truncate it into a different rule.
fn ignore_path(network: &str, mask: &str, text_pattern: Option<&str>) -> String {
    let base = format!(
        "/networks/{}/ignores/{}",
        escape_path(network),
        escape_path(mask)
    );
    match text_pattern {
        Some(pattern) if !pattern.is_empty() => {
            format!("{base}?text_pattern={}", escape_path(pattern))
        }
        _ => base,
    }
}

impl From<serde_json::Error> for RestError {
    fn from(error: serde_json::Error) -> Self {
        // A body that does not match the documented shape is the **server's** business:
        // a `502` with a word for it, not a `400`. The shells turn this status into the
        // refusal they answer, and `status: 0` became `StatusCode::from_u16(0)`
        // -> `400` — «your request was wrong» about an answer this build could not read.
        RestError::Api(ApiError {
            status: 502,
            code: Some("decode".to_string()),
            body: Value::String(error.to_string()),
            retry_after_ms: None,
        })
    }
}

/// A body with every line break turned into a space (see `send_message`).
fn one_line(body: &str) -> String {
    let mut out = String::with_capacity(body.len());
    let mut space = false;
    for character in body.chars() {
        if character == '\r' || character == '\n' {
            space = true;
            continue;
        }
        if space {
            // One break is one space: the indentation on the next line was never text
            // anybody typed into a channel.
            if character.is_whitespace() {
                continue;
            }
            if !out.is_empty() {
                out.push(' ');
            }
            space = false;
        }
        out.push(character);
    }
    out
}

/// The path segment a channel or a network needs.
#[cfg(test)]
mod tests {
    /// A draft with a line break in it is one line by the time it reaches the door: RFC
    /// 2812 §2.3 forbids CR and LF in a parameter, and a bouncer has nowhere to put a
    /// second line.
    #[test]
    fn a_body_with_a_line_break_is_one_line() {
        assert_eq!(super::one_line("ciao\na tutti"), "ciao a tutti");
        assert_eq!(super::one_line("  ciao\r\n  a tutti  "), "  ciao a tutti  ");
        assert_eq!(super::one_line("nessun ritorno"), "nessun ritorno");
    }

    use super::*;

    #[test]
    fn a_network_change_sends_only_the_fields_it_names() {
        // Omitted is «leave it», `""` is «clear it»: a `null` would be a value
        // the server has to refuse, so the key must be absent.
        let nick_only = IdentityChange {
            nick: Some("tazzina2".into()),
            ..IdentityChange::default()
        };
        assert_eq!(
            serde_json::to_value(nick_only).unwrap(),
            serde_json::json!({ "nick": "tazzina2" })
        );

        let clearing = IdentityChange {
            realname: Some(String::new()),
            ..IdentityChange::default()
        };
        assert_eq!(
            serde_json::to_value(clearing).unwrap(),
            serde_json::json!({ "realname": "" })
        );

        // The profile's five fields travel un-prefixed: `profile_age` is a
        // storage column, not a name a client should learn.
        let profile = ProfileChange {
            age: Some("40".into()),
            location: Some("Bologna".into()),
            ..ProfileChange::default()
        };
        assert_eq!(
            serde_json::to_value(profile).unwrap(),
            serde_json::json!({ "age": "40", "location": "Bologna" })
        );

        assert_eq!(ConnectionState::Connected.as_str(), "connected");
        assert_eq!(ConnectionState::Parked.as_str(), "parked");
    }

    #[test]
    fn a_credential_decodes_from_the_shape_the_server_renders() {
        // Read off `Wire.credential_to_json/1`: the fields a settings write
        // answers with, including the un-prefixed profile and the avatar URL.
        let body = serde_json::json!({
            "network": "azzurra",
            "nick": "tazzina",
            "ident": "tazzina",
            "realname": "Tazzina",
            "sasl_user": null,
            "auth_method": "auto",
            "auth_command_template": null,
            "autojoin_channels": ["#tazzina"],
            "connection_state": "parked",
            "connection_state_reason": "notte",
            "connection_state_changed_at": "2026-11-30T22:00:00Z",
            "age": "40",
            "gender": null,
            "location": "Bologna",
            "languages": "it, en",
            "custom": null,
            "keep_nick": true,
            "avatar_url": "https://grappa.example/uploads/abc",
            "inserted_at": "2026-01-01T00:00:00Z",
            "updated_at": "2026-11-30T22:00:00Z"
        });
        let credential: Credential = serde_json::from_value(body).unwrap();
        assert_eq!(credential.network, "azzurra");
        assert_eq!(credential.connection_state.as_deref(), Some("parked"));
        assert_eq!(credential.age.as_deref(), Some("40"));
        assert!(credential.gender.is_none());
        assert!(credential.keep_nick);
        assert_eq!(credential.autojoin_channels, vec!["#tazzina".to_string()]);
    }

    #[test]
    fn a_server_pass_answer_carries_set_ness_and_never_the_secret() {
        // `GET /networks/:slug/server_pass` is `{server_pass_set: bool}`: the
        // registration secret is write-only, so a client that drew a value here
        // would be drawing something the server never sent.
        let set: ServerPass =
            serde_json::from_value(serde_json::json!({ "server_pass_set": true })).unwrap();
        assert!(set.server_pass_set);

        let absent: ServerPass =
            serde_json::from_value(serde_json::json!({ "server_pass_set": false })).unwrap();
        assert!(!absent.server_pass_set);

        // A body that forgot the key reads as «none» instead of panicking: the
        // column is a boolean with a default, and silence about it is not a secret.
        let blank: ServerPass = serde_json::from_value(serde_json::json!({})).unwrap();
        assert!(!blank.server_pass_set);
    }

    #[test]
    fn a_network_row_decodes_from_the_shape_the_list_renders() {
        // Read off `Wire.network_with_nick_to_json/4`: the row `GET /networks`
        // answers, which is where the settings pane reads what to draw. It is
        // NOT a credential — `id`, `slug` and `services_flavor` are the
        // network's, and the SASL columns are not on the list at all.
        let body = serde_json::json!({
            "kind": "user",
            "id": 7,
            "slug": "azzurra",
            "services_flavor": "atheme",
            "nick": "tazzina",
            "ident": "tazzina",
            "realname": "Tazzina",
            "connection_state": "connected",
            "connection_state_reason": null,
            "connection_state_changed_at": "2026-11-30T22:00:00Z",
            "connection": { "server": "irc.example.org", "port": 6697, "tls": true, "registered": true },
            "age": "40",
            "gender": null,
            "location": "Bologna",
            "languages": "it, en",
            "custom": null,
            "keep_nick": true,
            "avatar_url": null,
            "inserted_at": "2026-01-01T00:00:00Z",
            "updated_at": "2026-11-30T22:00:00Z"
        });
        let row: NetworkRow = serde_json::from_value(body).unwrap();
        assert_eq!(row.slug, "azzurra");
        assert_eq!(row.id, Some(7));
        assert_eq!(row.nick.as_deref(), Some("tazzina"));
        assert_eq!(row.age.as_deref(), Some("40"));
        assert!(row.keep_nick);
        // `connection` is passed through untouched: this crate never reads it,
        // and pinning the fields here would make a server addition a decode error.
        assert_eq!(row.connection.unwrap()["port"], 6697);

        // The minimum a row can be: a slug, and every other column absent.
        let sparse: NetworkRow =
            serde_json::from_value(serde_json::json!({ "slug": "blu" })).unwrap();
        assert_eq!(sparse.slug, "blu");
        assert!(!sparse.keep_nick);
        assert!(sparse.connection_state.is_none());
    }

    /// A failure with a cause, which is the shape `reqwest` hands us: the
    /// outer sentence says what was attempted, the source says what went wrong.
    #[derive(Debug)]
    struct Wrapped(&'static str, Option<Box<Wrapped>>);
    impl std::fmt::Display for Wrapped {
        fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            formatter.write_str(self.0)
        }
    }

    impl std::error::Error for Wrapped {
        fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
            self.1.as_deref().map(|inner| inner as &(dyn std::error::Error + 'static))
        }
    }

    #[test]
    fn a_failure_is_reported_with_the_cause_that_explains_it() {
        let nested = Wrapped(
            "error sending request for url (https://grappa.example/api/config)",
            Some(Box::new(Wrapped(
                "dns error: failed to lookup address information",
                None,
            ))),
        );
        assert_eq!(
            detail(&nested),
            "error sending request for url (https://grappa.example/api/config): \
             dns error: failed to lookup address information"
        );
        // A failure with nothing under it stays one sentence: no dangling «: ».
        assert_eq!(detail(&Wrapped("nothing underneath", None)), "nothing underneath");
    }

    #[test]
    fn a_channel_hash_is_escaped_and_nothing_else_is_mangled() {
        assert_eq!(escape_path("#it-opers"), "%23it-opers");
        assert_eq!(escape_path("#tazzina"), "%23tazzina");
        assert_eq!(escape_path("azzurra"), "azzurra");
        // RFC 1459 channels are allowed `+`, `!` and `&`; a `%2B` is the same
        // channel, but only one of the two survives a proxy that unescapes.
        assert_eq!(escape_path("#c++"), "%23c%2B%2B");
        assert_eq!(escape_path("#a&b"), "%23a%26b");
        assert_eq!(escape_path("#a/b"), "%23a%2Fb");
    }

    fn api(status: u16, body: Value) -> ApiError {
        let code = body
            .get("error")
            .and_then(Value::as_str)
            .map(str::to_string);
        let retry_after_ms = body.get("retry_after_ms").and_then(Value::as_u64);
        ApiError {
            status,
            code,
            body,
            retry_after_ms,
        }
    }

    #[test]
    fn documented_error_tokens_are_distinguishable() {
        let bad = api(401, serde_json::json!({"error": "invalid_credentials"}));
        assert!(bad.is_bad_credential());
        assert!(!bad.is_client_token_scope());

        let scoped = api(403, serde_json::json!({"error": "client_token_scope"}));
        assert!(scoped.is_client_token_scope());
        assert!(!scoped.is_bad_credential());

        let flood = api(
            429,
            serde_json::json!({"error": "too_many_attempts", "retry_after_ms": 900000}),
        );
        assert_eq!(flood.retry_after_ms, Some(900_000));
        assert!(!flood.is_bad_credential());
    }

    #[test]
    fn the_two_retry_answers_are_both_milliseconds() {
        // The body already speaks milliseconds; the header speaks seconds. The field
        // does not, so one of the two has to be converted — and the body wins when it
        // is there, because it is the server's own arithmetic.
        assert_eq!(retry_after(Some(900_000), Some(30)), Some(900_000));
        assert_eq!(retry_after(None, Some(30)), Some(30_000));
        assert_eq!(retry_after(None, None), None);
    }

    #[test]
    fn a_426_names_the_floor_it_wants() {
        let upgrade = api(
            426,
            serde_json::json!({
                "error": "upgrade_required",
                "protocol_version": 2,
                "min_protocol_version": 2
            }),
        );
        assert!(upgrade.is_upgrade_required());
        assert_eq!(upgrade.protocol_floor(), Some((2, 2)));
    }

    #[test]
    fn urls_join_onto_a_base_with_a_path() {
        let rest = Rest::new(Url::parse("https://example.test/").unwrap())
            .unwrap()
            .with_client_id("11111111-1111-4111-8111-111111111111");
        assert_eq!(
            rest.url("/api/config").unwrap().as_str(),
            "https://example.test/api/config"
        );
        assert_eq!(rest.client_id(), "11111111-1111-4111-8111-111111111111");
    }

    #[test]
    fn a_login_body_needs_a_token() {
        let login: Login = serde_json::from_value(serde_json::json!({
            "token": "t",
            "subject": {"kind": "user", "id": "u1", "name": "vjt"}
        }))
        .unwrap();
        assert_eq!(login.token, "t");
        assert_eq!(
            login.subject,
            Some(Subject::User {
                id: "u1".into(),
                name: "vjt".into()
            })
        );
        // A login reply without a token is not a login reply.
        assert!(serde_json::from_value::<Login>(serde_json::json!({"subject": {}})).is_err());
    }

    #[test]
    fn an_upload_reply_carries_url_slug_and_expiry() {
        // Measured: 201 {"url":"…/uploads/<slug>.png","slug":"…","expires_at":"…"}
        let upload: Upload = serde_json::from_value(serde_json::json!({
            "url": "https://localhost/uploads/66o6o4ckoicsqqy2d7v25xtjlm.png",
            "slug": "66o6o4ckoicsqqy2d7v25xtjlm",
            "expires_at": "2026-11-30T21:53:02Z"
        }))
        .unwrap();
        assert_eq!(upload.slug, "66o6o4ckoicsqqy2d7v25xtjlm");
        // The refusal shapes are plain error bodies, handled by `finish`.
        let too_large = serde_json::json!({"error": "file_too_large", "max_bytes": 10485760});
        assert_eq!(too_large["error"], "file_too_large");
    }

    #[test]
    fn a_notify_state_decodes_entries_and_presence() {
        // Measured: GET /networks/:slug/notify → 200 with both maps.
        let state: NotifyState = serde_json::from_value(serde_json::json!({
            "entries": [{"network_id": 1, "nick": "ax", "added_at": "2026-11-29T22:05:24Z"}],
            "presence": {"ax": "offline"}
        }))
        .unwrap();
        assert_eq!(state.entries[0].nick, "ax");
        assert_eq!(state.presence.get("ax").map(String::as_str), Some("offline"));
        // An empty list still answers with both fields.
        let empty: NotifyState =
            serde_json::from_value(serde_json::json!({"entries": [], "presence": {}})).unwrap();
        assert!(empty.entries.is_empty());
    }

    #[test]
    fn a_login_body_always_carries_the_three_keys() {
        // The flag is not an option to omit: `false` is a session the server
        // keeps, and that is what every caller so far asks for.
        assert_eq!(
            login_body("azzurra", "s3greto", false),
            serde_json::json!({"identifier": "azzurra", "password": "s3greto", "incognito": false})
        );
        // A blank password is a guest, and it travels as an empty **string**:
        // a missing key or a `null` would be a different request.
        assert_eq!(
            login_body("probe", "", true),
            serde_json::json!({"identifier": "probe", "password": "", "incognito": true})
        );
    }

    #[test]
    fn a_202_two_factor_body_is_a_challenge_not_a_refusal() {
        // Measured on the local bouncer after TOTP enrollment.
        let step = login_step_of(serde_json::json!({
            "two_factor_required": true,
            "challenge_token": "SFMyNTY.challenge"
        }))
        .unwrap();
        match step {
            LoginStep::Totp { challenge_token } => assert_eq!(challenge_token, "SFMyNTY.challenge"),
            _ => panic!("a 202 with a challenge_token is a TOTP step"),
        }
        // The same 202 for an account whose second factor is a passkey: the options
        // ride in place of the token (`auth_controller.ex`, the `passkey_options`
        // branch) and are carried through untouched.
        let step = login_step_of(serde_json::json!({
            "two_factor_required": true,
            "passkey_options": {
                "challenge_id": "ch-1",
                "public_key": {"challenge": "aGk", "rp_id": "example.org"}
            }
        }))
        .unwrap();
        match step {
            LoginStep::Passkey { options } => {
                assert_eq!(options["challenge_id"], "ch-1");
                assert_eq!(options["public_key"]["rp_id"], "example.org");
            }
            _ => panic!("a 202 with passkey_options is a passkey step"),
        }
        // Neither token nor options is not a step this client knows: pretending the
        // login finished would ask for a password nobody has.
        assert!(login_step_of(serde_json::json!({"two_factor_required": true})).is_err());
        // A 200 after /auth/totp/verify is an ordinary login reply.
        let step = login_step_of(serde_json::json!({
            "token": "t",
            "subject": {"kind": "user", "id": "u1", "name": "tazzina"}
        }))
        .unwrap();
        assert!(matches!(step, LoginStep::Done(_)));
        // A legacy 2xx body carrying an `error` token is still a refusal.
        assert!(login_step_of(serde_json::json!({"error": "invalid_credentials"})).is_err());
    }

    /// The query a `Page` builds, so each case reads as the cursor it names.
    fn page(cursor: Cursor, limit: Option<u32>) -> String {
        Page {
            cursor: Some(cursor),
            limit,
        }
        .query()
    }

    #[test]
    fn a_page_names_one_cursor_and_a_limit() {
        // Paging back is `before`, resuming is `after`; both at once is the
        // 400 the contract documents, so `Page` can only build one by choice.
        assert_eq!(page(Cursor::Before(41), None), "?before=41");
        assert_eq!(page(Cursor::After(7), Some(50)), "?after=7&limit=50");
        assert_eq!(Page::default().query(), "");
    }

    /// The three time cursors are the other arm of the same six-way exclusion,
    /// and each keeps its own name: a caller coming from a date sends the
    /// epoch-ms number a row's own `server_time` already carries.
    #[test]
    fn a_time_cursor_keeps_its_own_name_and_value() {
        assert_eq!(
            page(Cursor::BeforeTime(1795864159495), None),
            "?before_time=1795864159495"
        );
        assert_eq!(page(Cursor::AfterTime(1), None), "?after_time=1");
        assert_eq!(
            page(Cursor::AroundTime(42), Some(20)),
            "?around_time=42&limit=20"
        );
        assert_eq!(page(Cursor::Around(9), None), "?around=9");
    }

    /// The count's two shapes: without a `cap` the display split rides along,
    /// with one the server omits it, and an absent key is not a zero.
    #[test]
    fn the_count_keeps_the_split_optional() {
        let split: MessageCount =
            serde_json::from_value(serde_json::json!({"count": 37, "messages": 30, "events": 7}))
                .unwrap();
        assert_eq!(split.count, 37);
        assert_eq!(split.messages, Some(30));
        assert_eq!(split.events, Some(7));

        let capped: MessageCount =
            serde_json::from_value(serde_json::json!({"count": 200})).unwrap();
        assert_eq!(capped.count, 200);
        assert_eq!(capped.messages, None);
    }

    /// The pair, as a URL: the mask is a segment (it carries `!`, `*`, `@`) and
    /// the text pattern is a query value, which is the shape the controller
    /// reads back. An empty pattern is the mask-only rule, not `?text_pattern=`.
    #[test]
    fn an_ignore_path_keeps_the_pattern_in_the_query_and_escapes_both() {
        assert_eq!(
            ignore_path("azzurra", "evil!*@*", None),
            "/networks/azzurra/ignores/evil%21%2A%40%2A"
        );
        assert_eq!(
            ignore_path("azzurra", "evil!*@*", Some("porca miseria")),
            "/networks/azzurra/ignores/evil%21%2A%40%2A?text_pattern=porca%20miseria"
        );
        assert_eq!(
            ignore_path("azzurra", "x", Some("")),
            "/networks/azzurra/ignores/x"
        );
    }
}
