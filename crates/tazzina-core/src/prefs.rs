//! The installation's preferences, as one JSON document on the disk.
//!
//! They used to live in the webview's `localStorage`, which is a store with three
//! problems this client kept tripping over: it is per-webview (the desktop and the
//! browser build had two sets), it is synchronous and unbounded, and it is *absent*
//! under a `file://` origin on some engines — which is why every call site had to wrap
//! its reads in a `try`.
//!
//! So the document lives next to the token, in `\u{1f}~/.config/tazzina/prefs.json`, and the
//! webview keeps only a cache of it: the shape below is `{v, entries}` where `entries` is
//! a map of **string to string**, exactly what a `Storage` returns. Keeping the values as
//! text is deliberate — a preference that was written as a string must read back as the
//! same string, and a JSON round-trip through `number` would turn `"04"` into `4`.
//!
//! Writes are a **merge**, not a replacement: two windows of one account are two writers,
//! and a document that the last one to flush wins would drop the other's switch.

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

use serde_json::{json, Value};

/// The version of the file. A file from a later build is refused rather than half-read:
/// these are the reader's own settings, and a guess is somebody's layout lost.
const FORMAT: u64 = 1;

#[derive(Debug, thiserror::Error)]
pub enum PrefsError {
    #[error("the preferences could not be read or written: {0}")]
    Io(#[from] std::io::Error),
    #[error("not a preferences file this build wrote: {0}")]
    Format(String),
}

/// The document, under a root the shell chooses.
pub struct Prefs {
    path: PathBuf,
}

impl Prefs {
    pub fn new(root: impl Into<PathBuf>) -> Prefs {
        Prefs {
            path: root.into().join("prefs.json"),
        }
    }

    /// `$XDG_CONFIG_HOME/tazzina`, or `~/.config/tazzina` — next to the token and the E2E
    /// store, for the same reason: one place to find (or back up) everything this
    /// installation remembers.
    pub fn config() -> Option<Prefs> {
        let base = std::env::var_os("XDG_CONFIG_HOME")
            .map(PathBuf::from)
            .or_else(|| std::env::var_os("HOME").map(|home| PathBuf::from(home).join(".config")))?;
        Some(Prefs::new(base.join("tazzina")))
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    /// Every entry, as `Storage` would hand them back. A missing file is an empty map:
    /// a fresh installation has no preferences yet, and that is not an error.
    pub fn read(&self) -> Result<BTreeMap<String, String>, PrefsError> {
        let Ok(text) = fs::read_to_string(&self.path) else {
            return Ok(BTreeMap::new());
        };
        let value: Value = serde_json::from_str(&text)
            .map_err(|error| PrefsError::Format(format!("prefs.json: {error}")))?;
        match value.get("v").and_then(Value::as_u64) {
            Some(FORMAT) => {}
            Some(other) => return Err(PrefsError::Format(format!("prefs.json: version {other}"))),
            None => return Err(PrefsError::Format("prefs.json: no version".into())),
        }
        let mut entries = BTreeMap::new();
        for (key, value) in value
            .get("entries")
            .and_then(Value::as_object)
            .ok_or_else(|| PrefsError::Format("prefs.json: no entries".into()))?
        {
            // A value that is not text is not a preference this build wrote; it is
            // dropped rather than coerced, so a hand-edited file cannot turn a width into
            // a string that `Number()` then reads as `NaN`.
            if let Some(text) = value.as_str() {
                entries.insert(key.clone(), text.to_string());
            }
        }
        Ok(entries)
    }

    /// Apply a patch: a string sets a key, `null` removes it, and a key nobody mentions is
    /// left alone. Returns the document **after** the patch.
    pub fn merge(&self, patch: &BTreeMap<String, Option<String>>) -> Result<BTreeMap<String, String>, PrefsError> {
        let mut entries = self.read()?;
        for (key, value) in patch {
            match value {
                Some(text) => {
                    entries.insert(key.clone(), text.clone());
                }
                None => {
                    entries.remove(key);
                }
            }
        }
        self.write(&entries)?;
        Ok(entries)
    }

    /// Replace the whole document. Only the migration path uses this: everything else is
    /// a merge, because two windows can be writing at once.
    pub fn replace(&self, entries: &BTreeMap<String, String>) -> Result<(), PrefsError> {
        self.write(entries)
    }

    fn write(&self, entries: &BTreeMap<String, String>) -> Result<(), PrefsError> {
        if let Some(dir) = self.path.parent() {
            fs::create_dir_all(dir)?;
        }
        // Through a temporary file in the same directory: a crash mid-write leaves the
        // previous document, never half of one. A preferences file that is half there is
        // a window layout that comes back wrong.
        let temp = self.path.with_extension("json.tmp");
        let document = json!({ "v": FORMAT, "entries": entries });
        fs::write(&temp, document.to_string())?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&temp, fs::Permissions::from_mode(0o600))?;
        }
        fs::rename(&temp, &self.path)?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("tazzina-prefs-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).expect("a scratch directory");
        dir
    }

