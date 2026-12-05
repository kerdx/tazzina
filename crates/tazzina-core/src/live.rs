//! The session: the fold, plus the one thing a fold cannot answer — what the relay
//! still has to subscribe to.
//!
//! The relay joins every topic it knows at connect time and then carries lines; a window
//! born later (a `/join`, an invite, a `/query` answered on another device) has no topic,
//! and without one it never receives a line. That gap is not a rendering concern, so it
//! lives here: `Live::apply` folds one frame and, when the frame brings a window into
//! being, records the subscription it owes; `drain_joins` hands the caller the frames to
//! write.
//!
//! What comes out is **topics**, not frames: the `ref` a `phx_join` needs is a counter of
//! the connection, and the connection is the shell's. Nothing here touches a socket.

use std::collections::BTreeSet;

#[cfg(test)]
use serde_json::json;
use serde_json::Value;

use crate::event;
use crate::state::{self, OwnNicks};
use crate::window::{Applied, Window};

/// One account's live session: what is drawn, and what the relay owes it.
pub struct Live {
    user: String,
    windows: Vec<Window>,
    /// Whose rows are whose: the nick the session writes with, and each network's own.
    own: OwnNicks,
    /// The id → slug pairs `/boot` gave: `query_windows_list` names networks by number.
    networks: Vec<(i64, String)>,
    /// The topics already asked for, so one topic is one join and not one per frame.
    subscribed: BTreeSet<String>,
    /// Topics owed but not yet sent, in the order they were discovered.
    pending: Vec<String>,
    /// What the room holds, by id: the scrollback ceiling lives here (`thread`).
    thread: crate::thread::Thread,
}

impl Live {
    pub fn new(user: &str) -> Live {
        Live {
            user: user.to_string(),
            windows: Vec::new(),
            own: OwnNicks::none(),
            networks: Vec::new(),
            subscribed: BTreeSet::new(),
            pending: Vec::new(),
            thread: crate::thread::Thread::new(),
        }
    }

    /// The rows `/boot` brought, so the scrollback ceiling counts the whole thread.
    ///
    /// A shell that counted only what arrived on the socket would compute a cap on a
    /// thread missing its first page, and forget a row the reader is looking at.
    pub fn seed(&mut self, boot: &crate::wire::Boot) {
        // The nick the account uses on this network, which is what `own` is a comparison
        // with: `/boot` carries it per network and a session has one.
        // The row's own network decides whose line it is: `find_map` here collapsed a
        // two-network account into one nick, and every line written on the second read as
        // somebody else's.
        self.set_nicks(
            boot.networks
                .iter()
                .map(|network| (network.slug.clone(), network.nick.clone()))
                .collect(),
        );
        let mut rows = Vec::new();
        for (slug, heads) in &boot.heads {
            for (name, page) in heads {
                let window_id = format!("{slug}/{name}");
                for row in page {
                    // The same shaper the door uses, so a seeded row is the row the shell
                    // draws — words, event and all. A bare row here is what a page answered
                    // from the session looked like: a nickname and a clock, and no sentence.
                    let Ok(value) = serde_json::to_value(row) else {
                        continue;
                    };
                    rows.push(crate::state::row_to_message(
                        &value,
                        &window_id,
                        self.own.on(Some(slug)),
                    ));
                }
            }
        }
        self.thread.seed(rows);
        // ...and the windows themselves, not only their rows: the fold reads a frame
        // against the windows it holds, so a session that started empty answered
        // `untouched` to everything about a `/boot` window until the server re-minted it
        // from `members_seeded` — no row, no roster, no badge. The webview's own list is
        // *replaced* by this one on every answer, so the two now start from one walk.
        let windows = crate::window::Window::of_boot(boot);
        self.set_windows(windows);
    }

    /// The rows this session holds, which is what a page is asked for.
    ///
    /// Read-only on purpose: a row lands through a frame, and a page the archive answers
    /// comes back in through [`Live::keep`], so there is one door into the room.
    pub fn thread(&self) -> &crate::thread::Thread {
        &self.thread
    }

