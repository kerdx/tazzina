//! A theme's token model: grappa's closed vocabulary, written once.
//!
//! `POST /themes` and `PATCH /themes/:id` take the **whole** model or nothing.
//! `Grappa.Themes.TokenModel.sanitize/1` is a collect-or-bail over the frozen 27
//! colour keys, refuses a family outside its eight-family allowlist, and reads a
//! `background` for an always-required `opacity` plus at most one of
//! `image_id`/`builtin` and a `size` of `cover`/`repeat`. One hex short is a
//! `422 validation_failed` that names no field, so the client is the one that has
//! to know all 27 — and *which* one is wrong is the difference between a bug
//! report and a click.
//!
//! That knowledge used to live twice in the webview: `ui/src/themeDraft.ts` redid
//! the sanitizer at every keystroke, and `ui/src/serverTheme.ts` projected the
//! vocabulary onto this shell's own tokens. It is here now, and the webview is
//! left with what only a browser can do: writing the custom properties it is
//! handed onto `<html>`, and turning a refusal code into a sentence in the
//! reader's language (the copy is the catalogue's, in `ui/src/locales`).
//!
//! The seam is [`with_theme_model`], the same shape as
//! [`crate::with_mirc`]: the answers a theme screen already opens on arrive
//! carrying what the screen used to derive — the closed vocabulary on the answer
//! (`model`), and per owned row its `draft` (the form's starting state) and its
//! `variables` (the projection). A field the webview would have to derive is a
//! field this module should have sent.

use std::collections::BTreeMap;

use serde_json::{json, Map, Value};

/// The 27 colour tokens, in the server's own order (`TokenModel.color_keys/0`).
pub const COLOR_KEYS: [&str; 27] = [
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

/// The eleven roles that come before the nick slots: the page, the two surfaces,
/// the two inks, the accent and the four sigil inks.
pub const BASE_ROLES: [&str; 11] = [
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
];

/// `nick_0` … `nick_15`: how a peer's name is picked out.
pub const NICK_ROLES: [&str; 16] = [
    "nick_0", "nick_1", "nick_2", "nick_3", "nick_4", "nick_5", "nick_6", "nick_7", "nick_8",
    "nick_9", "nick_10", "nick_11", "nick_12", "nick_13", "nick_14", "nick_15",
];

/// The closed font-family allowlist (`TokenModel.font_families/0`).
pub const FONT_FAMILIES: [&str; 8] = [
    "mono-default",
    "jetbrains-mono",
    "fira-code",
    "iosevka",
    "hack",
    "cascadia-code",
    "source-code-pro",
    "ibm-plex-mono",
];

/// `cover`/`repeat` — the two sizing modes the server stores.
pub const SIZE_MODES: [&str; 2] = ["cover", "repeat"];

/// The palette the server itself defaults to, so a new theme starts valid and the
/// first save is not a validation lesson.
pub const DEFAULT_COLORS: [(&str, &str); 27] = [
    ("bg", "#0a0a0a"),
    ("bg_alt", "#111111"),
    ("fg", "#e0e0e0"),
    ("accent", "#5fafd7"),
    ("muted", "#707070"),
    ("border", "#1f1f1f"),
    ("mention", "#2a1f00"),
    ("mode_op", "#d77070"),
    ("mode_halfop", "#d7af5f"),
    ("mode_voiced", "#70d770"),
    ("mode_plain", "#e0e0e0"),
    ("nick_0", "#ff8c8c"),
    ("nick_1", "#ffb060"),
    ("nick_2", "#ffd060"),
    ("nick_3", "#d8e060"),
    ("nick_4", "#90d870"),
    ("nick_5", "#60d8a8"),
    ("nick_6", "#60d8d8"),
    ("nick_7", "#60b8e8"),
    ("nick_8", "#88a8ff"),
    ("nick_9", "#b890ff"),
    ("nick_10", "#e088e0"),
    ("nick_11", "#ff90c0"),
    ("nick_12", "#e0a888"),
    ("nick_13", "#c0c0c0"),
    ("nick_14", "#a0e8b8"),
    ("nick_15", "#f0d090"),
];

/// The default under one colour key, or nothing for a key the model does not
/// have — the same «closed vocabulary» the sanitizer enforces.
pub fn default_color(key: &str) -> Option<&'static str> {
    DEFAULT_COLORS
        .iter()
        .find(|(name, _)| *name == key)
        .map(|(_, hex)| *hex)
}

/// `#abc` → `#aabbcc`, lowercased: what the server stores, so what the form
/// shows. Surrounding space is forgiven; anything but the two bare forms is not.
pub fn expand_hex(value: &str) -> Option<String> {
    let digits = value.trim().strip_prefix('#')?;
    if !digits.chars().all(|digit| digit.is_ascii_hexdigit()) {
        return None;
    }
    let lower = digits.to_ascii_lowercase();
    let chars: Vec<char> = lower.chars().collect();
    match chars.len() {
        3 => Some(format!(
            "#{0}{0}{1}{1}{2}{2}",
            chars[0], chars[1], chars[2]
        )),
        6 => Some(format!("#{lower}")),
        _ => None,
    }
}

