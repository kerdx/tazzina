//! The room's rows, as the session holds them.
//!
//! A scrollback is a **cache** of what the reader may scroll back to, not the
//! archive: the server holds the archive, and «carica i precedenti» asks it for the
//! page before the oldest row still held. Without a ceiling a session left open for
//! days pays for every page it ever loaded — the measured bill was a web process that
//! grew by roughly 100 MB over a login with a handful of windows.
//!
//! This is that ceiling, and it is here rather than in the webview for one reason: it
//! is a decision about rows, and the rows are the server's. The shell can forget a row
//! only if it is told which one, and telling it needs a count that includes the rows
//! `/boot` brought — which is why [`Thread::seed`] takes them.
//!
//! The rows are held with their `event` and an **empty body**: a row's sentence is a
//! catalogue key and its clock is the reader's locale, so the words are written where
//! the reader is (`phrased.rs`, in the webview) on the render that shows them. What is
//! here is what the session owns — which rows exist, in which order, and which the
//! ceiling let go.

use std::collections::BTreeMap;

use crate::window::Message;

/// How many rows a window keeps in memory.
///
/// The same number the webview used to hold (`thread.ts::THREAD_LIMIT`): a channel
/// that has been quiet for a week still shows what was said in it, and a channel that
/// never stops pays 400 rows and no more.
pub const LIMIT: usize = 400;

/// Every window's rows, in the order the reader sees them, capped per window.
#[derive(Debug, Default, Clone, PartialEq)]
pub struct Thread {
    /// Interleaved: the room reads across windows, so the order is the room's and the
    /// cap is counted per window.
    rows: Vec<Message>,
    /// How many rows each window holds, so a cap is a lookup and not a walk.
    counts: BTreeMap<String, usize>,
}

impl Thread {
    pub fn new() -> Thread {
        Thread::default()
    }

    /// The rows a `/boot` brought, so the cap counts the thread the reader has.
    ///
    /// Seeded in the order the payload keeps them: a hard ceiling computed on a thread
    /// missing its first page would forget a row the shell still draws.
    pub fn seed(&mut self, rows: impl IntoIterator<Item = Message>) {
        for row in rows {
            self.push(row);
        }
    }

    /// One row in, unless its id is already held. `true` when it was new.
    ///
    /// A page asked twice (a reconnect, a double click) is one row — the same rule the
    /// shell had to apply to its own array, now applied once, here.
    pub fn push(&mut self, row: Message) -> bool {
        if self.holds(&row.window_id, &row.id) {
            return false;
        }
        *self.counts.entry(row.window_id.clone()).or_default() += 1;
        self.rows.push(row);
        true
    }

    /// One row landed.
    pub fn append(&mut self, row: Message) -> bool {
        self.push(row)
    }

    /// A page asked for from the server: older rows go in front.
    ///
    /// The room reads oldest first, so a page belongs before what it precedes, and a row
    /// the thread already holds stays where it is.
    pub fn prepend(&mut self, rows: impl IntoIterator<Item = Message>) {
        let mut fresh: Vec<Message> = Vec::new();
        for row in rows {
            if self.holds(&row.window_id, &row.id)
                || fresh
                    .iter()
                    .any(|held| held.window_id == row.window_id && held.id == row.id)
            {
                continue;
            }
            *self.counts.entry(row.window_id.clone()).or_default() += 1;
            fresh.push(row);
        }
        fresh.extend(std::mem::take(&mut self.rows));
        self.rows = fresh;
    }

    fn holds(&self, window: &str, id: &str) -> bool {
        self.rows
            .iter()
            .any(|held| held.window_id == window && held.id == id)
    }

    /// How many rows a window holds right now.
    pub fn len_of(&self, window: &str) -> usize {
        self.counts.get(window).copied().unwrap_or(0)
    }

    /// One window's rows, oldest first, as the screen draws them.
    pub fn rows_of(&self, window: &str) -> Vec<Message> {
        self.rows
            .iter()
            .filter(|row| row.window_id == window)
            .cloned()
            .collect()
    }