    /// Rows a page brought, kept where the ceiling counts them.
    ///
    /// Older rows go in front (`Thread::prepend`), which is the order a thread reads: the
    /// archive answers the page *before* an anchor, and that page is older than what the
    /// session already had.
    ///
    /// The ceiling applies to what a page brought like it applies to what the socket did:
    /// a reader paging back through a long scrollback must not fill the process. What it
    /// forgot comes back **named**, because the shell draws from its own array and can
    /// only let go of a row this session names (`Applied::trimmed`) — a cap that dropped
    /// rows here and said nothing left the webview growing by every page ever read, and
    /// left `oldestId` naming an anchor this thread no longer holds, which is how
    /// «carica i precedenti» came to re-fetch the page already on screen.
    pub fn keep(&mut self, rows: Vec<crate::window::Message>) -> Vec<String> {
        self.thread.prepend(rows);
        self.thread.trim()
    }

    /// The newest row of a window this session holds, for a caller that has no anchor.
    pub fn newest_of(&self, window: &str) -> Option<crate::window::Message> {
        self.thread.rows_of(window).pop()
    }

    /// The rows to draw for a window: the newest page, or the page before `before`.
    pub fn page_of(
        &self,
        window: &str,
        before: Option<&str>,
        limit: usize,
    ) -> Vec<crate::window::Message> {
        self.thread.page(window, before, limit)
    }

    /// The windows to draw. Never handed out mutably: every change goes through a frame.
    pub fn windows(&self) -> &[Window] {
        &self.windows
    }

    pub fn set_windows(&mut self, windows: Vec<Window>) {
        self.windows = windows;
        let mut stamped = std::mem::take(&mut self.windows);
        self.stamp(&mut stamped);
        self.windows = stamped;
    }

    /// The nick this session writes with: the one `/me` or `own_nick_changed` gave, when no
    /// network has a word of its own.
    pub fn own_nick(&self) -> Option<&str> {
        self.own.on(None)
    }

    pub fn set_own_nick(&mut self, nick: Option<String>) {
        self.own = match nick {
            Some(nick) => OwnNicks::one(nick),
            None => OwnNicks::none(),
        };
    }

    /// What each network calls this session, as `/boot` answered it.
    ///
    /// A bouncer's whole premise is one account on several networks, and a nick is a
    /// network's fact: without this the second network's own lines were somebody else's.
    pub fn set_nicks(&mut self, nicks: Vec<(String, String)>) {
        let mut own = self.own.clone();
        for (slug, nick) in nicks {
            own = own.with(slug, nick);
        }
        self.own = own;
    }

    /// Every window told which nick its network knows this session by.
    fn stamp(&self, windows: &mut [Window]) {
        let own = self.own.clone();
        for window in windows.iter_mut() {
            window.own_nick = own.on(Some(&window.network)).map(str::to_string);
        }
    }

    pub fn set_networks(&mut self, networks: Vec<(i64, String)>) {
        self.networks = networks;
    }

    /// Fold one frame from the socket and remember what it owes.
    ///
    /// The answer is the fold's own `Applied`, unchanged: a caller that only draws does
    /// not have to know this type exists.
    pub fn apply(&mut self, topic: &str, payload: &Value) -> Applied {
        let mut applied = state::apply_owned(
            topic,
            payload,
            std::mem::take(&mut self.windows),
            &self.own,
            &self.networks,
        );
        // Every window carries the nick its network knows this session by: the rail asks
        // it «what may I do here», and one session-wide nick is the wrong answer on the
        // second network.
        self.stamp(&mut applied.windows);
        self.windows = applied.windows.clone();
        if let Some(renamed) = applied.own_nick.clone() {
            let slug = self
                .networks
                .iter()
                .find(|(id, _)| Some(*id) == renamed.network_id)
                .map(|(_, slug)| slug.clone());
            self.own = match slug {
                Some(slug) => self.own.clone().with(slug, renamed.nick),
                // A network this session cannot name: the nick is the account's, and the
                // per-network answers already held stay right.
                None => self.own.clone().renamed(renamed.nick),
            };
            let mut stamped = std::mem::take(&mut self.windows);
            self.stamp(&mut stamped);
            self.windows = stamped;
        }
        // A window the fold brought into being has no topic yet: the relay joined the
        // ones it knew at connect time and would never carry a line for this one.
        for opened in applied.opened.clone() {
            self.subscribe(&opened.network, &opened.window);
        }
        // The scrollback is a cache, and the ceiling is this side's to keep: the row
        // that arrives is counted, and what the cap forgets is named back so the shell
        // can let go of the same rows it still draws.
        let landed: Vec<crate::window::Message> = applied
            .row
            .iter()
            .chain(applied.rows.iter().flatten())
            .cloned()
            .collect();
        for row in landed {
            self.thread.append(row);
        }
        let trimmed = self.thread.trim();
        if !trimmed.is_empty() {
            applied.trimmed = Some(trimmed);
        }
        applied
    }

