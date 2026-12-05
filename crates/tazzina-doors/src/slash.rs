//! The slash commands: the words, and what one typed line means.
//!
//! A composer is a text field and a line that starts with `/` is a request to
//! this client rather than a message. Deciding *which* request is not a browser
//! fact: the vocabulary is the wire's — the relay accepts exactly the events in
//! [`tazzina_core::command::VERBS`] — and the arguments follow the payloads
//! `tazzina_core::command::from_json` decodes. This file was `ui/src/slash.ts`,
//! a third copy of that list, which then had to be kept in step with the other
//! two by hand.
//!
//! What stays in the webview is what only a browser knows: the *text* of a
//! refusal. A notice here carries a **code** (`needNick`, `notChannel`, …) and
//! the parameters its sentence interpolates; `ui/src/slash.ts` maps that code to
//! `commands.<code>` in `ui/src/locales/commands.ts`, which is where the words
//! live, in both languages.
//!
//! Nothing here touches the network. The answer is one value the caller acts on:
//! a control line for the socket, a REST call for a window, a row for the
//! thread, or a sentence.

use serde_json::{json, Value};
use tazzina_core::command::Grant;

/// The window the line was typed in, and who is typing it.
///
/// The webview already has all three in hand at the composer, so the two
/// transports pass them through unchanged (`Context::from_json`).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Context {
    /// `/boot`'s **numeric** network id: the WS verbs are keyed by it, not by
    /// the slug. `None` is a window whose network is not mapped yet — the
    /// commands that need one answer instead of leaving.
    pub network: Option<i64>,
    /// The window's own name: a channel (`#tazzina`), or a peer's nick in a
    /// conversation. The commands that default to «here» default to this.
    pub channel: String,
    /// The account's own nick, for the commands that default to you.
    pub nick: String,
    /// What this network calls a channel (`CHANTYPES`): `#` and `&` are the wide default,
    /// and a network that advertises `+` or `!` has channels this client must accept.
    pub chantypes: Vec<String>,
}

impl Context {
    /// The three keys the composer hands over, read the way the wire spells
    /// them. A missing key is an empty string, not a refusal: `parse` says what
    /// is missing, in the sentence the reader needs.
    pub fn from_json(value: &Value) -> Self {
        Self {
            network: value.get("network").and_then(Value::as_i64),
            channel: text(value, "channel"),
            nick: text(value, "nick"),
            chantypes: value
                .get("chantypes")
                .and_then(Value::as_array)
                .map(|sigils| {
                    sigils
                        .iter()
                        .filter_map(Value::as_str)
                        .map(str::to_string)
                        .collect()
                })
                .unwrap_or_default(),
        }
    }
}

fn text(value: &Value, key: &str) -> String {
    value
        .get(key)
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string()
}

/// What a word does once the line has been split.
///
/// One variant per *shape*, not per word: `info` and `version` are the same
/// shape, `motd` and `admin` another. The vocabulary is [`WORDS`] below, so a
/// word cannot answer without being in the list Tab completes, and Tab cannot
/// offer a word this file has no rule for — the compiler refuses an arm without
/// a variant, and an unused variant is dead code.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Rule {
    Grant(Grant),
    Invite,
    Kick,
    Ban,
    Unban,
    Mode,
    Topic,
    Banlist,
    Whois,
    Whowas,
    Who,
    Names,
    Umode,
    Recover,
    Lusers,
    /// `info`, `version`: no argument at all, and an ephemeral answer.
    Bare,
    /// `motd`, `admin`: an OPTIONAL target server, which is never a blank word.
    OptionalTarget,
    /// `links`: an OPTIONAL mask over the servers of the network.
    OptionalMask,
    Away,
    Back,
    Close,
    Query,
    Join,
    Part,
    Rejoin,
    Decline,
    Notice,
    /// A word this client answers instead of sending (or refusing to send).
    Answer(Notice),
}

/// The whole vocabulary, one word each, in the order Tab offers them.
///
/// Kept beside the parser because Tab and Enter must agree: a completion that
/// offers a word the parser refuses is worse than no completion, and a command
/// the parser has that Tab never offers is invisible to a reader who only knows
/// Tab. Nothing can enforce that from the type system here — a `match` on `&str`
/// is not exhaustiveness-checked — so the table *is* the vocabulary: both the
/// parser and `commands()` read this one list, and there is no second copy to
/// drift.
const WORDS: &[(&str, Rule)] = &[
    // The six grants. `halfop`/`dehalfop` are typed words even though the verb
    // they build is `mode` upstream (`Grant::mode_letters`).
    ("op", Rule::Grant(Grant::Op)),
    ("deop", Rule::Grant(Grant::Deop)),
    ("halfop", Rule::Grant(Grant::Halfop)),
    ("dehalfop", Rule::Grant(Grant::Dehalfop)),
    ("voice", Rule::Grant(Grant::Voice)),
    ("devoice", Rule::Grant(Grant::Devoice)),
    // The channel verbs.
    ("kick", Rule::Kick),
    ("invite", Rule::Invite),
    ("ban", Rule::Ban),
    ("unban", Rule::Unban),
    ("mode", Rule::Mode),
    ("topic", Rule::Topic),
    ("banlist", Rule::Banlist),
    // The person questions.
    ("whois", Rule::Whois),
    ("whowas", Rule::Whowas),
    ("who", Rule::Who),
    ("umode", Rule::Umode),
    // The session, and how big the network is.
    ("lusers", Rule::Lusers),
    ("recover", Rule::Recover),
    ("names", Rule::Names),
    // The read-only server queries.
    ("info", Rule::Bare),
    ("version", Rule::Bare),
    ("motd", Rule::OptionalTarget),
    ("admin", Rule::OptionalTarget),
    ("links", Rule::OptionalMask),
    // The session's own state.
    ("away", Rule::Away),
    ("back", Rule::Back),
    // A conversation, opened and closed by the client.
    ("query", Rule::Query),
    ("msg", Rule::Query),
    ("close", Rule::Close),
    // The window commands: REST, never the socket.
    ("join", Rule::Join),
    ("part", Rule::Part),
    ("rejoin", Rule::Rejoin),
    ("decline", Rule::Decline),
    // A NOTICE: the same door as a message, one field apart.
    ("notice", Rule::Notice),
    // Words answered in words. Each one is here rather than silently unknown,
    // because a reader who types it deserves the sentence that says why.
    ("list", Rule::Answer(Notice::NoList)),
    ("help", Rule::Answer(Notice::Help)),
    ("raw", Rule::Answer(Notice::Raw)),
    ("oper", Rule::Answer(Notice::Oper)),
    ("me", Rule::Answer(Notice::Me)),
];

/// The sentence a line earns instead of an action.
///
/// The text is **not** here: `commands.<code>` in `ui/src/locales/commands.ts`
/// owns both languages, and the webview is the only thing that knows which one
/// is on screen. A code is the whole contract — a new one is a catalogue entry.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Notice {
    /// `/` and nothing else.
    Empty,
    /// A verb, and no network id mapped for the window it was typed in.
    NoNetwork,
    NeedNick,
    NeedChannel,
    NeedMask,
    NeedMode,
    NeedModes,
    NeedAway,
    NeedNotice,
    NotChannel,
    /// `/close` in a window that is not a conversation: a channel, or a network.
    NotConversation,
    /// `/list`: an IRC verb this protocol's relay does not take.
    NoList,
    /// `/raw`: the webview does not compose lines for the wire.
    Raw,
    /// `/oper`: a password typed in the composer would outlive the session.
    Oper,
    /// `/me`: the protocol accepts the message text only.
    Me,
    Unknown,
    Help,
}