/// A bare `#rgb` or `#rrggbb`, case-insensitive — and nothing else, ever.
///
/// The closed vocabulary is the defence: a theme is CSS, and a colour slot
/// carrying `url(…)` or `red; }body{` is how a theme becomes a script. This is
/// the check the projection makes before it writes a custom property, so a value
/// the sanitizer should have refused still cannot reach the stylesheet.
pub fn is_hex(value: &str) -> bool {
    match value.strip_prefix('#') {
        Some(digits) => {
            matches!(digits.len(), 3 | 6) && digits.chars().all(|digit| digit.is_ascii_hexdigit())
        }
        None => false,
    }
}

/// The `background` half of a theme: one source at most, plus the size and the
/// opacity the server always requires.
#[derive(Debug, Clone, PartialEq)]
pub struct Background {
    /// 0…1, clamped on the way out.
    pub opacity: f64,
    /// One of [`SIZE_MODES`].
    pub size: String,
    /// A slug from `POST /themes/background`.
    pub image_id: Option<String>,
    /// A key from `GET /themes/backgrounds`. Never both, never neither's pair.
    pub builtin: Option<String>,
}

/// The theme editor's state: what the form holds, before it is a payload.
///
/// The keys are the model's own (camelCase for the two the webview names —
/// `fontFamily`, `imageId`), so moving the model here did not rename a field
/// under the components that draw it.
#[derive(Debug, Clone, PartialEq)]
pub struct Draft {
    /// The id of an owned theme when this is an edit, `None` when it is a new one.
    pub id: Option<i64>,
    pub name: String,
    /// All 27 keys, always: a draft is never short, which is the whole point.
    pub colors: BTreeMap<String, String>,
    pub font_family: String,
    pub background: Background,
}

impl Draft {
    /// A new theme: the server's own palette, so the first save cannot be refused.
    pub fn empty() -> Draft {
        Draft {
            id: None,
            name: String::new(),
            colors: DEFAULT_COLORS
                .iter()
                .map(|(key, hex)| ((*key).to_string(), (*hex).to_string()))
                .collect(),
            font_family: FONT_FAMILIES[0].to_string(),
            background: Background {
                opacity: 0.5,
                size: SIZE_MODES[0].to_string(),
                image_id: None,
                builtin: None,
            },
        }
    }

    /// An owned row, back into the form.
    pub fn from_slot(slot: &Value) -> Draft {
        Draft::from_row(
            slot.get("id").and_then(Value::as_i64),
            slot.get("name").and_then(Value::as_str).unwrap_or_default(),
            slot.get("payload").unwrap_or(&Value::Null),
        )
    }

    /// The same, from the three parts a row is made of, so a walker over an answer
    /// does not have to clone the row it is standing on.
    pub fn from_row(id: Option<i64>, name: &str, payload: &Value) -> Draft {
        let mut draft = Draft::empty();
        draft.id = id;
        draft.name = name.to_string();
        draft.absorb(payload);
        draft
    }

    /// A payload a **form** wrote, read strictly: the shape as leniently as a stored
    /// row, but the colours exactly as they arrived.
    ///
    /// The difference matters. Opening a row the server sent falls back to the
    /// default palette for a field this client cannot read — blanking the form would
    /// be worse. A payload on its way *to* the server is the form's own, and a
    /// colour the server would refuse has to be nameable, not quietly replaced by a
    /// default the reader never chose.
    pub fn strict(name: &str, payload: &Value) -> Draft {
        let mut draft = Draft::from_row(None, name, payload);
        draft.colors.clear();
        if let Some(colors) = payload.get("colors").and_then(Value::as_object) {
            for key in COLOR_KEYS {
                if let Some(text) = colors.get(key).and_then(Value::as_str) {
                    draft.colors.insert(key.to_string(), text.to_string());
                }
            }
        }
        draft
    }

    /// Read a `{colors, font_family, background}` payload into the form's state.
    ///
    /// Every field is read defensively: a key the server grows later is not
    /// carried, and anything unreadable keeps the default rather than blanking the
    /// form — a theme whose `bg` is `chartreuse` should open on a usable palette,
    /// not on an empty swatch.
    pub fn absorb(&mut self, payload: &Value) {
        if let Some(colors) = payload.get("colors").and_then(Value::as_object) {
            for key in COLOR_KEYS {
                if let Some(text) = colors.get(key).and_then(Value::as_str) {
                    if let Some(hex) = expand_hex(text) {
                        self.colors.insert(key.to_string(), hex);
                    }
                }
            }
        }
        if let Some(family) = payload.get("font_family").and_then(Value::as_str) {
            if FONT_FAMILIES.contains(&family) {
                self.font_family = family.to_string();
            }
        }
        let Some(background) = payload.get("background") else {
            return;
        };
        if let Some(opacity) = background.get("opacity").and_then(Value::as_f64) {
            if opacity.is_finite() {
                self.background.opacity = opacity.clamp(0.0, 1.0);
            }
        }
        if let Some(size) = background.get("size").and_then(Value::as_str) {
            if SIZE_MODES.contains(&size) {
                self.background.size = size.to_string();
            }
        }
        if let Some(image) = background.get("image_id").and_then(Value::as_str) {
            self.background.image_id = Some(image.to_string());
        }
        if let Some(builtin) = background.get("builtin").and_then(Value::as_str) {
            self.background.builtin = Some(builtin.to_string());
        }
    }

