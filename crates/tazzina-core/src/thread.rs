//! The room's rows, as the session counts them.
//!
//! A scrollback is a **cache** of what the reader may scroll back to, not the
//! archive: the server holds the archive, and «carica i precedenti» asks it for the
//! page before the oldest row still held. Without a ceiling a session left open for
//! days pays for every page it ever loaded — the measured bill was a web process that
//! grew by roughly 100 MB over a login with a handful of windows.
//!
//! This is that ceiling, and it is here rather than in the webview for one reason: it
//! is a decision about ids, and the ids are the server's. The shell can forget a row
//! only if it is told which one, and telling it needs a count that includes the rows
//! `/boot` brought — which is why [`Thread::seed`] takes them.
//!
//! What is **not** here: the words. A row's body is a sentence in the reader's
//! language and its clock is their locale (`phrased.rs` in the webview), so this keeps
//! ids and nothing else.

use std::collections::BTreeMap;

/// How many rows a window keeps in memory.
///
/// The same number the webview used to hold (`thread.ts::THREAD_LIMIT`): a channel
/// that has been quiet for a week still shows what was said in it, and a channel that
/// never stops pays 400 rows and no more.
pub const LIMIT: usize = 400;

/// One window's rows, oldest first, by id.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct Thread {
    /// `(windowId, rowId)` in the order the reader sees them: the room interleaves
    /// windows, so the cap is counted per window and the order is the room's.
    rows: Vec<(String, String)>,
    /// How many rows each window holds, so a cap is a lookup and not a walk.
    counts: BTreeMap<String, usize>,
}

impl Thread {
    pub fn new() -> Thread {
        Thread::default()
    }

    /// The rows a `/boot` brought, so the cap counts the thread the reader has.
    ///
    /// Seeded in the order the payload keeps them, per window: the room is
    /// interleaved, and a hard ceiling computed on a thread missing its first page
    /// would forget a row the shell still draws.
    pub fn seed(&mut self, rows: impl IntoIterator<Item = (String, String)>) {
        for (window, id) in rows {
            self.push(window, id);
        }
    }

    fn push(&mut self, window: String, id: String) {
        // A page asked twice (a reconnect, a double click) is one row: the same rule
        // the shell applies to its own array.
        if self
            .rows
            .iter()
            .any(|(held, row)| held == &window && row == &id)
        {
            return;
        }
        *self.counts.entry(window.clone()).or_default() += 1;
        self.rows.push((window, id));
    }

    /// One row landed. Ids already held change nothing, which is what keeps a
    /// reconnect from counting the same line twice.
    pub fn append(&mut self, window: &str, id: &str) {
        self.push(window.to_string(), id.to_string());
    }

    /// How many rows a window holds right now.
    pub fn len_of(&self, window: &str) -> usize {
        self.counts.get(window).copied().unwrap_or(0)
    }

    /// Drop what is past the ceiling, oldest first per window, and name what went.
    ///
    /// The ids are the answer because the shell draws from its own array: it can only
    /// forget a row this session tells it to forget. An empty answer means the cap was
    /// not crossed, so a caller may run this on every commit.
    pub fn trim(&mut self) -> Vec<String> {
        let mut left: BTreeMap<String, usize> = self
            .counts
            .iter()
            .filter(|(_, count)| **count > LIMIT)
            .map(|(window, count)| (window.clone(), count - LIMIT))
            .collect();
        if left.is_empty() {
            return Vec::new();
        }
        let mut kept = Vec::with_capacity(self.rows.len());
        let mut forgotten = Vec::new();
        for (window, id) in std::mem::take(&mut self.rows) {
            match left.get_mut(&window) {
                Some(count) if *count > 0 => {
                    *count -= 1;
                    *self.counts.get_mut(&window).expect("a counted window") -= 1;
                    forgotten.push(id);
                }
                _ => kept.push((window, id)),
            }
        }
        self.rows = kept;
        forgotten
    }

    /// Every id held, for a test and for a caller that has to re-read the room.
    pub fn ids(&self) -> Vec<(String, String)> {
        self.rows.clone()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn seed(count: usize) -> Thread {
        let mut thread = Thread::new();
        for id in 0..count {
            thread.append("azzurra/#a", &id.to_string());
        }
        thread
    }

    #[test]
    fn a_row_already_held_is_not_counted_twice() {
        let mut thread = Thread::new();
        thread.append("net/#a", "7");
        thread.append("net/#a", "7");
        assert_eq!(thread.len_of("net/#a"), 1);
        // And the same id in another window is another row: a window is part of the key.
        thread.append("net/#b", "7");
        assert_eq!(thread.len_of("net/#b"), 1);
    }

    #[test]
    fn nothing_goes_below_the_ceiling_and_the_answer_says_so() {
        let mut thread = seed(3);
        assert!(thread.trim().is_empty());
        assert_eq!(thread.ids().len(), 3);
    }

    #[test]
    fn the_ceiling_forgets_the_oldest_of_each_window_and_names_them() {
        let mut thread = Thread::new();
        for id in 0..LIMIT + 2 {
            thread.append("net/#a", &id.to_string());
        }
        thread.append("net/#b", "keep");
        let forgotten = thread.trim();
        // Two rows over, and the oldest two are the ones that go.
        assert_eq!(forgotten, vec!["0".to_string(), "1".to_string()]);
        assert_eq!(thread.len_of("net/#a"), LIMIT);
        // A window under the ceiling is untouched, and the order of what stays holds.
        assert_eq!(thread.len_of("net/#b"), 1);
        assert_eq!(thread.ids().first().map(|(_, id)| id.as_str()), Some("2"));
    }

    #[test]
    fn seeding_counts_what_boot_brought() {
        let mut thread = Thread::new();
        thread.seed(vec![
            ("net/#a".to_string(), "1".to_string()),
            ("net/#a".to_string(), "2".to_string()),
            ("net/$server".to_string(), "3".to_string()),
        ]);
        assert_eq!(thread.len_of("net/#a"), 2);
        assert_eq!(thread.len_of("net/$server"), 1);
    }
}