impl Notice {
    /// The catalogue key without its namespace: `commands.<code>`.
    pub fn code(self) -> &'static str {
        match self {
            Notice::Empty => "empty",
            Notice::NoNetwork => "noNetwork",
            Notice::NeedNick => "needNick",
            Notice::NeedChannel => "needChannel",
            Notice::NeedMask => "needMask",
            Notice::NeedMode => "needMode",
            Notice::NeedModes => "needModes",
            Notice::NeedAway => "needAway",
            Notice::NeedNotice => "needNotice",
            Notice::NotChannel => "notChannel",
            Notice::NotConversation => "notConversation",
            Notice::NoList => "noList",
            Notice::Raw => "raw",
            Notice::Oper => "oper",
            Notice::Me => "me",
            Notice::Unknown => "unknown",
            Notice::Help => "help",
        }
    }
}

/// A typed line, classified: one variant per thing a caller can do with it.
#[derive(Debug, Clone, PartialEq)]
pub enum Slash {
    /// Not a command at all: the line is the message to send.
    Text(String),
    /// A WS verb, with the payload the shells' control line carries. The event
    /// is the wire's own spelling (it is in [`tazzina_core::command::VERBS`]),
    /// not the word that was typed.
    Verb { event: &'static str, payload: Value },
    /// `POST …/channels`: a channel to enter, and its key when one was given.
    Join { channel: String, key: Option<String> },
    /// `DELETE …/channels/:channel`: this window, and why.
    Part { reason: Option<String> },
    /// Out of the window and straight back in, the key said again for a `+k`.
    Rejoin { key: Option<String> },
    /// Refuse an invitation to a channel.
    Decline { channel: String },
    /// A sentence instead of an action, by catalogue code.
    Notice { code: Notice, params: Value },
    /// A conversation with one person, and the first thing to say to them.
    Query { nick: String, body: Option<String> },
    /// The member list of this window, written into its thread by the client.
    Names,
    /// A NOTICE: the message door with `notice_target` instead of the channel.
    Notify { target: String, body: String },
    /// Close a conversation, and the window with it.
    Close { nick: String },
}

impl Slash {
    /// The answer a door hands over: the same union the webview switches on,
    /// with a notice's sentence replaced by its code.
    ///
    /// An absent field is left out rather than written as `null`: the webview's
    /// union says `key?: string`, and `key: null` is a different shape.
    pub fn json(&self) -> Value {
        match self {
            Slash::Text(body) => json!({"kind": "text", "body": body}),
            Slash::Verb { event, payload } => {
                json!({"kind": "verb", "event": event, "payload": payload})
            }
            Slash::Join { channel, key } => match key {
                Some(key) => json!({"kind": "join", "channel": channel, "key": key}),
                None => json!({"kind": "join", "channel": channel}),
            },
            Slash::Part { reason } => match reason {
                Some(reason) => json!({"kind": "part", "reason": reason}),
                None => json!({"kind": "part"}),
            },
            Slash::Rejoin { key } => match key {
                Some(key) => json!({"kind": "rejoin", "key": key}),
                None => json!({"kind": "rejoin"}),
            },
            Slash::Decline { channel } => json!({"kind": "decline", "channel": channel}),
            Slash::Notice { code, params } => {
                json!({"kind": "notice", "code": code.code(), "params": params})
            }
            Slash::Query { nick, body } => match body {
                Some(body) => json!({"kind": "query", "nick": nick, "body": body}),
                None => json!({"kind": "query", "nick": nick}),
            },
            Slash::Names => json!({"kind": "names"}),
            Slash::Notify { target, body } => {
                json!({"kind": "notify", "target": target, "body": body})
            }
            Slash::Close { nick } => json!({"kind": "close", "nick": nick}),
        }
    }

    fn notice(code: Notice) -> Self {
        Slash::Notice {
            code,
            params: json!({}),
        }
    }

    fn notice_with(code: Notice, params: Value) -> Self {
        Slash::Notice { code, params }
    }
}

/// Every word [`parse`] answers, in the order Tab should offer them.
///
/// This is the list the webview used to keep by hand; it is derived from
/// [`WORDS`], so it cannot name a word the parser refuses.
pub fn commands() -> Vec<&'static str> {
    WORDS.iter().map(|(word, _)| *word).collect()
}

/// The six grant words, in the order `/help` lists them. Derived, so the six are
/// the ones [`Rule::Grant`] covers.
pub fn grants() -> Vec<&'static str> {
    WORDS
        .iter()
        .filter(|(_, rule)| matches!(rule, Rule::Grant(_)))
        .map(|(word, _)| *word)
        .collect()
}

/// A bare nick is what a human means by «banna quello»: expand it to a mask.
///
/// Anything already carrying a host, a user or a wildcard is a mask the reader
/// built and is left alone.
pub fn mask_of(argument: &str) -> String {
    if argument.contains(['!', '@', '*', '?']) {
        argument.to_string()
    } else {
        format!("{argument}!*@*")
    }
}

/// The whole door in one call: the arguments a transport deserialized, and the
/// classified line back as JSON.
///
/// It exists so neither shell re-spells the four keys — `{"line": "/op pippo",
/// "network": 1, "channel": "#tazzina", "nick": "tazzina"}` in, one answer out.
/// Nothing here can fail: a line this crate does not understand is a notice, not
/// a refusal, so a shell has no error to map.
pub fn parse_json(args: &Value) -> Value {
    let line = args.get("line").and_then(Value::as_str).unwrap_or_default();
    parse(line, &Context::from_json(args)).json()
}