    /// The form's shape, as the webview reads it.
    pub fn to_json(&self) -> Value {
        json!({
            "id": self.id,
            "name": self.name,
            "colors": self.colors,
            "fontFamily": self.font_family,
            "background": {
                "opacity": self.background.opacity,
                "size": self.background.size,
                "imageId": self.background.image_id,
                "builtin": self.background.builtin,
            },
        })
    }
}

/// The keys whose colour is not a usable hex, in the server's order.
///
/// Answered rather than reduced to a boolean because «the palette is not valid»
/// is not a sentence a reader can act on: the door names the field instead.
pub fn invalid_colors(draft: &Draft) -> Vec<&'static str> {
    COLOR_KEYS
        .iter()
        .filter(|key| match draft.colors.get(**key) {
            Some(value) => expand_hex(value).is_none(),
            None => true,
        })
        .copied()
        .collect()
}

/// The name is required by the changeset, which does not trim it.
pub fn name_problem(draft: &Draft) -> bool {
    draft.name.trim().is_empty()
}

/// The canonical payload: the three keys `sanitize/1` demands, and nothing else —
/// an unknown key would be dropped there anyway, and sending it would suggest it
/// travelled.
///
/// `image_id` and `builtin` are mutually exclusive: a background is either an
/// upload or a catalogue entry, and sending both is `invalid_theme`.
pub fn payload_of(draft: &Draft) -> Value {
    let mut colors = Map::new();
    for key in COLOR_KEYS {
        let value = match draft.colors.get(key) {
            // A value the server would refuse travels as it is, so the refusal is
            // about the colour rather than about a missing key.
            Some(raw) => expand_hex(raw).unwrap_or_else(|| raw.clone()),
            None => default_color(key).unwrap_or_default().to_string(),
        };
        colors.insert(key.to_string(), Value::String(value));
    }
    let mut background = Map::new();
    background.insert(
        "opacity".to_string(),
        json!(draft.background.opacity.clamp(0.0, 1.0)),
    );
    background.insert("size".to_string(), json!(draft.background.size));
    if let Some(image) = &draft.background.image_id {
        background.insert("image_id".to_string(), json!(image));
    } else if let Some(builtin) = &draft.background.builtin {
        background.insert("builtin".to_string(), json!(builtin));
    }
    json!({
        "colors": colors,
        "font_family": draft.font_family,
        "background": background,
    })
}

/// Why a theme cannot be written: the one thing the server's `422` does not say.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Problem {
    /// The changeset requires a name, and does not trim one into existence.
    NameMissing,
    /// One colour the server would refuse — absent, or not a hex it takes. The
    /// first, in the server's own order.
    Color(&'static str),
    /// A family outside the eight-family allowlist.
    FontFamily,
}

impl Problem {
    /// The code a transport hands back instead of a sentence: the reason is this
    /// module's, the words are the catalogue's (`shell.theme.editor.*`).
    pub fn code(&self) -> String {
        match self {
            Problem::NameMissing => "name_missing".to_string(),
            Problem::Color(key) => format!("invalid_color:{key}"),
            Problem::FontFamily => "invalid_font_family".to_string(),
        }
    }
}

/// `sanitize/1`, this client's half: the whole model, or the field to blame.
///
/// A door calls this before the request. What it answers is the payload the server
/// will accept; what it refuses is a code, because the server's own refusal is a
/// `422 validation_failed` with no field in it.
///
/// It **refuses** rather than completes: a key missing from the form's payload is a
/// client bug, and filling it from the default palette would write a theme the
/// reader never chose. The three checks run in the order the server would take them
/// — the changeset's name, then the colours in their own order, then the family.
pub fn sanitize(name: &str, payload: &Value) -> Result<Value, Problem> {
    let draft = Draft::strict(name, payload);
    if name_problem(&draft) {
        return Err(Problem::NameMissing);
    }
    if let Some(key) = invalid_colors(&draft).first() {
        return Err(Problem::Color(key));
    }
    if let Some(family) = payload.get("font_family").and_then(Value::as_str) {
        if !FONT_FAMILIES.contains(&family) {
            return Err(Problem::FontFamily);
        }
    }
    Ok(payload_of(&draft))
}

/// What `GET /themes/backgrounds` answers, read for its keys.
///
/// The images themselves live behind whatever fronts grappa and this client does
/// not resolve them; the key is what `background.builtin` stores, so the picker can
/// offer the catalogue without pretending to draw it.
pub fn builtin_keys_of(answer: &Value) -> Vec<String> {
    keys_of(answer.get("backgrounds").unwrap_or(&Value::Null))
}

fn keys_of(list: &Value) -> Vec<String> {
    let Some(entries) = list.as_array() else {
        return Vec::new();
    };
    entries
        .iter()
        .filter_map(|entry| {
            entry
                .get("key")
                .and_then(Value::as_str)
                .or_else(|| entry.get("id").and_then(Value::as_str))
                .map(str::to_string)
        })
        .collect()
}