    /// A page of one window: the `limit` rows before `before`, or the newest ones.
    ///
    /// The anchor is a row id the shell already draws, which is `?before=` on the wire:
    /// an id the thread does not hold asks for the newest page, because a caller paging
    /// back from a row this session never saw can have nothing better.
    pub fn page(&self, window: &str, before: Option<&str>, limit: usize) -> Vec<Message> {
        let rows = self.rows_of(window);
        let end = before
            .and_then(|anchor| rows.iter().position(|row| row.id == anchor))
            .unwrap_or(rows.len());
        let start = end.saturating_sub(limit);
        rows[start..end].to_vec()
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
        for row in std::mem::take(&mut self.rows) {
            match left.get_mut(&row.window_id) {
                Some(count) if *count > 0 => {
                    *count -= 1;
                    *self
                        .counts
                        .get_mut(&row.window_id)
                        .expect("a counted window") -= 1;
                    forgotten.push(row.id);
                }
                _ => kept.push(row),
            }
        }
        self.rows = kept;
        forgotten
    }

    /// Every row held, for a caller that has to re-read the room.
    pub fn all(&self) -> Vec<Message> {
        self.rows.clone()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(window: &str, id: &str) -> Message {
        Message::bare(window, id)
    }

    fn ids(rows: &[Message]) -> Vec<&str> {
        rows.iter().map(|row| row.id.as_str()).collect()
    }

    #[test]
    fn a_row_already_held_is_not_counted_twice() {
        let mut thread = Thread::new();
        thread.append(row("net/#a", "7"));
        thread.append(row("net/#a", "7"));
        assert_eq!(thread.len_of("net/#a"), 1);
        // And the same id in another window is another row: a window is part of the key.
        thread.append(row("net/#b", "7"));
        assert_eq!(thread.len_of("net/#b"), 1);
    }

    #[test]
    fn nothing_goes_below_the_ceiling_and_the_answer_says_so() {
        let mut thread = Thread::new();
        for id in 0..3 {
            thread.append(row("azzurra/#a", &id.to_string()));
        }
        assert!(thread.trim().is_empty());
        assert_eq!(thread.all().len(), 3);
    }

    #[test]
    fn the_ceiling_forgets_the_oldest_of_each_window_and_names_them() {
        let mut thread = Thread::new();
        for id in 0..LIMIT + 2 {
            thread.append(row("net/#a", &id.to_string()));
        }
        thread.append(row("net/#b", "keep"));
        let forgotten = thread.trim();
        // Two rows over, and the oldest two are the ones that go.
        assert_eq!(forgotten, vec!["0".to_string(), "1".to_string()]);
        assert_eq!(thread.len_of("net/#a"), LIMIT);
        // A window under the ceiling is untouched, and the order of what stays holds.
        assert_eq!(thread.len_of("net/#b"), 1);
        assert_eq!(
            thread.all().first().map(|row| row.id.as_str()),
            Some("2")
        );
    }

    #[test]
    fn seeding_counts_what_boot_brought() {
        let mut thread = Thread::new();
        thread.seed(vec![
            row("net/#a", "1"),
            row("net/#a", "2"),
            row("net/$server", "3"),
        ]);
        assert_eq!(thread.len_of("net/#a"), 2);
        assert_eq!(thread.len_of("net/$server"), 1);
    }

    #[test]
    fn a_window_reads_only_its_own_rows_in_the_order_they_landed() {
        let mut thread = Thread::new();
        thread.append(row("net/#a", "1"));
        thread.append(row("net/#b", "2"));
        thread.append(row("net/#a", "3"));
        assert_eq!(ids(&thread.rows_of("net/#a")), vec!["1", "3"]);
        assert_eq!(ids(&thread.rows_of("net/#b")), vec!["2"]);
    }

    #[test]
    fn a_page_stops_before_the_anchor_and_a_stranger_gets_the_newest() {
        let mut thread = Thread::new();
        for id in 0..10 {
            thread.append(row("net/#a", &id.to_string()));
        }
        assert_eq!(ids(&thread.page("net/#a", Some("8"), 3)), vec!["5", "6", "7"]);
        assert_eq!(ids(&thread.page("net/#a", None, 2)), vec!["8", "9"]);
        // An anchor this session never saw cannot start a page: newest instead of none.
        assert_eq!(ids(&thread.page("net/#a", Some("999"), 2)), vec!["8", "9"]);
    }

    #[test]
    fn an_older_page_goes_in_front_and_never_twice() {
        let mut thread = Thread::new();
        thread.seed(vec![row("net/#a", "5"), row("net/#a", "6")]);
        thread.prepend(vec![
            row("net/#a", "3"),
            row("net/#a", "4"),
            // A row already held keeps its place: a page asked twice is one page.
            row("net/#a", "5"),
        ]);
        assert_eq!(ids(&thread.rows_of("net/#a")), vec!["3", "4", "5", "6"]);
        assert_eq!(thread.len_of("net/#a"), 4);
    }
}