    /// The snapshot a reply carries, folded against the windows this session holds.
    ///
    /// A reply is not a frame: it answers a `ref` somebody is waiting on, and only a
    /// channel subscription's answer carries state (`window_counts`, the counters at
    /// subscribe time). `None` means «nothing to apply», which is every other reply.
    pub fn reply(&mut self, topic: &str, payload: &Value) -> Option<Applied> {
        let applied = state::join_reply(topic, payload, std::mem::take(&mut self.windows));
        self.windows = applied.windows.clone();
        applied.changed.then_some(applied)
    }

    /// The topics a connection must join, the account's own first.
    ///
    /// The user topic comes first and alone, because every other topic is nested under
    /// it — a client that subscribed bottom-up would learn nothing until the top landed.
    pub fn hello(&mut self, windows: &[(String, String)]) -> Vec<String> {
        let user_topic = event::user_topic(&self.user);
        // The account topic is a topic subscribed like any other, so a reconnect asks
        // for it again instead of starting under a parent it never joined.
        self.subscribed.insert(user_topic.clone());
        let mut topics = vec![user_topic];
        for (network, window) in windows {
            self.subscribe(network, window);
        }
        topics.extend(self.drain_topics());
        topics
    }

    /// Ask for a window's topics: its `$server`, and the window itself.
    ///
    /// A `/boot` channel is learned about without a frame at all, which is why this is
    /// public and `apply` is not the only way in.
    pub fn subscribe(&mut self, network: &str, window: &str) {
        // Every network's `$server` comes with the window that first needs it: a network
        // whose only window is a channel still has news of its own to carry.
        for topic in [
            event::channel_topic(&self.user, network, "$server"),
            event::channel_topic(&self.user, network, window),
        ] {
            if self.subscribed.insert(topic.clone()) {
                self.pending.push(topic);
            }
        }
    }

    /// Stop carrying a window: the topic it lived on is no longer asked for.
    ///
    /// `subscribe` had no counterpart, so every window ever opened kept its topic
    /// for the whole session: a `/part` left the socket joined to a channel the
    /// reader had left, and the server went on feeding a window nobody draws. The
    /// network's `$server` stays — it belongs to the connection, and another
    /// window of the same network still needs it.
    pub fn forget(&mut self, network: &str, window: &str) -> Option<String> {
        let topic = event::channel_topic(&self.user, network, window);
        if !self.subscribed.remove(&topic) {
            return None;
        }
        self.pending.retain(|owed| owed != &topic);
        Some(topic)
    }

    /// The topics still owed, in the order they were discovered.
    ///
    /// Draining rather than reading is deliberate: a relay that re-sent every join on
    /// every pass would re-subscribe on each tick, and the server counts a join.
    pub fn drain_topics(&mut self) -> Vec<String> {
        std::mem::take(&mut self.pending)
    }

    /// The topics this session has asked for: what a reconnect must ask for again.
    pub fn topics(&self) -> Vec<String> {
        self.subscribed.iter().cloned().collect()
    }