/// The CSS custom properties one theme turns into.
///
/// Every role that has a home here maps to one or two of this shell's tokens; a
/// value that is not a bare hex is dropped rather than written, because the
/// sanitizer is the server's job and a client that trusted a `url(…)` in a colour
/// slot would be the hole.
///
/// It is a **projection**, not a translation: `mode_op`/`mode_halfop`/`mode_voiced`/
/// `mode_plain` are the sigil inks of a member list this shell draws with
/// `--text-*`, and `mention` is a `color-mix` over the accent here — carried, not
/// invented.
pub fn theme_variables(colors: &Value) -> BTreeMap<String, String> {
    let mut vars = BTreeMap::new();
    {
        let mut put = |name: &str, role: &str| {
            if let Some(value) = colors.get(role).and_then(Value::as_str) {
                if is_hex(value) {
                    vars.insert(name.to_string(), value.to_string());
                }
            }
        };
        // The canvas and the two surfaces it holds: grappa's `bg` is the page, its
        // `bg_alt` the raised one, and our sunken canvas is the page again.
        put("--surface", "bg");
        put("--canvas", "bg");
        put("--surface-raised", "bg_alt");
        put("--bubble-in", "bg_alt");
        put("--popover", "bg_alt");

        put("--text-primary", "fg");
        put("--text-secondary", "muted");
        put("--text-tertiary", "muted");

        put("--accent", "accent");
        put("--accent-ink", "accent");
        put("--accent-fill", "accent");

        put("--divider", "border");

        for (slot, role) in NICK_ROLES.iter().enumerate() {
            put(&format!("--nick-{slot}"), role);
        }
    }
    vars
}

/// The nick ink the theme carries for a slot, if it carries one.
pub fn nick_color(slot: usize, colors: &Value) -> Option<String> {
    let role = NICK_ROLES.get(slot)?;
    colors
        .get(*role)
        .and_then(Value::as_str)
        .filter(|value| is_hex(value))
        .map(str::to_string)
}

/// Which of the sixteen slots a nick lands in.
///
/// The hash is the one `ui/src/components/Avatar.tsx` uses for its own pairs (a
/// 33-multiplier over the characters), narrowed to the vocabulary's sixteen. Two
/// renderers must agree on where a name lands, or the same person is two colours
/// on one screen — the webview keeps the same function for render time, and the
/// cases below pin the slots so a drift cannot pass unnoticed.
pub fn nick_slot(nick: &str) -> usize {
    let mut hash: u32 = 0;
    for byte in nick.chars() {
        hash = hash.wrapping_mul(33).wrapping_add(byte as u32);
    }
    (hash % NICK_ROLES.len() as u32) as usize
}

/// The nick ink a theme picks for a name, or `None` when the theme has no such
/// slot (the local pairs then draw the name).
pub fn theme_nick(nick: &str, colors: &Value) -> Option<String> {
    nick_color(nick_slot(nick), colors)
}

/// The closed vocabulary, as a screen reads it: the keys in the server's order
/// with the default under each, the eight families, the two sizes, and the draft a
/// new theme opens on.
pub fn model() -> Value {
    let colors: Vec<Value> = COLOR_KEYS
        .iter()
        .map(|key| json!({"key": key, "default": default_color(key)}))
        .collect();
    json!({
        "colors": colors,
        "families": FONT_FAMILIES,
        "sizes": SIZE_MODES,
        "emptyDraft": Draft::empty().to_json(),
    })
}

/// The seam, in the shape [`crate::with_mirc`] established: decorate an answer the
/// webview already asks for, instead of letting a screen derive what the model
/// knows.
///
/// - the answer as a whole gains `model` — the closed vocabulary — and, when it
///   carries the background catalogue, `builtinKeys` beside it;
/// - every theme row gains `draft` (the form's starting state, so opening a theme
///   is a read and not a parsing job) and `variables` (the projection onto this
///   shell's tokens, so applying one is a write and not a translation).
///
/// A theme row is the triple `{id, name, payload}`: nothing else on the wire has
/// it, and a field this walker does not recognise is passed through untouched.
pub fn with_theme_model(value: Value) -> Value {
    let mut value = walk(value);
    if let Value::Object(map) = &mut value {
        let builtin = map.get("backgrounds").map(keys_of);
        map.insert("model".to_string(), model());
        if let Some(keys) = builtin {
            map.insert("builtinKeys".to_string(), json!(keys));
        }
    }
    value
}