    fn patch(pairs: &[(&str, Option<&str>)]) -> BTreeMap<String, Option<String>> {
        pairs
            .iter()
            .map(|(key, value)| (key.to_string(), value.map(str::to_string)))
            .collect()
    }

    #[test]
    fn a_fresh_installation_has_no_preferences_and_that_is_not_an_error() {
        let prefs = Prefs::new(scratch());
        assert!(prefs.read().expect("empty").is_empty());
    }

    #[test]
    fn what_was_written_comes_back_as_the_same_text() {
        let prefs = Prefs::new(scratch());
        // `"04"` is not `4`: a preference is text, and a round-trip through a number would
        // change what the reader chose.
        prefs
            .merge(&patch(&[
                ("tazzina.theme", Some("chiaro")),
                ("tazzina.width", Some("04")),
            ]))
            .expect("written");
        let entries = prefs.read().expect("read");
        assert_eq!(entries.get("tazzina.width").map(String::as_str), Some("04"));
        assert_eq!(
            entries.get("tazzina.theme").map(String::as_str),
            Some("chiaro")
        );
    }

    #[test]
    fn a_patch_leaves_every_key_it_does_not_name_alone() {
        let prefs = Prefs::new(scratch());
        prefs
            .merge(&patch(&[
                ("tazzina.theme", Some("scuro")),
                ("tazzina.rail", Some("220")),
            ]))
            .expect("written");
        // The second window writes its own switch and must not clobber the first's.
        let after = prefs
            .merge(&patch(&[("tazzina.locale", Some("en"))]))
            .expect("merged");
        assert_eq!(after.get("tazzina.theme").map(String::as_str), Some("scuro"));
        assert_eq!(after.get("tazzina.rail").map(String::as_str), Some("220"));
        assert_eq!(after.get("tazzina.locale").map(String::as_str), Some("en"));
    }

    #[test]
    fn a_null_removes_the_key_rather_than_storing_the_word_null() {
        let prefs = Prefs::new(scratch());
        prefs
            .merge(&patch(&[("tazzina.draft", Some("ciao"))]))
            .expect("written");
        let after = prefs.merge(&patch(&[("tazzina.draft", None)])).expect("removed");
        assert!(!after.contains_key("tazzina.draft"));
        assert!(prefs.read().expect("read").is_empty());
    }

    #[test]
    fn a_file_from_a_later_build_is_refused_and_a_truncated_one_too() {
        let dir = scratch();
        let prefs = Prefs::new(&dir);
        let path = prefs.path().to_path_buf();
        fs::write(&path, "{\"v\": 9, \"entries\": {}}").expect("written");
        assert!(matches!(prefs.read(), Err(PrefsError::Format(_))));
        fs::write(&path, "").expect("written");
        assert!(prefs.read().is_err());
        // And a hand-edited entry that is not text is dropped, not coerced.
        fs::write(&path, "{\"v\": 1, \"entries\": {\"ok\": \"1\", \"bad\": 2}}").expect("written");
        let entries = prefs.read().expect("read");
        assert_eq!(entries.len(), 1);
        assert_eq!(entries.get("ok").map(String::as_str), Some("1"));
    }

    #[test]
    fn the_file_is_private_and_the_temporary_never_survives() {
        let dir = scratch();
        let prefs = Prefs::new(&dir);
        prefs
            .merge(&patch(&[("tazzina.theme", Some("scuro"))]))
            .expect("written");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(prefs.path())
                .expect("metadata")
                .permissions()
                .mode();
            assert_eq!(mode & 0o777, 0o600, "the document is for its owner only");
        }
        assert!(!prefs.path().with_extension("json.tmp").exists());
    }
}