/// One typed line, classified against the window it was typed in.
pub fn parse(line: &str, context: &Context) -> Slash {
    let line = line.trim();
    if !line.starts_with('/') {
        return Slash::Text(line.to_string());
    }
    // `/word the rest`: the word is the first run of non-space, the tail is
    // everything after it, trimmed once. The tail is kept raw because a reason
    // is a sentence — `basta   così` is not `basta così`.
    let body = &line[1..];
    let (head, rest) = match body.find(char::is_whitespace) {
        Some(at) => (&body[..at], &body[at..]),
        None => (body, ""),
    };
    let word = head.to_lowercase();
    let tail = rest.trim();
    let args: Vec<&str> = if tail.is_empty() {
        Vec::new()
    } else {
        tail.split_whitespace().collect()
    };

    if word.is_empty() {
        return Slash::notice(Notice::Empty);
    }
    let found = WORDS.iter().find(|(listed, _)| **listed == word);
    let Some((name, rule)) = found.copied() else {
        return Slash::notice_with(Notice::Unknown, json!({"word": word}));
    };

    match rule {
        // No nick means you: `/voice` is how you voice yourself in a channel
        // that already trusts you, and asking for your own nick is the same verb.
        Rule::Grant(grant) => {
            if let Some(notice) = needs_channel(context) {
                return notice;
            }
            let nicks: Vec<String> = if args.is_empty() {
                vec![context.nick.clone()]
            } else {
                args.iter().map(|nick| nick.to_string()).collect()
            };
            verb(context, name, grant.as_str(), json!({"channel": context.channel, "nicks": nicks}))
        }
        Rule::Invite => {
            // `/invite nick` in this window, or `/invite nick #altro`: the
            // channel comes second because that is how a human says it, and how
            // RFC 2812's INVITE reads on the wire. The payload names them in the
            // other order.
            let Some(nick) = args.first() else {
                return Slash::notice(Notice::NeedNick);
            };
            // «Is this a channel?» is the network's markers, not a `#`: the second word
            // that is one wins, and a window that is not a channel (a DM) has none to
            // offer. Reading the sigil literally invited people into whatever window the
            // reader was typing in, and a DM offered itself as a channel by its nick.
            let named = args
                .get(1)
                .copied()
                .filter(|named| is_channel(named, &context.chantypes));
            let channel = match named {
                Some(named) => named,
                None if is_channel(&context.channel, &context.chantypes) => context.channel.as_str(),
                None => return Slash::notice(Notice::NeedChannel),
            };
            verb(context, name, "invite", json!({"channel": channel, "nick": nick}))
        }
        Rule::Kick => {
            if let Some(notice) = needs_channel(context) {
                return notice;
            }
            let Some(nick) = args.first() else {
                return Slash::notice(Notice::NeedNick);
            };
            let reason = sentence(tail.strip_prefix(*nick).unwrap_or_default());
            verb(
                context,
                name,
                "kick",
                json!({"channel": context.channel, "nick": nick, "reason": reason}),
            )
        }
        Rule::Ban => {
            if let Some(notice) = needs_channel(context) {
                return notice;
            }
            let Some(mask) = args.first() else {
                // Bare `/ban` is the join between the two halves of the `ban`
                // row: the masks an `/unban` needs are the ones the list holds,
                // so the useful thing an argument-less ban can do is ask.
                return verb(context, name, "banlist", json!({"channel": context.channel}));
            };
            verb(
                context,
                name,
                "ban",
                json!({"channel": context.channel, "mask": mask_of(mask)}),
            )
        }
        Rule::Unban => {
            if let Some(notice) = needs_channel(context) {
                return notice;
            }
            let Some(mask) = args.first() else {
                return Slash::notice_with(Notice::NeedMask, json!({"word": name}));
            };
            verb(
                context,
                name,
                "unban",
                json!({"channel": context.channel, "mask": mask_of(mask)}),
            )
        }
        Rule::Mode => {
            let Some(modes) = args.first() else {
                return Slash::notice(Notice::NeedMode);
            };
            // The target is the window: `/mode #altro +o nick` is not a thing
            // here, and a stray channel argument would be applied to the wrong
            // window. In a conversation the window is the peer's nick.
            verb(
                context,
                name,
                "mode",
                json!({"target": context.channel, "modes": modes, "params": &args[1..]}),
            )
        }
        Rule::Topic => {
            if let Some(notice) = needs_channel(context) {
                return notice;
            }
            // An empty tail clears it: an empty trailing, not a message.
            let said = sentence(tail);
            let text = if said.is_empty() { Value::Null } else { json!(said) };
            verb(context, name, "topic", json!({"channel": context.channel, "text": text}))
        }
        Rule::Banlist => {
            if let Some(notice) = needs_channel(context) {
                return notice;
            }
            // The list is the window you are typing in, so no channel argument.
            // An optional letter asks for another type-A list (`e`, `I`, …); a
            // letter the network never published is the server's refusal to
            // give (`unsupported_list_mode`), and its own default is `b`.
            let mut payload = json!({"channel": context.channel});
            if let Some(mode) = args.first() {
                payload["mode"] = json!(mode);
            }
            verb(context, name, "banlist", payload)
        }
        Rule::Whois => {
            let Some(nick) = args.first() else {
                return Slash::notice(Notice::NeedNick);
            };
            verb(context, name, "whois", json!({"nick": nick}))
        }
        Rule::Whowas => {
            let Some(nick) = args.first() else {
                return Slash::notice(Notice::NeedNick);
            };
            verb(context, name, "whowas", json!({"nick": nick}))
        }
        Rule::Who => {
            // A set, not a person: the channel is the default target, and
            // anything else (`*!*@host`, `+s server`) is passed on as the mask
            // the server parses. The field is `channel` even for a mask — that
            // is the name the frame has always carried.
            let target = args.first().copied().unwrap_or(context.channel.as_str());
            verb(context, name, "who", json!({"channel": target}))
        }
        Rule::Umode => {
            // Our own modes, not a channel's: `/umode +i` is `MODE own_nick +i`,
            // and nothing here names a window.
            let Some(modes) = args.first() else {
                return Slash::notice(Notice::NeedModes);
            };
            verb(context, name, "umode", json!({"modes": modes}))
        }
        // The roster is already in the window this line is typed in: the client
        // draws it, so no verb leaves and no network is needed to print it.
        // The roster is this window's, and a conversation has none: asking the
        // server about a nick is a `names` the ircd refuses `invalid_channel`,
        // which reaches the reader as a verb that did nothing.
        Rule::Names => needs_channel(context).unwrap_or(Slash::Names),
        // One ask, no arguments, and the answer is a sequence of rows on the
        // user topic. A visitor is refused by the server, so nothing is gated
        // here: the refusal has a token and a sentence of its own.
        Rule::Recover => verb(context, name, "recover", json!({})),
        Rule::Lusers => {
            // `/lusers`, `/lusers <mask>`, `/lusers <mask> <server>`: a server
            // with no mask is refused upstream, so it is only sent with one.
            let Some(mask) = args.first() else {
                return verb(context, name, "lusers", json!({}));
            };
            let mut payload = json!({"mask": mask});
            if let Some(server) = args.get(1) {
                payload["server"] = json!(server);
            }
            verb(context, name, "lusers", payload)
        }
        Rule::Bare => verb(context, name, name, json!({})),
        Rule::OptionalTarget => {
            // A blank argument is not a target: it would be a refusal upstream,
            // so nothing is sent for it.
            let Some(target) = args.first() else {
                return verb(context, name, name, json!({}));
            };
            verb(context, name, name, json!({"target": target}))
        }
        Rule::OptionalMask => match args.first() {
            // A bare `/links` is the whole topology, and a mask narrows it to
            // the servers whose name matches.
            None => verb(context, name, name, json!({})),
            Some(mask) => verb(context, name, name, json!({"mask": mask})),
        },
        Rule::Away => {
            // The reason is the sentence the network shows to whoever messages
            // you, and the wire wants it present, so it is not optional here.
            if sentence(tail).is_empty() {
                return Slash::notice(Notice::NeedAway);
            }
            // The payload also carries the network by **slug**, which is the
            // window's own network: the verb door knows it, this file does not.
            verb(context, name, "away", json!({"reason": sentence(tail)}))
        }
        Rule::Back => verb(context, name, "away", json!({})),
        Rule::Close => {
            // In a conversation the composer's "channel" IS the peer's nick, so the
            // bare word closes the one you are looking at. Anywhere else there is no
            // conversation to close, and the default read a channel's own name as a
            // nick: the verb went to the server as `close_query_window "#tazzina"`,
            // the shell also released the channel's topic (§5.100) and emptied its
            // roster, and a live channel sat there mute with no word said.
            let nick = match args.first() {
                Some(nick) => *nick,
                None => {
                    if is_channel(&context.channel, &context.chantypes)
                        || context.channel == SERVER_WINDOW
                    {
                        return Slash::notice_with(
                            Notice::NotConversation,
                            json!({"window": context.channel}),
                        );
                    }
                    context.channel.as_str()
                }
            };
            if nick.is_empty() {
                return Slash::notice(Notice::NeedNick);
            }
            Slash::Close {
                nick: nick.to_string(),
            }
        }
        Rule::Query => {
            // The peer's nick is the whole address: a DM window has no `#` and
            // its id is the peer, so nothing here needs the network to be named.
            let Some(nick) = args.first() else {
                return Slash::notice(Notice::NeedNick);
            };
            let body = sentence(tail.strip_prefix(*nick).unwrap_or_default());
            Slash::Query {
                nick: nick.to_string(),
                body: if body.is_empty() {
                    None
                } else {
                    Some(body.to_string())
                },
            }
        }
        Rule::Join => {
            let Some(channel) = args.first() else {
                return Slash::notice(Notice::NeedChannel);
            };
            if !is_channel(channel, &context.chantypes) {
                return Slash::notice_with(Notice::NotChannel, json!({"channel": channel}));
            }
            Slash::Join {
                channel: channel.to_string(),
                key: args.get(1).map(|key| key.to_string()),
            }
        }
        // No channel argument: a PART is about the window you are typing in — and a
        // window that is not a channel has nothing to part from. The DELETE below goes
        // to `/channels/<window.name>`, and for a conversation that name is the peer's
        // nick: grappa answers the same `202` it answers for a channel it never had
        // (§3), so the shell dropped the window, its rows and its draft on a success
        // that changed nothing, and the server kept the query window.
        Rule::Part => match needs_channel(context) {
            Some(notice) => notice,
            None => Slash::Part {
                reason: match sentence(tail) {
                    "" => None,
                    said => Some(said.to_string()),
                },
            },
        },
        Rule::Rejoin => {
            // The optional word is the channel **key**, not a reason: a PART
            // takes the channel off autojoin with its key, so a `+k` channel
            // comes back only if it is said again.
            match needs_channel(context) {
                // A rejoin PARTS before it JOINs: in a conversation the PART half is
                // the `202` nobody can tell from a success, and the JOIN half would
                // put a channel where a person was.
                Some(notice) => notice,
                None => Slash::Rejoin {
                    key: args.first().map(|key| key.to_string()),
                },
            }
        }
        Rule::Decline => {
            // An invitation is a state of a window you are not in, so the name
            // is the one you were invited to — this window unless the line names
            // another.
            let channel = args.first().copied().unwrap_or(context.channel.as_str());
            if channel.is_empty() {
                return Slash::notice(Notice::NeedChannel);
            }
            Slash::Decline {
                channel: channel.to_string(),
            }
        }
        Rule::Notice => {
            // The target is part of the command: `/notice #canale testo` or
            // `/notice nick testo`. Guessing which word is a nick and which
            // starts the sentence would get `a tutti` wrong.
            let Some(target) = args.first() else {
                return Slash::notice(Notice::NeedNotice);
            };
            let body = sentence(tail.strip_prefix(*target).unwrap_or_default());
            if body.is_empty() {
                return Slash::notice(Notice::NeedNotice);
            }
            Slash::Notify {
                target: target.to_string(),
                body: body.to_string(),
            }
        }
        Rule::Answer(notice) => Slash::notice(notice),
    }
}