fn walk(value: Value) -> Value {
    match value {
        Value::Object(mut map) => {
            let is_row = map.get("id").is_some_and(Value::is_i64)
                && map.get("name").is_some_and(Value::is_string)
                && map.get("payload").is_some_and(Value::is_object);
            if is_row {
                let draft = Draft::from_row(
                    map.get("id").and_then(Value::as_i64),
                    map.get("name").and_then(Value::as_str).unwrap_or_default(),
                    map.get("payload").unwrap_or(&Value::Null),
                );
                let variables = theme_variables(
                    map.get("payload")
                        .and_then(|payload| payload.get("colors"))
                        .unwrap_or(&Value::Null),
                );
                map.insert("draft".to_string(), draft.to_json());
                map.insert("variables".to_string(), json!(variables));
            }
            let walked: Map<String, Value> = map
                .into_iter()
                .map(|(key, value)| (key, walk(value)))
                .collect();
            Value::Object(walked)
        }
        Value::Array(items) => Value::Array(items.into_iter().map(walk).collect()),
        other => other,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The vocabulary as the server lists it: 27 keys, eleven roles then sixteen
    /// nick slots, in that order and with nothing else.
    #[test]
    fn the_vocabulary_is_the_servers_twenty_seven_keys() {
        assert_eq!(COLOR_KEYS.len(), 27);
        assert_eq!(COLOR_KEYS[0], "bg");
        assert_eq!(COLOR_KEYS[10], "mode_plain");
        assert_eq!(COLOR_KEYS[11], "nick_0");
        assert_eq!(COLOR_KEYS[26], "nick_15");
        assert_eq!(&COLOR_KEYS[..11], &BASE_ROLES[..]);
        assert_eq!(&COLOR_KEYS[11..], &NICK_ROLES[..]);

        // Every key has a default, and every default is a hex the server takes: a
        // new draft can be saved without touching a single field.
        for key in COLOR_KEYS {
            let hex = default_color(key).expect(key);
            assert_eq!(expand_hex(hex).as_deref(), Some(hex), "{key}");
        }
        assert_eq!(default_color("no_such_role"), None);

        // The two closed lists beside it.
        assert_eq!(FONT_FAMILIES.len(), 8);
        assert!(FONT_FAMILIES.contains(&"jetbrains-mono"));
        assert!(!FONT_FAMILIES.contains(&"comic-sans"));
        assert_eq!(SIZE_MODES, ["cover", "repeat"]);
    }

    /// `#abc` is what a reader types; `#aabbcc` is what the server stores. Anything
    /// that is not one of the two bare forms is refused here rather than by a `422`
    /// that names nothing.
    #[test]
    fn a_hex_is_expanded_or_refused() {
        assert_eq!(expand_hex("#ABC").as_deref(), Some("#aabbcc"));
        assert_eq!(expand_hex("#AaBbCc").as_deref(), Some("#aabbcc"));
        assert_eq!(expand_hex("  #0a0a0a ").as_deref(), Some("#0a0a0a"));

        assert_eq!(expand_hex("abc"), None);
        assert_eq!(expand_hex("#abcd"), None);
        assert_eq!(expand_hex("rebeccapurple"), None);
        assert_eq!(expand_hex("#gggggg"), None);
        assert_eq!(expand_hex(""), None);
    }

    /// The projection's check, which is a different question from the form's: it is
    /// asked just before a custom property is written, so it trims nothing and
    /// forgives nothing.
    #[test]
    fn only_a_bare_hex_reaches_a_custom_property() {
        assert!(is_hex("#abc"));
        assert!(is_hex("#AABBCC"));
        assert!(is_hex("#0a0a0a"));

        assert!(!is_hex("red; }body{"));
        assert!(!is_hex("url(https://evil.example/x.png)"));
        assert!(!is_hex("#abcd"));
        assert!(!is_hex("# aabbcc"));
        assert!(!is_hex(""));
    }

    /// A new theme opens on the server's own palette, which is what makes the first
    /// save a save rather than a validation lesson.
    #[test]
    fn a_new_draft_starts_valid() {
        let draft = Draft::empty();
        assert_eq!(draft.id, None);
        assert!(name_problem(&draft));
        assert_eq!(invalid_colors(&draft), Vec::<&str>::new());
        assert_eq!(draft.font_family, "mono-default");
        assert_eq!(
            payload_of(&draft)["colors"],
            json!(DEFAULT_COLORS
                .iter()
                .map(|(key, hex)| (key.to_string(), hex.to_string()))
                .collect::<BTreeMap<_, _>>())
        );
    }

    /// The keys, not «invalid»: the form marks the fields and names the first one,
    /// in the server's order, because that is the order it would refuse them in.
    #[test]
    fn a_bad_colour_is_named_in_the_servers_order() {
        let mut draft = Draft::empty();
        draft.colors.insert("nick_7".to_string(), "nope".to_string());
        draft.colors.insert("accent".to_string(), "#12345".to_string());
        assert_eq!(invalid_colors(&draft), vec!["accent", "nick_7"]);

        // A key the draft does not carry at all is not a colour either.
        draft.colors.insert("accent".to_string(), "#5fafd7".to_string());
        draft.colors.remove("fg");
        assert_eq!(invalid_colors(&draft), vec!["fg", "nick_7"]);
    }

    /// The name is required and is not trimmed into existence by the server.
    #[test]
    fn a_blank_name_is_the_forms_first_refusal() {
        let mut draft = Draft::empty();
        assert!(name_problem(&draft));
        draft.name = "   ".to_string();
        assert!(name_problem(&draft));
        draft.name = "notte".to_string();
        assert!(!name_problem(&draft));
    }

    /// The payload is the three keys `sanitize/1` reads and nothing else: an extra
    /// key would be dropped there anyway, and sending it would suggest it travelled.
    #[test]
    fn the_payload_is_exactly_what_the_sanitizer_reads() {
        let mut draft = Draft::empty();
        draft.name = "notte".to_string();
        draft.font_family = "iosevka".to_string();
        let payload = payload_of(&draft);
        let mut keys: Vec<&str> = payload
            .as_object()
            .unwrap()
            .keys()
            .map(String::as_str)
            .collect();
        keys.sort_unstable();
        assert_eq!(keys, ["background", "colors", "font_family"]);
        assert_eq!(payload["font_family"], json!("iosevka"));
        assert_eq!(payload["colors"].as_object().unwrap().len(), 27);
    }

    /// What comes back is what was meant: the hexes travel in the server's own
    /// spelling, so the row it answers reopens on the same colours.
    #[test]
    fn the_hexes_are_normalised_on_the_way_out() {
        let mut draft = Draft::empty();
        draft.colors.insert("bg".to_string(), "#ABC".to_string());
        assert_eq!(payload_of(&draft)["colors"]["bg"], json!("#aabbcc"));
    }

    /// One source at most: a background is either an upload or a catalogue entry,
    /// and sending both is `invalid_theme`.
    #[test]
    fn a_background_carries_one_source_and_never_both() {
        let mut both = Draft::empty();
        both.background.image_id = Some("abcdefghijklmnopqrstuvwxyz".to_string());
        both.background.builtin = Some("aurora".to_string());
        let background = &payload_of(&both)["background"];
        assert_eq!(background["image_id"], json!("abcdefghijklmnopqrstuvwxyz"));
        assert!(background.get("builtin").is_none());

        let mut builtin = Draft::empty();
        builtin.background.builtin = Some("aurora".to_string());
        assert_eq!(
            payload_of(&builtin)["background"],
            json!({"opacity": 0.5, "size": "cover", "builtin": "aurora"})
        );

        // Neither is a background like any other: the canvas alone.
        assert_eq!(
            payload_of(&Draft::empty())["background"],
            json!({"opacity": 0.5, "size": "cover"})
        );
    }

    /// The range the server accepts, whatever the slider managed to hold.
    #[test]
    fn the_opacity_is_clamped_on_the_way_out() {
        let mut draft = Draft::empty();
        draft.background.opacity = 4.0;
        assert_eq!(payload_of(&draft)["background"]["opacity"], json!(1.0));
        draft.background.opacity = -1.0;
        assert_eq!(payload_of(&draft)["background"]["opacity"], json!(0.0));
    }

    /// An owned row, read back: every field the server carries is carried here, and
    /// a field it grows later is not guessed at.
    #[test]
    fn a_saved_theme_reopens_on_what_it_carried() {
        let slot = json!({
            "id": 54,
            "name": "notte",
            "payload": {
                "colors": {"bg": "#123456", "nick_15": "#ABCDEF"},
                "font_family": "hack",
                "background": {
                    "opacity": 0.8, "size": "repeat", "builtin": "aurora", "image_id": null
                },
                "something_new": true
            }
        });
        let draft = Draft::from_slot(&slot);
        assert_eq!(draft.id, Some(54));
        assert_eq!(draft.name, "notte");
        assert_eq!(draft.colors["bg"], "#123456");
        assert_eq!(draft.colors["nick_15"], "#abcdef");
        assert_eq!(draft.font_family, "hack");
        assert_eq!(
            draft.background,
            Background {
                opacity: 0.8,
                size: "repeat".to_string(),
                image_id: None,
                builtin: Some("aurora".to_string()),
            }
        );
        assert!(draft.to_json().get("something_new").is_none());

        // And the other way: a draft built from a row makes the payload it came from.
        assert_eq!(
            payload_of(&draft)["background"],
            json!({"opacity": 0.8, "size": "repeat", "builtin": "aurora"})
        );
        assert_eq!(payload_of(&draft)["colors"]["bg"], json!("#123456"));
    }

    /// A payload that is not the model opens on a usable form instead of a blank
    /// one: default palette, default family, default background.
    #[test]
    fn a_payload_outside_the_model_falls_back_to_the_defaults() {
        let draft = Draft::from_slot(&json!({
            "id": 1,
            "name": "x",
            "payload": {"colors": {"bg": "chartreuse"}, "font_family": "comic-sans"}
        }));
        assert_eq!(draft.colors["bg"], "#0a0a0a");
        assert_eq!(draft.font_family, "mono-default");
        assert_eq!(draft.background.opacity, 0.5);
        assert_eq!(draft.background.size, "cover");
    }

    /// The catalogue's keys are what `background.builtin` stores; an entry without
    /// one is not a key, and a shape this client does not know answers nothing.
    #[test]
    fn the_catalogue_is_read_for_its_keys() {
        assert_eq!(
            builtin_keys_of(&json!({
                "backgrounds": [
                    {"key": "aurora", "name": "Aurora", "variant": "dark"},
                    {"key": "dune", "name": "Dune", "variant": "light"},
                    {"name": "no key"},
                    "nonsense"
                ]
            })),
            vec!["aurora".to_string(), "dune".to_string()]
        );

        assert_eq!(builtin_keys_of(&Value::Null), Vec::<String>::new());
        assert_eq!(builtin_keys_of(&json!({"backgrounds": "soon"})), Vec::<String>::new());
    }

    /// The projection: the roles this shell has get a token, the ones it does not
    /// have are carried and not invented, and one bad slot is not a bad theme.
    #[test]
    fn a_theme_becomes_the_tokens_this_shell_draws_with() {
        let colors = json!({
            "bg": "#0a0a0a",
            "bg_alt": "#111111",
            "fg": "#e0e0e0",
            "accent": "#5fafd7",
            "muted": "#707070",
            "border": "#1f1f1f",
            "mention": "#2a1f00",
            "mode_op": "#d77070",
            "mode_halfop": "#d7af5f",
            "mode_voiced": "#70d770",
            "mode_plain": "#e0e0e0",
            "nick_0": "#abcde0",
            "nick_15": "#abcde0"
        });
        let vars = theme_variables(&colors);
        assert_eq!(vars["--surface"], "#0a0a0a");
        assert_eq!(vars["--canvas"], "#0a0a0a");
        assert_eq!(vars["--surface-raised"], "#111111");
        assert_eq!(vars["--bubble-in"], "#111111");
        assert_eq!(vars["--popover"], "#111111");
        assert_eq!(vars["--text-primary"], "#e0e0e0");
        assert_eq!(vars["--text-secondary"], "#707070");
        assert_eq!(vars["--accent"], "#5fafd7");
        assert_eq!(vars["--divider"], "#1f1f1f");
        // Sixteen nick inks, one per slot, are variables here: `Avatar` reads them.
        assert_eq!(vars["--nick-0"], "#abcde0");
        assert_eq!(vars["--nick-15"], "#abcde0");
        // The sigil inks have no home in this shell, and are not invented into one.
        assert!(!vars.values().any(|value| value == "#d77070"));
        // `mention` is a mix over the accent here, never a colour of its own.
        assert!(!vars.values().any(|value| value == "#2a1f00"));
        // Slots the theme does not carry stay unwritten, so the local pairs draw.
        assert!(!vars.contains_key("--nick-7"));
    }

    /// A value that is not a bare hex is dropped instead of written: one bad slot is
    /// not a bad theme, and a colour slot carrying CSS syntax never reaches a
    /// stylesheet.
    #[test]
    fn a_colour_slot_carrying_css_is_dropped() {
        let vars = theme_variables(&json!({
            "bg": "#0a0a0a",
            "accent": "red; }body{}",
            "fg": "url(https://evil.example/x.png)"
        }));
        assert_eq!(vars.get("--accent"), None);
        assert_eq!(vars.get("--text-primary"), None);
        assert_eq!(vars["--surface"], "#0a0a0a");
    }

    /// The nick ink for a slot, from the theme when it has one.
    #[test]
    fn a_nick_slot_is_a_colour_or_nothing() {
        let colors = json!({"nick_3": "#abcde0", "nick_4": "not-a-colour"});
        assert_eq!(nick_color(3, &colors).as_deref(), Some("#abcde0"));
        assert_eq!(nick_color(4, &colors), None);
        assert_eq!(nick_color(9, &colors), None);
        // Beyond the vocabulary there is no slot to read.
        assert_eq!(nick_color(16, &colors), None);
        assert_eq!(nick_color(3, &Value::Null), None);
    }

    /// Two renderers pick the same slot for the same name, or the same person is two
    /// colours on one screen. The numbers are the contract `Avatar.tsx` keeps in the
    /// webview, pinned here so a drift on either side breaks a test.
    #[test]
    fn a_name_lands_in_one_of_sixteen_slots() {
        assert_eq!(nick_slot(""), 0);
        assert_eq!(nick_slot("vjt"), 4);
        assert_eq!(nick_slot("anna"), 14);
        for nick in ["vjt", "anna", "x", "#tazzina", "mario_rossi"] {
            assert!(nick_slot(nick) < 16, "{nick}");
        }
        // The slot the hash picks is the slot the palette is read at: one answer, not
        // two. Pinning the slot against itself — what this test used to assert — could
        // not see a drift on either side of the pair.
        for nick in ["vjt", "anna", "x", "#tazzina", "mario_rossi"] {
            let role = NICK_ROLES[nick_slot(nick)];
            // …and the vocabulary is indexed the way the hash assumes it is.
            assert_eq!(role, format!("nick_{}", nick_slot(nick)), "{nick}");
            let mut colours = Map::new();
            colours.insert(role.to_string(), json!("#123456"));
            assert_eq!(
                theme_nick(nick, &Value::Object(colours)).as_deref(),
                Some("#123456"),
                "{nick} lands in {role} and is read out of another slot"
            );
        }

        let colors = json!({"nick_4": "#111111", "nick_14": "#222222"});
        assert_eq!(theme_nick("vjt", &colors).as_deref(), Some("#111111"));
        assert_eq!(theme_nick("anna", &colors).as_deref(), Some("#222222"));
        // A theme that does not carry the slot leaves the name to the local pairs.
        assert_eq!(theme_nick("x", &colors), None);
        assert_eq!(theme_nick("vjt", &Value::Null), None);
    }

    /// The refusal a door turns into a sentence: the reason travels as a code,
    /// because the server's own `422` names no field.
    #[test]
    fn a_refusal_names_the_field_and_nothing_else() {
        assert_eq!(Problem::NameMissing.code(), "name_missing");
        assert_eq!(Problem::Color("accent").code(), "invalid_color:accent");
        assert_eq!(Problem::FontFamily.code(), "invalid_font_family");

        // A whole palette, as the form holds it, then one field broken: what comes
        // back has to name that field and no other.
        let whole = payload_of(&Draft::empty());
        let mut dps = whole["colors"].as_object().unwrap().clone();
        dps.insert("accent".to_string(), json!("#12345"));
        let broken = json!({"colors": dps, "font_family": "mono-default"});
        assert_eq!(sanitize("  ", &broken), Err(Problem::NameMissing));
        // The name is what the changeset takes first, so it is what a reader hears
        // first when both are wrong.
        assert_eq!(sanitize("notte", &broken), Err(Problem::Color("accent")));

        // A key the payload does not carry at all is refused too, in the server's
        // order: completing it from the default palette would be a theme the reader
        // never chose.
        let mut short = whole["colors"].as_object().unwrap().clone();
        short.remove("nick_7");
        assert_eq!(sanitize("notte", &json!({"colors": short})), Err(Problem::Color("nick_7")));

        // And a family outside the eight the server curates.
        let mut family = whole.clone();
        family["font_family"] = json!("comic-sans");
        assert_eq!(sanitize("notte", &family), Err(Problem::FontFamily));

        // A payload that is the model comes back canonical: all 27 keys, the hex
        // expanded, the background clamped, and one source only.
        let mut complete = whole["colors"].as_object().unwrap().clone();
        complete.insert("bg".to_string(), json!("#ABC"));
        let canon = sanitize(
            "notte",
            &json!({
                "colors": complete,
                "font_family": "hack",
                "background": {
                    "opacity": 9, "size": "repeat", "image_id": "abc", "builtin": "aurora"
                }
            }),
        )
        .expect("a complete palette");
        assert_eq!(canon["colors"].as_object().unwrap().len(), 27);
        assert_eq!(canon["colors"]["bg"], json!("#aabbcc"));
        assert_eq!(canon["colors"]["nick_15"], json!("#f0d090"));
        assert_eq!(
            canon["background"],
            json!({"opacity": 1.0, "size": "repeat", "image_id": "abc"})
        );
        assert_eq!(canon["font_family"], json!("hack"));
    }

    /// The vocabulary a screen needs to draw the form, as data: the keys in the
    /// server's order with the default under each, the families, the sizes, and the
    /// draft a new theme opens on.
    #[test]
    fn the_model_hands_the_form_its_vocabulary() {
        let model = model();
        let colors = model["colors"].as_array().unwrap();
        assert_eq!(colors.len(), 27);
        assert_eq!(colors[0], json!({"key": "bg", "default": "#0a0a0a"}));
        assert_eq!(colors[11], json!({"key": "nick_0", "default": "#ff8c8c"}));
        assert_eq!(colors[26], json!({"key": "nick_15", "default": "#f0d090"}));
        assert_eq!(model["families"], json!(FONT_FAMILIES));
        assert_eq!(model["sizes"], json!(["cover", "repeat"]));
        assert_eq!(model["emptyDraft"]["fontFamily"], json!("mono-default"));
        assert_eq!(model["emptyDraft"]["id"], Value::Null);
        assert_eq!(model["emptyDraft"]["background"]["opacity"], json!(0.5));
        assert_eq!(
            model["emptyDraft"]["colors"].as_object().unwrap().len(),
            27
        );
    }

    /// The seam: a row arrives as the form's starting state plus the tokens it
    /// writes, and the answer arrives with the vocabulary. If this stops decorating,
    /// the editor goes back to parsing a payload it was handed — silently, because a
    /// raw payload still reads.
    #[test]
    fn a_theme_answer_arrives_with_its_model_and_its_drafts() {
        let answer = json!({
            "themes": [{
                "id": 54,
                "name": "notte",
                "payload": {
                    "colors": {"bg": "#123456", "nick_3": "#abcde0"},
                    "font_family": "hack",
                    "background": {"opacity": 0.8, "size": "repeat", "builtin": "aurora"}
                }
            }],
            "backgrounds": [{"key": "aurora", "name": "Aurora"}]
        });
        let decorated = with_theme_model(answer);
        let row = &decorated["themes"][0];

        assert_eq!(row["draft"]["id"], json!(54));
        assert_eq!(row["draft"]["name"], json!("notte"));
        assert_eq!(row["draft"]["colors"]["bg"], json!("#123456"));
        assert_eq!(row["draft"]["fontFamily"], json!("hack"));
        assert_eq!(row["draft"]["background"]["builtin"], json!("aurora"));
        assert_eq!(row["variables"]["--surface"], json!("#123456"));
        assert_eq!(row["variables"]["--nick-3"], json!("#abcde0"));

        assert_eq!(decorated["model"]["colors"].as_array().unwrap().len(), 27);
        assert_eq!(decorated["builtinKeys"], json!(["aurora"]));
        // Nothing the model does not claim is touched.
        assert_eq!(decorated["backgrounds"][0]["name"], json!("Aurora"));
    }

    /// A theme row is the `{id, name, payload}` triple; anything else is passed
    /// through as it arrived, so decorating a boot payload cannot rewrite a window.
    #[test]
    fn a_shape_that_is_not_a_theme_row_is_left_alone() {
        let answer =
            json!({"windows": [{"id": "azzurra/#tazzina", "name": "#tazzina", "rows": []}]});
        let decorated = with_theme_model(answer);
        assert_eq!(decorated["windows"][0].get("draft"), None);
        assert_eq!(decorated["windows"][0].get("variables"), None);
        // A string id is not a theme's: nothing on the wire spells a theme's id that way.
        assert_eq!(decorated["windows"][0]["name"], json!("#tazzina"));

        // And an answer that is not an object gains nothing at all.
        assert_eq!(with_theme_model(json!(["x"])), json!(["x"]));
        assert_eq!(with_theme_model(Value::Null), Value::Null);
    }
}