    /// Every topic a reconnect needs, owed ones included and each named once.
    ///
    /// A reconnect is not a new session: the topics are the same ones, and forgetting
    /// them would leave the reader with windows that never speak again.
    pub fn reconnect(&mut self) -> Vec<String> {
        let mut topics = self.drain_topics();
        for topic in self.topics() {
            if !topics.contains(&topic) {
                topics.push(topic);
            }
        }
        topics
    }
}

/// The windows a `/boot` answer says are drawn, as the pairs `Live::hello` subscribes.
///
/// Every network gets its `$server` by way of the first window that names it, and a DM
/// lives nowhere but in `heads` — a client that walked only `channels` would leave every
/// private conversation mute until somebody spoke in it.
pub fn windows_of(boot: &crate::wire::Boot) -> Vec<(String, String)> {
    let mut windows = Vec::new();
    let mut slugs: Vec<String> = boot.networks.iter().map(|n| n.slug.clone()).collect();
    for slug in boot.channels.keys().chain(boot.heads.keys()) {
        if !slugs.contains(slug) {
            slugs.push(slug.clone());
        }
    }
    for slug in slugs {
        // A network with no window of its own still has news to carry: `$server` is where
        // a connection hears about itself.
        windows.push((slug.clone(), "$server".to_string()));
        for channel in boot.channels.get(&slug).into_iter().flatten() {
            windows.push((slug.clone(), channel.name.clone()));
        }
        for name in boot
            .heads
            .get(&slug)
            .into_iter()
            .flat_map(|heads| heads.keys())
        {
            if boot
                .channels
                .get(&slug)
                .is_some_and(|channels| channels.iter().any(|channel| &channel.name == name))
            {
                continue;
            }
            windows.push((slug.clone(), name.clone()));
        }
    }
    windows
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_page_the_archive_answered_goes_in_front_and_is_asked_for_as_it_is() {
        let mut live = Live::new("tazzina");
        let said = |id: &str, body: &str| crate::window::Message {
            body: body.to_string(),
            ..crate::window::Message::bare("azzurra/#tazzina", id)
        };
        live.keep(vec![said("10", "dieci"), said("11", "undici")]);

        // The archive answers the page *before* the anchor, so it lands in front: a thread
        // reads oldest first, and the rows it brought are older than what was here.
        assert_eq!(
            live.page_of("azzurra/#tazzina", None, 10)
                .iter()
                .map(|row| row.id.as_str())
                .collect::<Vec<_>>(),
            vec!["10", "11"]
        );
        live.keep(vec![said("8", "otto"), said("9", "nove")]);
        assert_eq!(
            live.page_of("azzurra/#tazzina", None, 10)
                .iter()
                .map(|row| row.id.as_str())
                .collect::<Vec<_>>(),
            vec!["8", "9", "10", "11"]
        );
        // An anchor is a row the reader draws: the page stops before it.
        assert_eq!(
            live.page_of("azzurra/#tazzina", Some("10"), 10)
                .iter()
                .map(|row| row.id.as_str())
                .collect::<Vec<_>>(),
            vec!["8", "9"]
        );
        // And the newest row is what a caller with no anchor pages from.
        assert_eq!(
            live.newest_of("azzurra/#tazzina").map(|row| row.id),
            Some("11".to_string())
        );
    }

    #[test]
    fn what_boot_seeds_is_a_drawable_row_and_not_a_bare_id() {
        // The page a reader scrolls back to comes from here, so a row seeded as a nickname
        // and a clock is a thread of nicknames and clocks: `seed` shapes with the same
        // function the door does.
        let boot: crate::wire::Boot = serde_json::from_value(serde_json::json!({
            "networks": [{ "id": 7, "slug": "azzurra", "nick": "vjt" }],
            "channels": { "azzurra": [{ "name": "#tazzina" }] },
            "heads": { "azzurra": { "#tazzina": [
                { "id": 41, "network": "azzurra", "channel": "#tazzina", "server_time": 1_795_000_000, "kind": "privmsg", "sender": "vjt", "body": "buongiorno" },
                { "id": 42, "network": "azzurra", "channel": "#tazzina", "server_time": 1_795_000_060, "kind": "join", "sender": "Lucy" }
            ] } },
        }))
        .expect("a boot");
        let mut live = Live::new("vjt");
        live.seed(&boot);

        let page = live.page_of("azzurra/#tazzina", None, 10);
        assert_eq!(page.len(), 2);
        assert_eq!(page[0].body, "buongiorno");
        assert_eq!(page[0].own, Some(true));
        // A system row arrives as its event with an empty body: the sentence is the
        // renderer's, and it is the renderer that must be able to write it.
        assert_eq!(page[1].body, "");
        assert_eq!(
            page[1].event.as_ref().map(|event| event.kind.as_str()),
            Some("join")
        );
    }

    #[test]
    fn a_page_cannot_fill_the_room_past_the_ceiling() {
        let mut live = Live::new("tazzina");
        let said = |id: usize| crate::window::Message::bare("azzurra/#tazzina", id.to_string());
        // A reader who pages back for a day: the ceiling is still the room's, and it holds
        // for what the archive brought exactly as it holds for what the socket did.
        let mut forgotten: Vec<String> = Vec::new();
        // Pages arrive older than the thread, one behind the other, as the archive answers
        // them: the last one read is the most ancient. Each call names what *it* forgot.
        for start in (0..crate::thread::LIMIT * 2).step_by(100).rev() {
            forgotten.extend(live.keep((start..start + 100).map(said).collect()));
        }
        assert_eq!(live.thread().len_of("azzurra/#tazzina"), crate::thread::LIMIT);
        // And what the cap let go is named back: the shell draws from its own array and
        // can only drop a row this session names. It said nothing before, so a reader
        // paging back grew the webview by every page ever read, and `oldestId` named an
        // anchor this thread no longer held.
        assert_eq!(forgotten.len(), crate::thread::LIMIT, "{forgotten:?}");
        // The first page the cap crossed is the first one it let go.
        assert_eq!(forgotten.first().map(String::as_str), Some("300"));
        assert_eq!(forgotten.last().map(String::as_str), Some("99"));
    }

    #[test]
    fn what_boot_draws_is_what_a_connection_subscribes() {
        let boot: crate::wire::Boot = serde_json::from_value(serde_json::json!({
            "networks": [{ "id": 7, "slug": "azzurra", "nick": "tazzina" }],
            "channels": { "azzurra": [{ "name": "#tazzina" }] },
            "heads": { "azzurra": { "#tazzina": [], "pluto": [] },
                       "sola": { "minni": [] } },
        }))
        .expect("a boot");
        let windows = windows_of(&boot);
        // Every network gets its `$server`, the channel is listed once and not again
        // because its history is in `heads`, and a DM that lives only in `heads` is
        // still a window — a client that walked only `channels` would leave it mute.
        assert_eq!(
            windows,
            vec![
                ("azzurra".to_string(), "$server".to_string()),
                ("azzurra".to_string(), "#tazzina".to_string()),
                ("azzurra".to_string(), "pluto".to_string()),
                ("sola".to_string(), "$server".to_string()),
                ("sola".to_string(), "minni".to_string()),
            ]
        );
    }

    #[test]
    fn a_window_the_fold_brings_into_being_is_a_topic_the_relay_does_not_have() {
        let mut live = Live::new("tazzina");
        let applied = live.apply(
            &event::user_topic("tazzina"),
            &json!({ "kind": "window_pending", "network": "azzurra", "channel": "#nuovo" }),
        );
        assert!(!applied.opened.is_empty());
        let joins = live.drain_topics();
        // `$server` and the window: a network whose only window is a channel still has
        // news of its own to carry.
        assert_eq!(joins.len(), 2);
        assert_eq!(
            joins[0],
            "grappa:user:tazzina/network:azzurra/channel:$server"
        );
        assert_eq!(
            joins[1],
            "grappa:user:tazzina/network:azzurra/channel:#nuovo"
        );
        // Nothing owed twice: the relay would otherwise re-subscribe on every pass.
        assert!(live.drain_topics().is_empty());
    }

    #[test]
    fn the_account_topic_comes_first_and_the_windows_nested_under_it_after() {
        let mut live = Live::new("tazzina");
        let topics = live.hello(&[
            ("azzurra".to_string(), "#tazzina".to_string()),
            ("azzurra".to_string(), "pluto".to_string()),
        ]);
        assert_eq!(topics[0], "grappa:user:tazzina");
        // `$server` is asked for once, however many windows the network has.
        let servers = topics
            .iter()
            .filter(|topic| topic.ends_with("channel:$server"))
            .count();
        assert_eq!(servers, 1);
        assert_eq!(topics.len(), 4);
    }

    #[test]
    fn a_reconnect_asks_for_the_same_topics_and_not_for_a_new_set() {
        let mut live = Live::new("tazzina");
        live.hello(&[("azzurra".to_string(), "#tazzina".to_string())]);
        let again = live.reconnect();
        // Every topic the connection had, named once — a rejoin list that repeated one
        // would be a second `phx_join` for a topic the server already carries.
        assert_eq!(again.len(), 3);
        assert_eq!(again.iter().collect::<BTreeSet<_>>().len(), 3);
        assert!(live.drain_topics().is_empty());
    }

    #[test]
    fn the_fold_answers_and_the_session_keeps_the_windows() {
        let mut live = Live::new("tazzina");
        live.set_windows(vec![Window::blank("azzurra", "#tazzina")]);
        live.set_own_nick(Some("tazzina".into()));
        let payload = json!({
            "kind": "message",
            "message": { "id": 1, "kind": "privmsg", "network": "azzurra", "channel": "#tazzina",
                         "sender": "tazzina", "body": "mio", "server_time": 1_700_000_000 },
        });
        let applied = live.apply("grappa:channel:azzurra/#tazzina", &payload);
        assert_eq!(applied.row.expect("a row").own, Some(true));
        // The session kept what the fold produced: the next frame folds over it.
        assert_eq!(live.windows().len(), 1);
        let next = live.apply(
            "grappa:user:tazzina",
            &json!({ "kind": "own_nick_changed", "network_id": 1, "nick": "tazzina_" }),
        );
        assert_eq!(next.own_nick.expect("a rename").nick, "tazzina_");
        assert_eq!(live.own_nick(), Some("tazzina_"));
    }

    #[test]
    fn a_seeded_boot_is_a_session_the_fold_can_read() {
        // The shells only ever called `seed`, which carried the rows — so the session
        // held no window at all, and `members_seeded` (which mints one) was the only thing
        // that ever put a `/boot` channel in front of the fold. A frame that arrived
        // first was answered `untouched`: the row was not lost to the screen, it was never
        // folded.
        let boot: crate::wire::Boot = serde_json::from_value(json!({
            "networks": { "id": 1, "slug": "azzurra", "nick": "tazzina" },
            "channels": { "azzurra": [{ "name": "#tazzina", "joined": true }] },
            "heads": { "azzurra": { "pluto": [] } },
        }))
        .expect("a boot in the shape the server sends");
        let mut live = Live::new("tazzina");
        live.seed(&boot);
        let names: Vec<&str> = live.windows().iter().map(|window| window.name.as_str()).collect();
        assert_eq!(names, vec!["#tazzina", "pluto"], "the channel, then the conversation");
        assert_eq!(live.windows()[0].kind, crate::window::WindowKind::Channel);
        assert_eq!(live.windows()[1].kind, crate::window::WindowKind::Dm);
        assert_eq!(live.windows()[0].network_id, Some(1));

        let applied = live.apply(
            "grappa:channel:azzurra/#tazzina",
            &json!({
                "kind": "message",
                "message": { "id": 7, "kind": "privmsg", "network": "azzurra",
                             "channel": "#tazzina", "sender": "pluto", "body": "come va?",
                             "server_time": 1_795_864_159_495_i64 },
            }),
        );
        let row = applied.row.expect("the first frame folded against the boot");
        assert_eq!(row.body, "come va?");
        assert_eq!(row.window_id, "azzurra/#tazzina");
    }
}