/// A verb, or the sentence that says why it did not leave.
///
/// The network id is the one thing no WS verb can do without, and it is the
/// window's, not the line's.
/// A sentence with the RFC's trailing-parameter marker off the front.
///
/// `:` is how RFC 2812 §2.3.1 marks «the rest of the line is one parameter», and how the
/// same sentence is typed in irssi and weechat. The payload here is not a wire line —
/// grappa writes the marker itself — so a colon that survived became part of the reason or
/// the topic: `/topic :benvenuti` set a topic that begins with a colon.
fn sentence(text: &str) -> &str {
    let trimmed = text.trim_start();
    trimmed.strip_prefix(':').unwrap_or(trimmed).trim_start()
}

/// The window a network talks to itself in (`boot_fold::SERVER_WINDOW`, `ui/src/boot.ts`).
///
/// Not a conversation and not a channel: `/close` there names a window with nothing
/// to close, and the shell would release the network's own topic.
const SERVER_WINDOW: &str = "$server";

/// The refusal for a verb that acts on a channel, typed in a window that is not
/// one.
///
/// The composer's `channel` is the window's own name, and in a conversation that
/// name is the **peer's nick**: `/ban masquerade` there sent a nick where the wire
/// wants a channel, so the server answered `invalid_channel` and the reader had to
/// guess which of the two words was wrong. `/join` already says it this way.
fn needs_channel(context: &Context) -> Option<Slash> {
    // No network is the older and more complete complaint: without a session
    // there is no `CHANTYPES` to read, and `verb` answers `noNetwork` anyway.
    if context.network.is_none() || is_channel(&context.channel, &context.chantypes) {
        return None;
    }
    Some(Slash::notice_with(
        Notice::NotChannel,
        json!({"channel": context.channel}),
    ))
}

fn verb(context: &Context, typed: &str, event: &'static str, payload: Value) -> Slash {
    if context.network.is_none() {
        return Slash::notice_with(Notice::NoNetwork, json!({"word": typed}));
    }
    Slash::Verb {
        event,
        payload: one_line(payload),
    }
}

/// A verb's payload with every line break in its strings turned into a space.
///
/// RFC 2812 §2.3 forbids CR and LF in a parameter, and every string here ends up on one
/// IRC line: a reason or a topic pasted from a note would either be split into a second
/// command upstream or refused. One place, because the payload is the only road out.
fn one_line(value: Value) -> Value {
    match value {
        Value::String(text) => Value::String(flatten(&text)),
        Value::Array(items) => Value::Array(items.into_iter().map(one_line).collect()),
        Value::Object(map) => Value::Object(
            map.into_iter()
                .map(|(key, value)| (key, one_line(value)))
                .collect(),
        ),
        other => other,
    }
}

