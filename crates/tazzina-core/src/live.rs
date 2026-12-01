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
//! A join carries a `ref`, and the next one is a counter this session holds rather than a
//! number the caller invents. Nothing here touches a socket: `phoenix::Frame` is the wire
//! shape, and the transport belongs to the shell.

use std::collections::BTreeSet;

use serde_json::{json, Value};

use crate::event;
use crate::phoenix::Frame;
use crate::state;
use crate::window::{Applied, Window};

/// One account's live session: what is drawn, and what the relay owes it.
pub struct Live {
    user: String,
    windows: Vec<Window>,
    own_nick: Option<String>,
    /// The id → slug pairs `/boot` gave: `query_windows_list` names networks by number.
    networks: Vec<(i64, String)>,
    /// The topics already asked for, so one topic is one join and not one per frame.
    subscribed: BTreeSet<String>,
    /// Topics owed but not yet sent, in the order they were discovered.
    pending: Vec<String>,
    next_ref: usize,
}

impl Live {
    pub fn new(user: &str) -> Live {
        Live {
            user: user.to_string(),
            windows: Vec::new(),
            own_nick: None,
            networks: Vec::new(),
            subscribed: BTreeSet::new(),
            pending: Vec::new(),
            next_ref: 1,
        }
    }

    /// The windows to draw. Never handed out mutably: every change goes through a frame.
    pub fn windows(&self) -> &[Window] {
        &self.windows
    }

    pub fn set_windows(&mut self, windows: Vec<Window>) {
        self.windows = windows;
    }

    /// The nick `/me` or `own_nick_changed` gave: «is this row mine» is answered by it.
    pub fn own_nick(&self) -> Option<&str> {
        self.own_nick.as_deref()
    }

    pub fn set_own_nick(&mut self, nick: Option<String>) {
        self.own_nick = nick;
    }

    pub fn set_networks(&mut self, networks: Vec<(i64, String)>) {
        self.networks = networks;
    }

    /// Fold one frame from the socket and remember what it owes.
    ///
    /// The answer is the fold's own `Applied`, unchanged: a caller that only draws does
    /// not have to know this type exists.
    pub fn apply(&mut self, topic: &str, payload: &Value) -> Applied {
        let applied = state::apply_with(
            topic,
            payload,
            std::mem::take(&mut self.windows),
            self.own_nick.as_deref(),
            &self.networks,
        );
        self.windows = applied.windows.clone();
        if let Some(nick) = applied.own_nick.clone() {
            self.own_nick = Some(nick);
        }
        // A window the fold brought into being has no topic yet: the relay joined the
        // ones it knew at connect time and would never carry a line for this one.
        if let Some(opened) = applied.opened.clone() {
            self.subscribe(&opened.network, &opened.window);
        }
        applied
    }

    /// The first joins of a connection: the account's own topic, then every window.
    ///
    /// The user topic comes first and alone, because every other topic is nested under
    /// it — a client that subscribed bottom-up would learn nothing until the top landed.
    pub fn hello(&mut self, windows: &[(String, String)]) -> Vec<Frame> {
        let mut frames = vec![self.join(event::user_topic(&self.user))];
        for (network, window) in windows {
            self.subscribe(network, window);
        }
        frames.extend(self.drain_joins());
        frames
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

    /// The joins still owed, as frames ready to write to the socket.
    ///
    /// Draining rather than reading is deliberate: a relay that re-sent every join on
    /// every pass would re-subscribe on each tick, and the server counts a join.
    pub fn drain_joins(&mut self) -> Vec<Frame> {
        let pending = std::mem::take(&mut self.pending);
        pending.into_iter().map(|topic| self.join(topic)).collect()
    }

    /// The topics this session has asked for: what a reconnect must ask for again.
    pub fn topics(&self) -> Vec<String> {
        self.subscribed.iter().cloned().collect()
    }

    /// Every join a reconnect needs, and anything still owed in the same batch.
    ///
    /// A reconnect is not a new session: the topics are the same ones, and forgetting
    /// them would leave the reader with windows that never speak again.
    pub fn reconnect(&mut self) -> Vec<Frame> {
        let mut frames = self.drain_joins();
        let known: Vec<String> = self.topics();
        let owed: Vec<String> = known
            .into_iter()
            .filter(|topic| !frames.iter().any(|frame| &frame.topic == topic))
            .collect();
        frames.extend(owed.into_iter().map(|topic| self.join(topic)));
        frames
    }

    /// A join frame with the session's own next `ref`.
    ///
    /// Every topic sent is a topic subscribed, so the user topic — which no window
    /// owns — is remembered here rather than in a second list.
    fn join(&mut self, topic: String) -> Frame {
        let reference = self.next_ref;
        self.next_ref += 1;
        self.subscribed.insert(topic.clone());
        Frame::join(topic, json!({})).with_ref(reference.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_window_the_fold_brings_into_being_is_a_topic_the_relay_does_not_have() {
        let mut live = Live::new("tazzina");
        let applied = live.apply(
            &event::user_topic("tazzina"),
            &json!({ "kind": "window_pending", "network": "azzurra", "channel": "#nuovo" }),
        );
        assert!(applied.opened.is_some());
        let joins = live.drain_joins();
        // `$server` and the window: a network whose only window is a channel still has
        // news of its own to carry.
        assert_eq!(joins.len(), 2);
        assert_eq!(
            joins[0].topic,
            "grappa:user:tazzina/network:azzurra/channel:$server"
        );
        assert_eq!(
            joins[1].topic,
            "grappa:user:tazzina/network:azzurra/channel:#nuovo"
        );
        assert_eq!(joins[0].event, "phx_join");
        // The ref is the session's, and two joins are two refs.
        assert_ne!(joins[0].reference, joins[1].reference);
        // Nothing owed twice: the relay would otherwise re-subscribe on every pass.
        assert!(live.drain_joins().is_empty());
    }

    #[test]
    fn the_account_topic_comes_first_and_the_windows_nested_under_it_after() {
        let mut live = Live::new("tazzina");
        let frames = live.hello(&[
            ("azzurra".to_string(), "#tazzina".to_string()),
            ("azzurra".to_string(), "pluto".to_string()),
        ]);
        assert_eq!(frames[0].topic, "grappa:user:tazzina");
        // `$server` is asked for once, however many windows the network has.
        let servers = frames
            .iter()
            .filter(|frame| frame.topic.ends_with("channel:$server"))
            .count();
        assert_eq!(servers, 1);
        assert_eq!(frames.len(), 4);
    }

    #[test]
    fn a_reconnect_asks_for_the_same_topics_and_not_for_a_new_set() {
        let mut live = Live::new("tazzina");
        live.hello(&[("azzurra".to_string(), "#tazzina".to_string())]);
        let again = live.reconnect();
        assert_eq!(again.len(), 3);
        // A rejoin is a new frame, so the refs move on: two frames with the same ref are
        // one frame to the server, and the answer to the second would never come.
        let refs: BTreeSet<String> = again.iter().filter_map(|f| f.reference.clone()).collect();
        assert_eq!(refs.len(), 3);
        assert!(live.drain_joins().is_empty());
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
        assert_eq!(next.own_nick.as_deref(), Some("tazzina_"));
        assert_eq!(live.own_nick(), Some("tazzina_"));
    }
}