/// One line out of text that may hold more than one.
fn flatten(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut space = false;
    for character in text.chars() {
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

/// A channel carries a marker upstream.
///
/// The markers are the **network's** (`CHANTYPES`, RFC 2812 §2.3.1 allows `#&+!`), and the
/// 005 table is already on the client: a hardcoded `#`/`&` refused `/join +chan` locally
/// with a sentence that contradicted the server's own advertisement. The whole wide set is
/// the answer while no network has spoken — the same fallback `ui/src/isupport.ts` and
/// `boot_fold::CHANNEL_SIGILS` use, because a `+canale` is a channel before any 005 lands.
fn is_channel(name: &str, chantypes: &[String]) -> bool {
    let wide = ['#', '&', '+', '!'];
    match name.chars().next() {
        Some(first) if chantypes.is_empty() => wide.contains(&first),
        Some(first) => chantypes.iter().any(|sigil| sigil.starts_with(first)),
        None => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tazzina_core::command;

    /// The composer's own window: a channel, one network, an account.
    fn at() -> Context {
        Context {
            network: Some(1),
            channel: "#tazzina".into(),
            nick: "tazzina".into(),
            chantypes: vec!["#".into(), "&".into()],
        }
    }

    fn in_channel(channel: &str) -> Context {
        Context {
            channel: channel.into(),
            ..at()
        }
    }

    fn offline() -> Context {
        Context {
            network: None,
            ..at()
        }
    }

    /// The door's answer for one line, which is what the webview reads.
    fn answer(line: &str, context: &Context) -> Value {
        parse(line, context).json()
    }

    fn code(value: &Value) -> &str {
        value["code"].as_str().expect("a notice carries its catalogue code")
    }

    #[test]
    fn a_bare_nick_becomes_a_mask_and_a_real_one_is_left_alone() {
        assert_eq!(mask_of("Pippo"), "Pippo!*@*");
        assert_eq!(mask_of("*!*@evil.example"), "*!*@evil.example");
        assert_eq!(mask_of("Pippo!~pippo@host"), "Pippo!~pippo@host");
        // A wildcard anywhere is a mask the reader built, not a nick.
        assert_eq!(mask_of("pi?po"), "pi?po");
    }

    #[test]
    fn text_goes_through_untouched_including_a_slash_that_is_not_a_command() {
        assert_eq!(answer("ciao a tutti", &at()), json!({"kind": "text", "body": "ciao a tutti"}));
        // The line is trimmed once, and a slash inside a word is not a command.
        assert_eq!(answer("  e/e  ", &at()), json!({"kind": "text", "body": "e/e"}));
    }

    #[test]
    fn a_grant_names_its_nicks_and_defaults_to_you() {
        assert_eq!(
            answer("/op pippo pluto", &at()),
            json!({
                "kind": "verb",
                "event": "op",
                "payload": {"channel": "#tazzina", "nicks": ["pippo", "pluto"]},
            })
        );
        // No nick means you: asking for your own nick is the same verb.
        assert_eq!(
            answer("/devoice", &at()),
            json!({
                "kind": "verb",
                "event": "devoice",
                "payload": {"channel": "#tazzina", "nicks": ["tazzina"]},
            })
        );
    }

    #[test]
    fn a_conversation_opens_with_a_nick_message_and_all() {
        assert_eq!(answer("/query pippo", &at()), json!({"kind": "query", "nick": "pippo"}));
        // `/msg` is the same window with the first thing to say already in hand,
        // and the spaces of the sentence are the sentence's.
        assert_eq!(
            answer("/msg pippo ciao   tu", &at()),
            json!({"kind": "query", "nick": "pippo", "body": "ciao   tu"})
        );
        // Neither command needs a channel, so neither needs a network either.
        assert_eq!(answer("/query pippo", &offline()), json!({"kind": "query", "nick": "pippo"}));
        assert_eq!(code(&answer("/query", &at())), "needNick");
    }

    #[test]
    fn a_person_is_asked_about_without_a_channel_or_a_privilege() {
        assert_eq!(
            answer("/whois pippo", &at()),
            json!({"kind": "verb", "event": "whois", "payload": {"nick": "pippo"}})
        );
        // `/who` is the roster's question (below); `/whois` is the person's, and
        // it is the only way to ask it. No channel travels: the answer lands in
        // the window the question was asked from, and the same line means the
        // same thing in a conversation.
        assert_eq!(
            answer("/whois pippo", &in_channel("pippo")),
            json!({"kind": "verb", "event": "whois", "payload": {"nick": "pippo"}})
        );
        assert_eq!(code(&answer("/whois", &at())), "needNick");
    }

    #[test]
    fn a_rejoin_is_the_window_it_is_typed_in_and_can_say_the_key_again() {
        assert_eq!(answer("/rejoin", &at()), json!({"kind": "rejoin"}));
        // A PART takes the channel off autojoin with its key, so a `+k` channel
        // needs it said again — the one argument this command takes.
        assert_eq!(answer("/rejoin parola", &at()), json!({"kind": "rejoin", "key": "parola"}));
    }

    #[test]
    fn a_conversation_closes_by_name_or_by_being_the_one_you_are_in() {
        // In a DM window the composer's "channel" is the peer's nick, so the
        // bare word is enough — and the row that goes away is the server's.
        assert_eq!(
            answer("/close", &in_channel("pippo")),
            json!({"kind": "close", "nick": "pippo"})
        );
        assert_eq!(answer("/close pluto", &at()), json!({"kind": "close", "nick": "pluto"}));
    }

    #[test]
    fn who_names_the_window_and_lusers_names_how_big_the_network_is() {
        // `/who` is a set's question: the channel you type in is the default
        // target, and the field keeps the wire's name even for a mask.
        assert_eq!(
            answer("/who", &at()),
            json!({"kind": "verb", "event": "who", "payload": {"channel": "#tazzina"}})
        );
        assert_eq!(
            answer("/who *!*@host.example", &at()),
            json!({
                "kind": "verb",
                "event": "who",
                "payload": {"channel": "*!*@host.example"},
            })
        );
        // `/lusers` alone is the whole request; the optional mask and server go
        // on positionally.
        assert_eq!(
            answer("/lusers", &at()),
            json!({"kind": "verb", "event": "lusers", "payload": {}})
        );
        assert_eq!(
            answer("/lusers *", &at()),
            json!({"kind": "verb", "event": "lusers", "payload": {"mask": "*"}})
        );
        assert_eq!(
            answer("/lusers * irc.example", &at()),
            json!({
                "kind": "verb",
                "event": "lusers",
                "payload": {"mask": "*", "server": "irc.example"},
            })
        );
        // `/recover` is the whole ask: one network, no arguments, and the
        // sequence that follows arrives as rows on the user topic.
        assert_eq!(
            answer("/recover", &at()),
            json!({"kind": "verb", "event": "recover", "payload": {}})
        );
    }

    #[test]
    fn a_whowas_asks_who_a_nick_was_and_a_banlist_what_a_channel_refuses() {
        // `whowas` is a person's question with one field fewer than `whois`.
        assert_eq!(
            answer("/whowas pippo", &at()),
            json!({"kind": "verb", "event": "whowas", "payload": {"nick": "pippo"}})
        );
        assert_eq!(code(&answer("/whowas", &at())), "needNick");
        // The list is the window you are typing in; no channel argument exists.
        assert_eq!(
            answer("/banlist", &at()),
            json!({"kind": "verb", "event": "banlist", "payload": {"channel": "#tazzina"}})
        );
        // An optional letter asks for another type-A list, and is passed on as
        // is: whether the network publishes it is the server's answer.
        assert_eq!(
            answer("/banlist e", &at()),
            json!({
                "kind": "verb",
                "event": "banlist",
                "payload": {"channel": "#tazzina", "mode": "e"},
            })
        );
    }

    #[test]
    fn the_member_list_is_a_row_this_client_draws() {
        // No verb: the roster is already here, and no network is needed to print
        // it.
        assert_eq!(answer("/names", &at()), json!({"kind": "names"}));
        assert_eq!(answer("/names", &offline()), json!({"kind": "names"}));
    }

    #[test]
    fn list_is_not_this_protocol_and_the_answer_says_so() {
        // The catalogue's `commands.noList` is the sentence; this file owes the
        // code, because a list the client invented would be a worse answer than
        // a sentence that says where channels come from.
        assert_eq!(code(&answer("/list", &at())), "noList");
    }

    #[test]
    fn a_notice_is_addressed_to_a_channel_or_a_nick_the_way_irc_spells_it() {
        assert_eq!(
            answer("/notice #tazzina ciao a tutti", &at()),
            json!({"kind": "notify", "target": "#tazzina", "body": "ciao a tutti"})
        );
        assert_eq!(
            answer("/notice pippo guarda qui", &at()),
            json!({"kind": "notify", "target": "pippo", "body": "guarda qui"})
        );
        assert_eq!(code(&answer("/notice", &at())), "needNotice");
        // A target without text is not a notice, and neither is text without one.
        assert_eq!(code(&answer("/notice pippo", &at())), "needNotice");
    }

    #[test]
    fn a_kick_reason_keeps_its_spaces() {
        assert_eq!(
            answer("/kick pippo basta   così", &at()),
            json!({
                "kind": "verb",
                "event": "kick",
                "payload": {"channel": "#tazzina", "nick": "pippo", "reason": "basta   così"},
            })
        );
        // No reason is an empty one, not a missing field: the wire carries it.
        assert_eq!(
            answer("/kick pippo", &at()),
            json!({
                "kind": "verb",
                "event": "kick",
                "payload": {"channel": "#tazzina", "nick": "pippo", "reason": ""},
            })
        );
    }

    #[test]
    fn an_invite_names_a_nick_and_defaults_to_the_window() {
        // RFC 2812 says `INVITE nick #chan`; the payload names them the other way
        // round, which is why the two are read out of the argument list.
        assert_eq!(
            answer("/invite alice", &at()),
            json!({
                "kind": "verb",
                "event": "invite",
                "payload": {"channel": "#tazzina", "nick": "alice"},
            })
        );
        assert_eq!(
            answer("/invite alice #altro", &at()),
            json!({
                "kind": "verb",
                "event": "invite",
                "payload": {"channel": "#altro", "nick": "alice"},
            })
        );
        // The second word is a channel by the network's markers, not by a `#`: on a
        // network that publishes `+` as one, a literal sigil sent the invitation into
        // the window the reader was typing in and threw the name away.
        let mut network = at();
        network.chantypes = vec!["#".into(), "&".into(), "+".into()];
        assert_eq!(
            answer("/invite alice +altro", &network),
            json!({
                "kind": "verb",
                "event": "invite",
                "payload": {"channel": "+altro", "nick": "alice"},
            })
        );
        // And a word that is not a channel is not one, even when it starts like a nick.
        assert_eq!(
            answer("/invite alice pippo", &at())["payload"]["channel"],
            json!("#tazzina")
        );
    }

    #[test]
    fn an_invite_without_a_nick_or_into_a_conversation_says_what_is_missing() {
        assert_eq!(code(&answer("/invite", &at())), "needNick");
        assert_eq!(code(&answer("/invite alice", &in_channel(""))), "needChannel");
        // A DM is not a channel: there is nothing here to invite anybody into, and
        // sending the peer's nick as a channel asks the server about a channel that
        // does not exist.
        assert_eq!(code(&answer("/invite alice", &in_channel("pippo"))), "needChannel");
        // A `+` window before its network's 005: the wide set is the fallback on both
        // sides, so this is an invitation into `+altro` and not a refusal.
        let mut early = in_channel("+altro");
        early.chantypes = vec![];
        assert_eq!(
            answer("/invite alice", &early)["payload"]["channel"],
            json!("+altro")
        );
    }

    #[test]
    fn the_rest_of_an_invite_is_not_a_reason() {
        // `/invite alice per favore` is not a request with a message: the verb
        // takes a nick and a channel, and a third word is not sent.
        assert_eq!(
            answer("/invite alice per favore", &at()),
            json!({
                "kind": "verb",
                "event": "invite",
                "payload": {"channel": "#tazzina", "nick": "alice"},
            })
        );
    }

    #[test]
    fn a_bare_ban_asks_for_the_list_because_that_is_where_the_masks_are() {
        // The join between the two halves of the `ban` row: the mask an `/unban`
        // needs is readable from the list, so an argument-less ban asks.
        assert_eq!(
            answer("/ban", &at()),
            json!({"kind": "verb", "event": "banlist", "payload": {"channel": "#tazzina"}})
        );
        // A conversation has no ban list: it says so instead of asking, and the
        // sentence names the window rather than a missing word.
        assert_eq!(code(&answer("/ban", &in_channel("pippo"))), "notChannel");
    }

    #[test]
    fn a_close_needs_a_conversation_unless_it_names_one() {
        // Bare `/close` means «this window», and «this window» is a conversation only
        // in a conversation: in a channel the word became a nick, the server answered
        // `user_not_found`, and the shell released the channel's topic on its way to
        // marking the window closed (§5.100).
        for window in ["#tazzina", "$server"] {
            let answer = answer("/close", &in_channel(window));
            assert_eq!(code(&answer), "notConversation", "/close in {window}");
            assert_eq!(answer["params"]["window"], json!(window));
        }
        // A conversation closes as it always did, and a channel can still close the
        // conversation it names.
        assert_eq!(answer("/close", &in_channel("pippo"))["kind"], json!("close"));
        assert_eq!(answer("/close pippo", &in_channel("pippo"))["nick"], json!("pippo"));
        assert_eq!(answer("/close pippo", &at())["nick"], json!("pippo"));
    }

    #[test]
    fn a_channel_verb_typed_in_a_conversation_names_the_window() {
        // The composer's `channel` is the window's own name, and in a conversation
        // that name is the peer's nick: `/ban masquerade` used to send it as a
        // channel, so the server answered `invalid_channel` about a window the
        // reader never named. One rule for every verb that acts on a channel.
        let dm = in_channel("pippo");
        for line in [
            "/op",
            "/voice pippo",
            "/kick pippo",
            "/ban *!*@evil.example",
            "/unban *!*@evil.example",
            "/topic benvenuti",
            "/banlist",
        ] {
            let answer = answer(line, &dm);
            assert_eq!(code(&answer), "notChannel", "`{line}` in a conversation");
            assert_eq!(answer["params"]["channel"], json!("pippo"), "`{line}` names the window");
        }
        // `/part` and `/rejoin` in a conversation: the DELETE goes to
        // `/channels/<peer's nick>`, grappa answers the same `202` it answers for a
        // channel it never had, and the shell threw the conversation away on it.
        assert_eq!(code(&answer("/part", &dm)), "notChannel");
        assert_eq!(code(&answer("/rejoin", &dm)), "notChannel");
        assert_eq!(answer("/part", &at())["kind"], json!("part"));
        // `/names` is a row this client draws, not a verb — but the row is the
        // *channel's* roster, and the composer used to send the peer's nick as
        // the channel to ask about.
        assert_eq!(code(&answer("/names", &dm)), "notChannel");
        assert_eq!(answer("/names", &at())["kind"], json!("names"));
        // The verbs that are about a person, not a channel, are untouched: a
        // conversation is where they belong.
        assert_eq!(answer("/whois pippo", &dm)["event"], json!("whois"));
        assert_eq!(answer("/msg pippo ciao", &dm)["kind"], json!("query"));
        // ...and in a channel the same words still leave as verbs.
        assert_eq!(answer("/ban *!*@evil.example", &at())["event"], json!("ban"));
    }

    #[test]
    fn ban_and_unban_expand_a_bare_nick() {
        assert_eq!(
            answer("/ban pippo", &at()),
            json!({
                "kind": "verb",
                "event": "ban",
                "payload": {"channel": "#tazzina", "mask": "pippo!*@*"},
            })
        );
        assert_eq!(
            answer("/unban *!*@evil.example", &at()),
            json!({
                "kind": "verb",
                "event": "unban",
                "payload": {"channel": "#tazzina", "mask": "*!*@evil.example"},
            })
        );
        assert_eq!(code(&answer("/unban", &at())), "needMask");
    }

    #[test]
    fn a_mode_goes_to_the_window_and_in_a_conversation_the_window_is_the_nick() {
        // `/mode` never takes a target of its own: it targets the window it is
        // typed in. In a conversation that window is the peer's nick, which is
        // the form the wire takes for a nick target.
        assert_eq!(
            answer("/mode +i", &in_channel("pippo")),
            json!({
                "kind": "verb",
                "event": "mode",
                "payload": {"target": "pippo", "modes": "+i", "params": []},
            })
        );
    }

    #[test]
    fn a_mode_carries_its_parameters() {
        assert_eq!(
            answer("/mode +o pippo", &at()),
            json!({
                "kind": "verb",
                "event": "mode",
                "payload": {"target": "#tazzina", "modes": "+o", "params": ["pippo"]},
            })
        );
        assert_eq!(code(&answer("/mode", &at())), "needMode");
    }

    /// RFC 2812 §2.3 forbids a line break in a parameter: a topic or a reason pasted from a
    /// note is one line by the time it reaches the wire.
    #[test]
    fn a_pasted_line_break_becomes_the_space_it_stood_for() {
        let parsed = answer("/topic benvenuti\na tutti\r\n  ci si vede", &at());
        assert_eq!(parsed["payload"]["text"], json!("benvenuti a tutti ci si vede"));
        let parsed = answer("/kick pippo :basta\ncosì", &at());
        assert_eq!(parsed["payload"]["reason"], json!("basta così"));
    }

    /// The markers are the network's own `CHANTYPES`: a network that advertises `+` has
    /// channels this client must not refuse with «ci vuole il #».
    #[test]
    fn a_channel_is_a_channel_by_the_networks_own_markers() {
        let wide = at();
        let mut narrow = at();
        narrow.chantypes = vec!["#".into(), "+".into()];
        assert_eq!(
            answer("/join #altro", &wide),
            answer("/join #altro", &narrow),
            "a `#` channel is a channel on both"
        );
        assert_eq!(code(&answer("/join +altro", &wide)), "notChannel");
        assert_eq!(
            answer("/join +altro", &narrow),
            json!({ "kind": "join", "channel": "+altro" }),
            "the network said `+` is a channel marker"
        );
    }

    /// `:` is the RFC's marker for «the rest of this line is one parameter», and it is how
    /// the same sentence is typed elsewhere: it marks the parameter, it is not part of it.
    #[test]
    fn a_leading_colon_is_the_wire_marker_and_not_part_of_the_sentence() {
        assert_eq!(
            answer("/topic :benvenuti a tutti", &at()),
            json!({
                "kind": "verb",
                "event": "topic",
                "payload": {"channel": "#tazzina", "text": "benvenuti a tutti"},
            })
        );
        assert_eq!(
            answer("/kick pippo :basta così", &at()),
            json!({
                "kind": "verb",
                "event": "kick",
                "payload": {"channel": "#tazzina", "nick": "pippo", "reason": "basta così"},
            })
        );
    }

    #[test]
    fn a_topic_keeps_its_spaces_and_an_empty_tail_clears_it() {
        assert_eq!(
            answer("/topic benvenuti a tutti", &at()),
            json!({
                "kind": "verb",
                "event": "topic",
                "payload": {"channel": "#tazzina", "text": "benvenuti a tutti"},
            })
        );
        // An empty tail clears it: an empty trailing on the wire, not a message.
        assert_eq!(
            answer("/topic", &at()),
            json!({
                "kind": "verb",
                "event": "topic",
                "payload": {"channel": "#tazzina", "text": null},
            })
        );
    }

    #[test]
    fn raw_me_oper_and_help_are_answered_instead_of_sent() {
        for (line, expected) in [
            ("/raw JOIN #x", "raw"),
            ("/me saluta", "me"),
            ("/oper admin s3cret", "oper"),
            ("/help", "help"),
        ] {
            assert_eq!(code(&answer(line, &at())), expected, "{line}");
        }
        // The unknown word keeps itself in the sentence.
        let unknown = answer("/ns identify x", &at());
        assert_eq!(code(&unknown), "unknown");
        assert_eq!(unknown["params"]["word"], json!("ns"));
    }

    #[test]
    fn what_is_missing_is_said_instead_of_sending_a_verb_without_it() {
        assert_eq!(code(&answer("/kick", &at())), "needNick");
        // `/ban` is the exception and it is not a hole: with no mask it asks for
        // the list, which is a verb that wants no argument.
        assert_eq!(code(&answer("/unban", &at())), "needMask");
        // `/oper` is a notice on purpose: the composer's history survives a
        // reload, and a password in it would outlive the session.
        assert_eq!(code(&answer("/oper admin s3cret", &at())), "oper");
        assert_eq!(code(&answer("/mode", &at())), "needMode");
        assert_eq!(code(&answer("/umode", &at())), "needModes");
        assert_eq!(code(&answer("/away", &at())), "needAway");
        // A bare slash is an empty command, not an unknown one.
        assert_eq!(code(&answer("/", &at())), "empty");
    }

    #[test]
    fn a_verb_with_no_network_id_mapped_does_not_leave() {
        for line in ["/op pippo", "/who", "/info", "/banlist", "/topic ciao"] {
            let parsed = answer(line, &offline());
            assert_eq!(code(&parsed), "noNetwork", "{line}");
            // The sentence names the word that did not leave.
            assert!(parsed["params"]["word"].is_string(), "{line}");
        }
        // The words that are about a window or a person still answer: a join and
        // a whois name no network.
        assert_eq!(answer("/join #prova", &offline())["kind"], json!("join"));
    }

    #[test]
    fn the_command_is_case_insensitive_and_the_nick_is_not() {
        assert_eq!(
            answer("/OP Pippo", &at()),
            json!({
                "kind": "verb",
                "event": "op",
                "payload": {"channel": "#tazzina", "nicks": ["Pippo"]},
            })
        );
    }

    #[test]
    fn a_join_names_its_channel_and_its_key() {
        assert_eq!(answer("/join #prova", &at()), json!({"kind": "join", "channel": "#prova"}));
        assert_eq!(
            answer("/join #prova segreta", &at()),
            json!({"kind": "join", "channel": "#prova", "key": "segreta"})
        );
    }

    #[test]
    fn a_join_without_a_channel_marker_is_refused() {
        assert_eq!(code(&answer("/join", &at())), "needChannel");
        let named = answer("/join prova", &at());
        assert_eq!(code(&named), "notChannel");
        assert_eq!(named["params"]["channel"], json!("prova"));
    }

    #[test]
    fn a_part_is_the_window_you_are_typing_in_reason_and_all() {
        assert_eq!(answer("/part", &at()), json!({"kind": "part"}));
        assert_eq!(
            answer("/part vado a   dormire", &at()),
            json!({"kind": "part", "reason": "vado a   dormire"})
        );
    }

    #[test]
    fn a_declined_invitation_names_the_channel_you_were_invited_to() {
        assert_eq!(
            answer("/decline #altro", &at()),
            json!({"kind": "decline", "channel": "#altro"})
        );
        // This window unless the line names another, which is the usual case:
        // the invitation arrives in the network's window.
        assert_eq!(
            answer("/decline", &in_channel("#tazzina")),
            json!({"kind": "decline", "channel": "#tazzina"})
        );
        assert_eq!(code(&answer("/decline", &in_channel(""))), "needChannel");
    }

    #[test]
    fn the_two_bare_server_queries_take_nothing_at_all() {
        // No arguments, no positional framing: the payload is empty and the
        // server primes its own accumulator.
        assert_eq!(answer("/info", &at()), json!({"kind": "verb", "event": "info", "payload": {}}));
        assert_eq!(
            answer("/version", &at()),
            json!({"kind": "verb", "event": "version", "payload": {}})
        );
        // Arguments the verb does not take are not sent to earn a refusal.
        assert_eq!(
            answer("/info #tazzina", &at()),
            json!({"kind": "verb", "event": "info", "payload": {}})
        );
    }

    #[test]
    fn the_two_server_queries_name_an_optional_target() {
        assert_eq!(answer("/motd", &at()), json!({"kind": "verb", "event": "motd", "payload": {}}));
        assert_eq!(
            answer("/motd irc.example", &at()),
            json!({
                "kind": "verb",
                "event": "motd",
                "payload": {"target": "irc.example"},
            })
        );
        assert_eq!(
            answer("/admin", &at()),
            json!({"kind": "verb", "event": "admin", "payload": {}})
        );
        assert_eq!(
            answer("/admin irc.example", &at()),
            json!({
                "kind": "verb",
                "event": "admin",
                "payload": {"target": "irc.example"},
            })
        );
    }

    #[test]
    fn links_asks_for_the_whole_mesh_or_the_servers_a_mask_names() {
        assert_eq!(
            answer("/links", &at()),
            json!({"kind": "verb", "event": "links", "payload": {}})
        );
        assert_eq!(
            answer("/links irc.example", &at()),
            json!({"kind": "verb", "event": "links", "payload": {"mask": "irc.example"}})
        );
    }

    #[test]
    fn away_needs_a_reason_and_back_has_no_payload_at_all() {
        // The wire wants the reason present when setting away; a bare `/away` is
        // a sentence here rather than a refusal from the server.
        assert_eq!(code(&answer("/away", &at())), "needAway");
        let away = answer("/away pranzo veloce", &at());
        assert_eq!(
            away,
            json!({"kind": "verb", "event": "away", "payload": {"reason": "pranzo veloce"}})
        );
        // The slug the away payload also carries is the window's network, and the
        // verb door is what knows it: this file adds no key of its own.
        assert!(away["payload"].get("slug").is_none());
        // Back is the same verb with nothing in it.
        assert_eq!(answer("/back", &at()), json!({"kind": "verb", "event": "away", "payload": {}}));
    }

    /// The vocabulary and the parser are one fact here — the table — so there is
    /// nothing to reconcile between Tab and Enter. What still has to be proven is
    /// that every word Tab offers is answered with something, and that the six
    /// grants are the six `Grant` spells.
    #[test]
    fn the_vocabulary_and_the_parser_are_one_list() {
        let words = commands();
        assert!(words.len() > 10, "the vocabulary is a list, not a sample");
        let mut unique = words.clone();
        unique.sort_unstable();
        unique.dedup();
        assert_eq!(unique.len(), words.len(), "a word listed twice: {words:?}");

        for word in &words {
            let parsed = answer(&format!("/{word}"), &offline());
            // A notice, a verb refused for the missing network, or a window
            // command: anything but «comando sconosciuto».
            assert_ne!(parsed["code"], json!("unknown"), "`/{word}` is in the list and unknown");
        }
        // `/help` and the words answered in words are in the list too: a reader
        // who types one gets the sentence, not «comando sconosciuto».
        for word in ["list", "help", "raw", "oper", "me"] {
            assert!(words.contains(&word), "`{word}` answers, so Tab offers it");
        }

        assert_eq!(grants(), vec!["op", "deop", "halfop", "dehalfop", "voice", "devoice"]);
        for word in grants() {
            assert_eq!(
                Grant::from_word(word).map(Grant::as_str),
                Some(word),
                "`{word}` is a grant word the wire also spells"
            );
        }
    }

    /// The one fact that crosses the crate's border: every verb this parser can
    /// put on the socket is a control line the relay accepts, payload and all.
    ///
    /// It is asked of `tazzina_core::command::from_json`, which is the decoder
    /// both shells run, and it is asked of the **payload this parser builds** —
    /// a word the decoder knows but a shape it refuses would leave as nothing.
    #[test]
    fn every_verb_the_composer_builds_is_one_the_relay_accepts() {
        // Every word, with the argument each one cannot do without, so the
        // classifier reaches the verb instead of stopping at `needNick`.
        let arguments = |word: &str| match word {
            "op" | "deop" | "halfop" | "dehalfop" | "voice" | "devoice" => " pippo",
            "invite" => " alice",
            "ban" | "unban" => " pippo",
            "kick" => " pippo",
            "mode" | "umode" => " +o",
            "topic" => " ciao",
            "whois" | "whowas" => " pippo",
            "banlist" => " e",
            "lusers" => " *",
            "away" => " pranzo",
            "links" => " irc.example",
            "motd" | "admin" => " irc.example",
            _ => "",
        };

        let mut asked = 0;
        for word in commands() {
            let line = format!("/{word}{}", arguments(word));
            let parsed = answer(&line, &at());
            if parsed["kind"] != json!("verb") {
                continue;
            }
            asked += 1;
            let event = parsed["event"].as_str().expect("a verb names its event");
            // `invite` was the one word this survey had to skip: the relay's
            // vocabulary did not name it, so a `/invite` from the composer was
            // answered «verb non valido» and nothing else. The canary fired and
            // the hole is closed — every word here now builds a real command.
            assert!(
                composer_line(&parsed).is_some(),
                "`{line}` builds a `{event}` the relay refuses"
            );
        }
        assert!(asked > 15, "the verb survey walked {asked} words, not the vocabulary");
    }

    /// The transport's entry point, spelled the way both shells call the rest:
    /// one JSON in, one JSON out. A missing key is an empty window, not a panic:
    /// the answer then says what is missing, in the reader's language.
    #[test]
    fn the_door_reads_the_four_keys_a_transport_has_in_hand() {
        assert_eq!(
            parse_json(&json!({
                "line": "/op pippo",
                "network": 1,
                "channel": "#tazzina",
                "nick": "tazzina",
            })),
            json!({
                "kind": "verb",
                "event": "op",
                "payload": {"channel": "#tazzina", "nicks": ["pippo"]},
            })
        );
        // The same line with no keys at all: no network, no window, no nick.
        // Nothing is sent, and the sentence that says why is the answer.
        let bare = parse_json(&json!({"line": "/op pippo"}));
        assert_eq!(code(&bare), "noNetwork");
        // No `line` key at all is an empty line, which is a text body of
        // nothing: a caller that sends nothing is the caller's guard, and a
        // sentence here would be this crate guessing at a mistake.
        assert_eq!(parse_json(&json!({})), json!({"kind": "text", "body": ""}));
    }

    /// The control line a shell receives for a parsed verb: the shape
    /// `grammar` in `src-tauri` and the dev relay both read, with the window's
    /// slug beside the id (the `away` payload is keyed by it).
    fn composer_line(parsed: &Value) -> Option<command::Command> {
        let mut payload = parsed["payload"].clone();
        payload["slug"] = json!("azzurra");
        command::from_json(&json!({
            "type": "verb",
            "event": parsed["event"],
            "network": 1,
            "payload": payload,
        }))
    }
}
