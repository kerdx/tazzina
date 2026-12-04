//! The IRC verbs — what a human types as `/op`, `/kick`, `/ban` — spelled the
//! way grappa's `GrappaChannel` accepts them.
//!
//! Read off `lib/grappa_web/channels/grappa_channel.ex` (protocol 68), not
//! guessed:
//!
//! - each verb is a **push on the user topic**, fire-and-forget, answered with
//!   `{:reply, :ok}` or `{:reply, {:error, %{error: "<token>"}}}`;
//! - `network_id` is an **integer** here, while every REST path carries the
//!   network's `slug`. One network, two keys: `Boot` carries both, and this
//!   module takes the id;
//! - the **effect is never in the reply**. The reply says "accepted", the ircd
//!   answers later as an event on the channel topic (`:mode`, `:kick`, `:part`,
//!   or a `$server` `:notice` row when it refuses). A client that reads only the
//!   reply cannot tell whether anything happened upstream.
//!
//! There is no `halfop` verb upstream: half-op is `MODE #chan +h <nicks>`, so
//! that is the frame [`Grant::Halfop`] builds — the same request, spelled with
//! the verb grappa does have, instead of inventing one it does not.

use serde_json::{json, Value};

use crate::phoenix::Frame;

/// A channel status change: the six things `/op` and friends do.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Grant {
    Op,
    Deop,
    Halfop,
    Dehalfop,
    Voice,
    Devoice,
}

impl Grant {
    /// The spelling a human types, and what the CLI parses.
    pub fn as_str(self) -> &'static str {
        match self {
            Grant::Op => "op",
            Grant::Deop => "deop",
            Grant::Halfop => "halfop",
            Grant::Dehalfop => "dehalfop",
            Grant::Voice => "voice",
            Grant::Devoice => "devoice",
        }
    }

    pub fn from_word(word: &str) -> Option<Self> {
        match word.trim().to_ascii_lowercase().as_str() {
            "op" => Some(Grant::Op),
            "deop" => Some(Grant::Deop),
            "halfop" | "hop" => Some(Grant::Halfop),
            "dehalfop" | "dehop" => Some(Grant::Dehalfop),
            "voice" => Some(Grant::Voice),
            "devoice" => Some(Grant::Devoice),
            _ => None,
        }
    }

    /// The four that grappa names itself. `None` means "this one is a MODE".
    fn native_event(self) -> Option<&'static str> {
        match self {
            Grant::Op => Some("op"),
            Grant::Deop => Some("deop"),
            Grant::Voice => Some("voice"),
            Grant::Devoice => Some("devoice"),
            Grant::Halfop | Grant::Dehalfop => None,
        }
    }

    /// The MODE letters for the two that are not native verbs.
    pub fn mode_letters(self) -> Option<&'static str> {
        match self {
            Grant::Halfop => Some("+h"),
            Grant::Dehalfop => Some("-h"),
            _ => None,
        }
    }
}

/// One inbound WS verb. Every variant carries the integer network id, because
/// that is what the payload demands.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Command {
    Grant {
        network: i64,
        channel: String,
        grant: Grant,
        nicks: Vec<String>,
    },
    Kick {
        network: i64,
        channel: String,
        nick: String,
        reason: String,
    },
    Ban {
        network: i64,
        channel: String,
        mask: String,
    },
    Unban {
        network: i64,
        channel: String,
        mask: String,
    },
    /// The general form, which is also how an unknown channel mode is set.
    Mode {
        network: i64,
        target: String,
        modes: String,
        params: Vec<String>,
    },
    /// `text: None` clears the topic with an empty trailing, the irssi
    /// convention (`/topic -delete`) that grappa's `topic_clear` documents.
    Topic {
        network: i64,
        channel: String,
        text: Option<String>,
    },
    Invite {
        network: i64,
        channel: String,
        nick: String,
    },
    /// `/WHOIS nick` — an answer, not an effect: it comes back as one
    /// `whois_bundle` event on the user topic, which is why the payload carries
    /// no channel and no source window.
    Whois { network: i64, nick: String },
    /// `whowas`: the same question about a nick that is gone. One field fewer
    /// than `whois` — no `server`, no `source` (`do_handle_in("whowas", …)`).
    Whowas { network: i64, nick: String },
    /// `banlist`: one of the channel's type-A list modes. `mode` is the letter
    /// and it is OPTIONAL (#1251): absent means `b`, the list every ircd has and
    /// what a client that never heard of the field asks for.
    Banlist {
        network: i64,
        channel: String,
        mode: Option<String>,
    },
    /// `open_query_window`: ask the server to hold a DM window. Not an IRC
    /// verb at all — `Grappa.QueryWindows` keeps the row, so the window
    /// outlives the client that drew it and comes back in every other client's
    /// `query_windows_list`. `target_nick`, not `nick`: the server's spelling.
    OpenQuery { network: i64, nick: String },
    /// `who`: an answer like `whois`, but about a **set** — a channel's roster
    /// or everyone matching a nick/host mask. The wire keeps the key `channel`
    /// even when the value is a mask: `do_handle_in("who", %{"channel" => …})`
    /// validates it as `:who_target` (#221/#540) and cic has always spelled it
    /// that way, so the odd name is the protocol's, not a mistake here.
    Who { network: i64, target: String },
    /// `names`: the channel's roster, asked for. `do_handle_in("names", %{…})`
    /// runs NAMES upstream and the 353/366 burst drains into **one** ephemeral
    /// `names_reply` on the user topic — the same `member/1` rows as
    /// `members_seeded`, so the answer corrects the ledger instead of adding a
    /// second opinion to it.
    Names { network: i64, channel: String },
    /// `lusers`: the network's own tally, twelve integers wide. `mask` and
    /// `server` are the optional positional arguments of `/LUSERS <mask>
    /// [<server>]`; the server refuses a server with no mask — a positional
    /// framing it cannot guess — so one without the other is dropped here.
    Lusers {
        network: i64,
        mask: Option<String>,
        server: Option<String>,
    },
    /// `umode`: the reader's **own** modes — the server turns it into
    /// `MODE own_nick +i` (`do_handle_in("umode", …)`). Not a channel and not a
    /// window: the answer is `umode_changed` on the user topic, so a client that
    /// wants to know what it set asks nothing and waits.
    Umode { network: i64, modes: String },
    /// `close_query_window`: the other half of [`Command::OpenQuery`]. The
    /// server drops its row, so the conversation stops coming back in every
    /// client's `query_windows_list` — a window drawn only here would return.
    CloseQuery { network: i64, nick: String },
    /// The escape hatch: one line of IRC, handed to the server verbatim.
    Raw { network: i64, line: String },
    /// `info`: the bare RFC INFO query, no arguments at all. The answer is one
    /// ephemeral `server_reply` with `source: "info"` — not scrollback, which is
    /// why the connect-time text of the same name is a different thing.
    Info { network: i64 },
    /// `version`: RFC VERSION, same family and same answer shape as
    /// [`Command::Info`], with `source: "version"`.
    Version { network: i64 },
    /// `motd`: RFC MOTD, and the one of this family with an OPTIONAL target
    /// server (`/MOTD <server>`). Absent means the current server; present is
    /// validated upstream as a single wire token, so an injection-shaped target
    /// dies there rather than in a line the client composed.
    Motd {
        network: i64,
        target: Option<String>,
    },
    /// `admin`: RFC ADMIN, with the same optional target as [`Command::Motd`]
    /// (bahamut hands both to the same `hunt_server`). Worth knowing before it
    /// is ever a button: upstream ADMIN is a spy-level command, so the opers of
    /// the target server see who asked.
    Admin {
        network: i64,
        target: Option<String>,
    },
    /// `links`: the network's own mesh (RFC LINKS), with an OPTIONAL server-name
    /// mask. Read-only, and the answer is one ephemeral `links_bundle`; a
    /// restricted or oper-only network answers an empty bundle rather than an
    /// error, because hiding the topology is a legitimate answer.
    Links { network: i64, mask: Option<String> },
    /// `away`: explicit away, set with a reason and unset again. Alone among the
    /// verbs, the **wire** names the network by slug (`%{"network" => slug}`),
    /// which is why the slug is carried beside the id this crate routes by. The
    /// answer is `away_confirmed {network, state}` — not a numeric reply, so a
    /// client that says «sei assente» is saying what the server said.
    Away {
        network: i64,
        slug: String,
        reason: Option<String>,
    },
    /// `visibility` — this client's foreground state, `{visible: bool}`. The one
    /// verb in this list with **no network**: it is about the socket's own tab,
    /// not about a connection, and it rides the user topic
    /// (`grappa_channel.ex`'s `visibility` clause answers `{:ok, %{}}` and
    /// refuses a non-boolean with `invalid_payload`). The server keeps it per
    /// transport, gates push on it, and debounces auto-away from it.
    Visibility { visible: bool },
    /// `client_closing` — the pagehide hint. It answers nothing at all
    /// (`{:noreply, socket}`), and its whole job is to let the server fire
    /// `:ws_all_hidden` now instead of after its 30 s debounce.
    ClientClosing,
    /// `recover` — «recover my identity» (#581): `{network_id}` and nothing
    /// else. It acks immediately and the multi-step outcome (IDENTIFY → `+r` →
    /// NICK → RECOVER/RELEASE → NICK) arrives as `recover_progress` rows and one
    /// terminal `recover_result` on the user topic. A visitor is refused
    /// `not_visitor`, a session with nothing to recover `nothing_to_recover`.
    Recover { network: i64 },
    /// `oper` — the ircd's own OPER: `{network_id, name, password}`, both halves
    /// a single wire token (`Identifier.safe_oper_token?/1` refuses anything with
    /// whitespace or a CRLF/NUL, answered `invalid_line`). The verb only sends
    /// the line upstream; whether the O:line exists is the ircd's answer, and it
    /// arrives as a `$server` numeric like any other.
    Oper {
        network: i64,
        name: String,
        password: String,
    },
}

impl Command {
    /// The WS event name, exactly as `do_handle_in/3` spells it.
    pub fn event(&self) -> &'static str {
        match self {
            Command::Grant { grant, .. } => grant.native_event().unwrap_or("mode"),
            Command::Kick { .. } => "kick",
            Command::Ban { .. } => "ban",
            Command::Unban { .. } => "unban",
            Command::Mode { .. } => "mode",
            Command::Topic { text: Some(_), .. } => "topic_set",
            Command::Topic { text: None, .. } => "topic_clear",
            Command::Invite { .. } => "invite",
            Command::Whois { .. } => "whois",
            Command::Whowas { .. } => "whowas",
            Command::Banlist { .. } => "banlist",
            Command::OpenQuery { .. } => "open_query_window",
            Command::CloseQuery { .. } => "close_query_window",
            Command::Who { .. } => "who",
            Command::Names { .. } => "names",
            Command::Lusers { .. } => "lusers",
            Command::Umode { .. } => "umode",
            Command::Raw { .. } => "raw",
            Command::Info { .. } => "info",
            Command::Version { .. } => "version",
            Command::Motd { .. } => "motd",
            Command::Admin { .. } => "admin",
            Command::Links { .. } => "links",
            Command::Away { .. } => "away",
            Command::Visibility { .. } => "visibility",
            Command::ClientClosing => "client_closing",
            Command::Recover { .. } => "recover",
            Command::Oper { .. } => "oper",
        }
    }

    pub fn payload(&self) -> Value {
        match self {
            Command::Grant {
                network,
                channel,
                grant,
                nicks,
            } => match grant.mode_letters() {
                // Only `mode` takes a target plus a letter list; the others take
                // the channel and the nicks and build the MODE server-side.
                //
                // The letters are **one per nick**: an ircd pairs them in order,
                // so `+h a b` is a grant of `h` to `a` and a letter left with no
                // parameter — the refusal that replaced the grant of `b`.
                Some(letters) => json!({
                    "network_id": network,
                    "target": channel,
                    "modes": repeated(letters, nicks.len()),
                    "params": nicks,
                }),
                None => json!({
                    "network_id": network,
                    "channel": channel,
                    "nicks": nicks,
                }),
            },
            Command::Kick {
                network,
                channel,
                nick,
                reason,
            } => json!({
                "network_id": network,
                "channel": channel,
                "nick": nick,
                "reason": reason,
            }),
            Command::Ban {
                network,
                channel,
                mask,
            }
            | Command::Unban {
                network,
                channel,
                mask,
            } => json!({
                "network_id": network,
                "channel": channel,
                "mask": mask,
            }),
            Command::Mode {
                network,
                target,
                modes,
                params,
            } => json!({
                "network_id": network,
                "target": target,
                "modes": modes,
                "params": params,
            }),
            Command::Topic {
                network,
                channel,
                text,
            } => json!({
                "network_id": network,
                "channel": channel,
                "text": text.clone().unwrap_or_default(),
            }),
            Command::Whois { network, nick } => json!({
                "network_id": network,
                "nick": nick,
                // The other two fields the protocol asks for, with the values a
                // click in the member list means: ask this network's server, on
                // behalf of the person reading.
                "server": null,
                "source": "user",
            }),
            Command::Whowas { network, nick } => json!({
                "network_id": network,
                "nick": nick,
            }),
            Command::Umode { network, modes } => json!({
                "network_id": network,
                "modes": modes,
            }),
            Command::Banlist {
                network,
                channel,
                mode,
            } => {
                // The field is left out when no letter was asked for: the
                // server's own default is `b`, and a null would be a letter it
                // has to refuse (`unsupported_list_mode`).
                let mut payload = json!({ "network_id": network, "channel": channel });
                if let Some(letter) = mode {
                    payload["mode"] = json!(letter);
                }
                payload
            }
            Command::Invite {
                network,
                channel,
                nick,
            } => json!({
                "network_id": network,
                "channel": channel,
                "nick": nick,
            }),
            Command::OpenQuery { network, nick } => json!({
                "network_id": network,
                "target_nick": nick,
            }),
            // The same field as the open: one conversation, one name.
            Command::CloseQuery { network, nick } => json!({
                "network_id": network,
                "target_nick": nick,
            }),
            Command::Who { network, target } => json!({
                "network_id": network,
                // `channel`, even for a mask: the frame `pushWho` has always
                // built, and #221 kept the key on purpose.
                "channel": target,
            }),
            // The same key `who` spells its target with: `names` names a
            // channel the way the server's own `do_handle_in` reads it.
            Command::Names { network, channel } => json!({
                "network_id": network,
                "channel": channel,
            }),
            Command::Lusers {
                network,
                mask,
                server,
            } => {
                // No mask, no server: `LUSERS` alone is the whole request, and
                // an empty string would be a mask the ircd has to refuse.
                let mut payload = json!({ "network_id": network });
                if let Some(mask) = mask {
                    payload["mask"] = json!(mask);
                    if let Some(server) = server {
                        payload["server"] = json!(server);
                    }
                }
                payload
            }
            Command::Raw { network, line } => json!({
                "network_id": network,
                "line": line,
            }),
            // A bare query is `{network_id}` and nothing else: an empty `target`
            // would be a server the ircd has to refuse, so the key is absent
            // unless a target was named.
            Command::Info { network } | Command::Version { network } => {
                json!({ "network_id": network })
            }
            Command::Motd { network, target } | Command::Admin { network, target } => {
                let mut payload = json!({ "network_id": network });
                if let Some(target) = target {
                    payload["target"] = json!(target);
                }
                payload
            }
            // `links` spells the same optional field `mask`: it names a SERVER,
            // and the wire keeps the RFC name of the thing it filters on.
            Command::Links { network, mask } => {
                let mut payload = json!({ "network_id": network });
                if let Some(mask) = mask {
                    payload["mask"] = json!(mask);
                }
                payload
            }
            // The slug, not the id: this is the one verb whose payload names the
            // network the way a REST path does, and sending the id would be a
            // network the server never finds.
            Command::Away { slug, reason, .. } => match reason {
                Some(reason) => json!({ "action": "set", "network": slug, "reason": reason }),
                None => json!({ "action": "unset", "network": slug }),
            },
            // The only two payloads with no network between them.
            Command::Visibility { visible } => json!({ "visible": visible }),
            Command::ClientClosing => json!({}),
            // The shape the `recover` clause guards on: one integer, no args.
            Command::Recover { network } => json!({ "network_id": network }),
            Command::Oper {
                network,
                name,
                password,
            } => json!({ "network_id": network, "name": name, "password": password }),
        }
    }

    /// The network this command belongs to, for callers that route by it.
    ///
    /// `None` for the two verbs about the socket itself (`visibility`,
    /// `client_closing`): their topic is the user topic and no connection is
    /// named, which is why they are the only two that can be sent before
    /// `/boot` has answered.
    pub fn network(&self) -> Option<i64> {
        match self {
            Command::Visibility { .. } | Command::ClientClosing => None,
            Command::Grant { network, .. }
            | Command::Kick { network, .. }
            | Command::Ban { network, .. }
            | Command::Unban { network, .. }
            | Command::Mode { network, .. }
            | Command::Topic { network, .. }
            | Command::Invite { network, .. }
            | Command::Whois { network, .. }
            | Command::Whowas { network, .. }
            | Command::Banlist { network, .. }
            | Command::OpenQuery { network, .. }
            | Command::CloseQuery { network, .. }
            | Command::Who { network, .. }
            | Command::Names { network, .. }
            | Command::Lusers { network, .. }
            | Command::Umode { network, .. }
            | Command::Info { network, .. }
            | Command::Version { network, .. }
            | Command::Motd { network, .. }
            | Command::Admin { network, .. }
            | Command::Links { network, .. }
            | Command::Away { network, .. }
            | Command::Recover { network }
            | Command::Oper { network, .. }
            | Command::Raw { network, .. } => Some(*network),
        }
    }

    /// The window this command renders in, when it names one. `None` for a raw
    /// line and for a mode aimed at a nick (`/mode alice +i`).
    pub fn channel(&self) -> Option<&str> {
        match self {
            Command::Grant { channel, .. }
            | Command::Ban { channel, .. }
            | Command::Unban { channel, .. }
            | Command::Topic { channel, .. }
            | Command::Invite { channel, .. }
            | Command::Banlist { channel, .. }
            | Command::Kick { channel, .. } => Some(channel),
            // `names` draws no row of its own, but the roster it replaces is
            // that window's: the answer belongs to the channel that was asked
            // about, not to wherever the asker happened to be.
            Command::Names { channel, .. } => Some(channel),
            Command::Mode { target, .. } => Some(target),
            // A whois names a person, not a window: the answer lands where the
            // question was asked, which the caller knows and this does not.
            // An open query names the window it creates, not one to draw in.
            Command::Visibility { .. } | Command::ClientClosing => None,
            // A recover is about the connection, not a window: its rows belong
            // in `$server`, which the caller picks.
            Command::Recover { .. } => None,
            // An oper-up is the same: the ircd's answer is a `$server` numeric.
            Command::Oper { .. } => None,
            Command::Whois { .. }
            | Command::Whowas { .. }
            | Command::OpenQuery { .. }
            | Command::CloseQuery { .. }
            // A who names a target that is only sometimes a window (a mask is
            // not), and lusers names a network: neither draws its row, the
            // answer lands where the asker was.
            | Command::Who { .. }
            | Command::Lusers { .. }
            | Command::Umode { .. }
            // The four read-only server queries are about the network, not a
            // window: the answer is ephemeral and lands in `$server`.
            | Command::Info { .. }
            | Command::Version { .. }
            | Command::Motd { .. }
            | Command::Admin { .. }
            | Command::Links { .. }
            // Away is about the session, not a window: the row a client draws for it
            // says «sei assente», and where it lands is the caller's choice.
            | Command::Away { .. }
            | Command::Raw { .. } => None,
        }
    }

    /// The push: `[null, ref, topic, event, payload]`, on the user topic.
    pub fn frame(&self, topic: impl Into<String>, reference: impl Into<String>) -> Frame {
        Frame::new(topic, self.event(), self.payload()).with_ref(reference)
    }
}

/// Every event [`from_json`] answers, one word each — the vocabulary a control
/// line may name, and nothing else.
///
/// It exists because the wire's verbs were being written down in three places:
/// this decoder, the shells that accept a control line, and the webview's slash
/// parser. The first two were already this match; the third is now
/// `tazzina_doors::slash`, which reads its consent from this list instead of
/// keeping a copy.
///
/// A `match` on `&str` is not exhaustiveness-checked against a list, so the
/// agreement is pinned by the test at the end of this file, in both directions,
/// and by the guard in `from_json`: a word outside the list is refused before
/// the match runs, so the list — not the arms — is what a client is allowed to
/// say.
pub const VERBS: &[&str] = &[
    // The six grants. `halfop`/`dehalfop` are here under the name a human types
    // even though the upstream verb for them is `mode`: the guard is about
    // vocabulary, and what each word builds is the match's business.
    "op",
    "deop",
    "halfop",
    "dehalfop",
    "voice",
    "devoice",
    // The channel verbs.
    "kick",
    "ban",
    "unban",
    "mode",
    "topic",
    "banlist",
    "invite",
    // The person questions.
    "whois",
    "whowas",
    "umode",
    "who",
    "names",
    // The session and the network.
    "recover",
    "oper",
    "lusers",
    "away",
    "open_query_window",
    "close_query_window",
    // The read-only server queries.
    "info",
    "version",
    "motd",
    "admin",
    "links",
    // The two verbs about the socket itself: no network, and the only ones a
    // client may send before `/boot` has answered.
    "visibility",
    "client_closing",
];

/// One control line from a user interface, decoded into the verb it names.
///
/// The shape is the one the dev shell's relay and the Tauri shell both accept,
/// and it is deliberately narrower than the protocol:
///
/// ```json
/// {"type":"verb","event":"voice","network":1,"payload":{"channel":"#x","nicks":["a"]}}
/// ```
///
/// `raw` is **not** here: a line the client would have to compose itself is the
/// CLI's job. `invite` is, because `/invite` is a slash command and a row in the
/// member menu, and leaving it out of the vocabulary made both a silent no-op:
/// the guard below refused the line before the match could build it.
/// Anything unknown, or missing a field the verb cannot do without, is `None` —
/// the caller answers, it does not send.
pub fn from_json(value: &Value) -> Option<Command> {
    if value.get("type").and_then(Value::as_str) != Some("verb") {
        return None;
    }
    let event = value.get("event")?.as_str()?;
    // [`VERBS`] is the authority, and it is read here rather than trusted to the
    // arms below: a word it does not name is not this client's to say.
    if !VERBS.contains(&event) {
        return None;
    }
    let payload = value.get("payload")?;
    // The two verbs about the socket itself carry **no** network: they ride the
    // user topic because they are about this tab, and they are therefore the
    // only ones a client can send before `/boot` has answered.
    match event {
        "visibility" => {
            return Some(Command::Visibility {
                visible: payload.get("visible")?.as_bool()?,
            });
        }
        "client_closing" => return Some(Command::ClientClosing),
        _ => {}
    }
    let network = value.get("network")?.as_i64()?;
    let text = |key: &str| payload.get(key).and_then(Value::as_str).map(str::to_string);
    let list = |key: &str| {
        payload
            .get(key)
            .and_then(Value::as_array)
            .map(|items| {
                items
                    .iter()
                    .filter_map(Value::as_str)
                    .map(str::to_string)
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default()
    };
    Some(match event {
        "op" | "deop" | "halfop" | "dehalfop" | "voice" | "devoice" => Command::Grant {
            network,
            channel: text("channel")?,
            grant: Grant::from_word(event)?,
            nicks: list("nicks"),
        },
        "kick" => Command::Kick {
            network,
            channel: text("channel")?,
            nick: text("nick")?,
            reason: text("reason").unwrap_or_default(),
        },
        "ban" => Command::Ban {
            network,
            channel: text("channel")?,
            mask: text("mask")?,
        },
        "unban" => Command::Unban {
            network,
            channel: text("channel")?,
            mask: text("mask")?,
        },
        // The wire verb carries its arguments in `params` (§3), and the
        // webview's `/mode` line spells them the same way (`slash.ts`); the
        // `nicks` spelling belongs to the grants alone.
        "mode" => Command::Mode {
            network,
            target: text("target")?,
            modes: text("modes")?,
            params: list("params"),
        },
        "whois" => Command::Whois {
            network,
            nick: text("nick")?,
        },
        "whowas" => Command::Whowas {
            network,
            nick: text("nick")?,
        },
        "umode" => Command::Umode {
            network,
            modes: text("modes")?,
        },
        "banlist" => Command::Banlist {
            network,
            channel: text("channel")?,
            // One letter or nothing: a longer field is not a list mode, and
            // passing it on would only earn an `unsupported_list_mode`.
            mode: text("mode").filter(|letter| letter.chars().count() == 1),
        },
        "open_query_window" => Command::OpenQuery {
            network,
            nick: text("target_nick")?,
        },
        "close_query_window" => Command::CloseQuery {
            network,
            nick: text("target_nick")?,
        },
        "who" => Command::Who {
            network,
            target: text("channel")?,
        },
        // The channel, not a window: a blank one would be a `invalid_channel`
        // the server has to answer, so it is refused here instead of sent.
        "names" => Command::Names {
            network,
            channel: text("channel").filter(|channel| !channel.trim().is_empty())?,
        },
        // No argument to validate beyond the guarded id: the ask is the whole
        // verb, and the server's answer is what says whether it may start.
        "recover" => Command::Recover { network },
        // Both halves are one wire token, and the server refuses anything else
        // with `invalid_line` — so a name or a password with a space in it is
        // refused here, where the sentence can say why, instead of upstream.
        "oper" => Command::Oper {
            network,
            name: text("name").filter(|name| wire_token(name))?,
            password: text("password").filter(|password| wire_token(password))?,
        },
        "lusers" => {
            let mask = text("mask").filter(|mask| !mask.trim().is_empty());
            // A server with no mask is refused upstream (positional framing), so
            // it is dropped rather than sent to earn a refusal.
            let server = text("server")
                .filter(|server| !server.trim().is_empty())
                .filter(|_| mask.is_some());
            Command::Lusers {
                network,
                mask,
                server,
            }
        }
        "topic" => Command::Topic {
            network,
            channel: text("channel")?,
            text: text("text"),
        },
        // A request, not an effect: the answer is a `NOTICE` upstream and an
        // `invited` row here, and both carry the channel and the nick.
        "invite" => Command::Invite {
            network,
            channel: text("channel")?,
            nick: text("nick")?,
        },
        // The four read-only server queries: two bare, two with an optional
        // target server. An empty string is not a target — the ircd would have
        // to refuse it — so a blank one is dropped here, not sent.
        "info" => Command::Info { network },
        "version" => Command::Version { network },
        "motd" => Command::Motd {
            network,
            target: text("target").filter(|target| !target.trim().is_empty()),
        },
        "admin" => Command::Admin {
            network,
            target: text("target").filter(|target| !target.trim().is_empty()),
        },
        "links" => Command::Links {
            network,
            mask: text("mask").filter(|mask| !mask.trim().is_empty()),
        },
        // `away` names the network by **slug** in its payload: an empty one is
        // not a network, and silence there is a `network_not_found` waiting to
        // happen, so it is refused here rather than sent.
        "away" => Command::Away {
            network,
            slug: text("slug").filter(|slug| !slug.trim().is_empty())?,
            reason: text("reason").filter(|reason| !reason.trim().is_empty()),
        },
        _ => return None,
    })
}

/// One mode letter per parameter, the way an ircd pairs them.
///
/// `letters` is a sign and one letter (`+h`, `-h`), and the ircd consumes one
/// letter per parameter in order: two nicks are `+hh`, and `+h` with two of them
/// leaves the second without one — a refusal in place of the grant.
fn repeated(letters: &str, count: usize) -> String {
    let (sign, letter) = letters.split_at(1);
    format!("{sign}{}", letter.repeat(count.max(1)))
}

/// One wire token, as `Identifier.safe_oper_token?/1` means it: something with
/// no space in it and no CR/LF/NUL. The server's gate is the authority; this is
/// the same shape, checked where the refusal can be a sentence.
fn wire_token(value: &str) -> bool {
    !value.is_empty()
        && !value
            .chars()
            .any(|c| c.is_whitespace() || c == '\r' || c == '\n' || c == '\0')
}

/// The error tokens `dispatch_subject_verb/3` and the clauses around it can
/// answer with. Kept as a list so a test can prove the CLI knows each one.
pub const ERROR_TOKENS: &[&str] = &[
    "invalid_payload",
    "invalid_channel",
    "invalid_nick",
    "invalid_mask",
    "invalid_line",
    "user_not_found",
    "no_session",
    "network_not_found",
    "not_explicit",
    "forbidden",
    "rate_limited",
    // The catch-all: a frame naming a verb this build of the server does not
    // have (`grappa_channel.ex`'s fallback, and what `watchlist.rs` and
    // `highlights.ts` already spell). It is an answer, not a crash.
    // `banlist` with a letter this network never published (§5c, #1251).
    "unsupported_list_mode",
    "unknown_event",
    // `recover` (#581): an identified session has nothing to recover, and two
    // recoveries of one session do not run at once. The third refusal,
    // `:not_visitor`, is never a wire token — `grappa_channel.ex` maps it to
    // `forbidden` before it leaves the server — so it is deliberately not here:
    // a list of tokens the client will never see is a list that lies.
    "nothing_to_recover",
    "already_identified",
    "recovery_in_progress",
];

/// The `error` token of a refused command, read out of a `phx_reply` payload.
///
/// A reply is `{"status": "error", "response": {"error": "…"}}`; a rate-limited
/// one also carries `retry_after_ms`. Anything else is reported as `None` so the
/// caller can print the raw payload rather than a wrong token.
pub fn error_token(payload: &Value) -> Option<&str> {
    payload
        .get("response")
        .and_then(|response| response.get("error"))
        .or_else(|| payload.get("error"))
        .and_then(Value::as_str)
}

/// `retry_after_ms`, when the refusal was the coarse request budget.
pub fn retry_after_ms(payload: &Value) -> Option<u64> {
    payload
        .get("response")
        .and_then(|response| response.get("retry_after_ms"))
        .or_else(|| payload.get("retry_after_ms"))
        .and_then(Value::as_u64)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_two_verbs_about_the_socket_need_no_network() {
        // `visibility` and `client_closing` are the only verbs in the vocabulary
        // that name no connection: they are about this tab, they ride the user
        // topic, and `grappa_channel.ex` keys them by the socket's transport pid.
        let shown = json!({"type": "verb", "event": "visibility", "payload": {"visible": false}});
        let command = from_json(&shown).expect("visibility is a verb");
        assert_eq!(command.event(), "visibility");
        assert_eq!(command.payload(), json!({"visible": false}));
        assert_eq!(command.network(), None);
        assert_eq!(command.channel(), None);
        // A non-boolean is not a state: the server refuses it `invalid_payload`,
        // and this client does not send one in the first place.
        for bad in [json!({"visible": "no"}), json!({}), json!({"visible": null})] {
            let line = json!({"type": "verb", "event": "visibility", "payload": bad});
            assert_eq!(from_json(&line), None, "`visible` is a boolean");
        }

        let closing = json!({"type": "verb", "event": "client_closing", "payload": {}});
        let command = from_json(&closing).expect("client_closing is a verb");
        assert_eq!(command.event(), "client_closing");
        // It takes any payload, and sends none: the server reads nothing out of it.
        assert_eq!(command.payload(), json!({}));
        assert_eq!(command.network(), None);
    }

    #[test]
    fn a_whois_is_a_verb_with_no_channel_and_the_protocol_fields() {
        let line = json!({"type": "verb", "event": "whois", "network": 3,
                          "payload": {"nick": "alice"}});
        let command = from_json(&line).expect("whois is a verb");
        assert_eq!(command.event(), "whois");
        assert_eq!(
            command.payload(),
            json!({"network_id": 3, "nick": "alice", "server": null, "source": "user"})
        );
        // A whois with no nick has nothing to ask about.
        let empty = json!({"type": "verb", "event": "whois", "network": 3, "payload": {}});
        assert_eq!(from_json(&empty), None);
    }

    #[test]
    fn a_whowas_asks_about_a_nick_and_nothing_else() {
        let line = json!({"type": "verb", "event": "whowas", "network": 3,
                          "payload": {"nick": "alice"}});
        let command = from_json(&line).expect("whowas is a verb");
        assert_eq!(command.event(), "whowas");
        // One field fewer than `whois`: no server, no source.
        assert_eq!(command.payload(), json!({"network_id": 3, "nick": "alice"}));
        assert_eq!(command.channel(), None);
        // A whowas names a person, so it needs one.
        let empty = json!({"type": "verb", "event": "whowas", "network": 3, "payload": {}});
        assert_eq!(from_json(&empty), None);
    }

    #[test]
    fn an_umode_names_the_readers_own_modes_and_no_window() {
        let line = json!({"type": "verb", "event": "umode", "network": 3,
                          "payload": {"modes": "+i"}});
        let command = from_json(&line).expect("umode is a verb");
        assert_eq!(command.event(), "umode");
        assert_eq!(command.payload(), json!({"network_id": 3, "modes": "+i"}));
        // It is about our own nick, so it renders in no window: the answer is
        // `umode_changed` on the user topic.
        assert_eq!(command.channel(), None);
        // Modes are the whole point: nothing to set is not an umode.
        let empty = json!({"type": "verb", "event": "umode", "network": 3, "payload": {}});
        assert_eq!(from_json(&empty), None);
    }

    #[test]
    fn a_banlist_leaves_out_a_letter_nobody_asked_for() {
        let plain = json!({"type": "verb", "event": "banlist", "network": 3,
                           "payload": {"channel": "#it-opers"}});
        let command = from_json(&plain).expect("banlist is a verb");
        assert_eq!(command.event(), "banlist");
        // Absent, not null: the server's default is `b`, and a null would be a
        // letter it has to refuse.
        assert_eq!(
            command.payload(),
            json!({"network_id": 3, "channel": "#it-opers"})
        );
        assert_eq!(command.channel(), Some("#it-opers"));

        let exempts = json!({"type": "verb", "event": "banlist", "network": 3,
                             "payload": {"channel": "#it-opers", "mode": "e"}});
        assert_eq!(
            from_json(&exempts).expect("a list mode").payload(),
            json!({"network_id": 3, "channel": "#it-opers", "mode": "e"})
        );

        // Two letters are not a list mode: the field is dropped, and the server
        // answers for `b` itself.
        let long = json!({"type": "verb", "event": "banlist", "network": 3,
                          "payload": {"channel": "#it-opers", "mode": "bq"}});
        assert_eq!(
            from_json(&long).expect("still a banlist").payload(),
            json!({"network_id": 3, "channel": "#it-opers"})
        );
    }

    #[test]
    fn an_open_query_names_the_nick_in_the_servers_own_field() {
        // Measured on the local grappa: the push is `{network_id, target_nick}`
        // and the answer is a `query_windows_list` carrying the same spelling.
        let line = json!({"type": "verb", "event": "open_query_window", "network": 3,
                          "payload": {"target_nick": "alice"}});
        let command = from_json(&line).expect("open_query_window is a verb");
        assert_eq!(command.event(), "open_query_window");
        assert_eq!(
            command.payload(),
            json!({"network_id": 3, "target_nick": "alice"})
        );
        // It creates a window, so there is none to draw the line in.
        assert_eq!(command.channel(), None);
        // No nick, no window to open.
        let empty = json!({"type": "verb", "event": "open_query_window", "network": 3,
                           "payload": {}});
        assert_eq!(from_json(&empty), None);
    }

    #[test]
    fn a_who_names_its_target_in_the_key_the_wire_calls_channel() {
        // The value may be a mask, but the key is `channel`: it is the frame
        // `pushWho` builds and #221 kept the name on purpose.
        let line = json!({"type": "verb", "event": "who", "network": 3,
                          "payload": {"channel": "*!*@evil.example"}});
        let command = from_json(&line).expect("who is a verb");
        assert_eq!(command.event(), "who");
        assert_eq!(
            command.payload(),
            json!({"network_id": 3, "channel": "*!*@evil.example"})
        );
        // It asks about a set, not a window: the answer lands where it was asked.
        assert_eq!(command.channel(), None);
        // No target, nothing to ask about.
        let empty = json!({"type": "verb", "event": "who", "network": 3, "payload": {}});
        assert_eq!(from_json(&empty), None);
    }

    #[test]
    fn a_names_names_the_channel_it_wants_the_roster_of() {
        // `do_handle_in("names", %{"network_id" => id, "channel" => ch})`: the
        // key is `channel`, the same one `who` spells its target with.
        let line = json!({"type": "verb", "event": "names", "network": 7,
                          "payload": {"channel": "#tazzina"}});
        let command = from_json(&line).expect("names is a verb");
        assert_eq!(command.event(), "names");
        assert_eq!(
            command.payload(),
            json!({"network_id": 7, "channel": "#tazzina"})
        );
        // The roster it asks for is one window's, so the answer has somewhere
        // to land; the verb itself draws no row.
        assert_eq!(command.channel(), Some("#tazzina"));
        assert_eq!(command.network(), Some(7));

        // A blank channel is not a channel: sending it would only earn an
        // `invalid_channel` the client already knew it would get.
        let blank = json!({"type": "verb", "event": "names", "network": 7,
                           "payload": {"channel": "  "}});
        assert_eq!(from_json(&blank), None);
        let missing = json!({"type": "verb", "event": "names", "network": 7, "payload": {}});
        assert_eq!(from_json(&missing), None);
    }

    #[test]
    fn a_lusers_is_bare_unless_a_mask_is_named() {
        let bare = json!({"type": "verb", "event": "lusers", "network": 3, "payload": {}});
        let command = from_json(&bare).expect("lusers is a verb");
        assert_eq!(command.event(), "lusers");
        assert_eq!(command.payload(), json!({"network_id": 3}));

        // `*` is the live recount, and a remote server needs the mask in front.
        let remote = json!({"type": "verb", "event": "lusers", "network": 3,
                            "payload": {"mask": "*", "server": "irc.example"}});
        assert_eq!(
            from_json(&remote).unwrap().payload(),
            json!({"network_id": 3, "mask": "*", "server": "irc.example"})
        );

        // A server with no mask is refused upstream, so it never leaves here.
        let orphan = json!({"type": "verb", "event": "lusers", "network": 3,
                            "payload": {"mask": "", "server": "irc.example"}});
        assert_eq!(
            from_json(&orphan).unwrap().payload(),
            json!({"network_id": 3})
        );
    }

    #[test]
    fn the_read_only_server_queries_are_bare_unless_a_target_is_named() {
        // `info` and `version` have no positional arguments at all: the payload
        // is the network and nothing else, or an empty key the ircd must refuse.
        for (event, command) in [
            ("info", Command::Info { network: 3 }),
            ("version", Command::Version { network: 3 }),
        ] {
            assert_eq!(command.event(), event);
            assert_eq!(command.payload(), json!({ "network_id": 3 }));
            assert_eq!(command.network(), Some(3));
            // No window: the answer is ephemeral and lands in `$server`.
            assert_eq!(command.channel(), None);
            let incoming = json!({"type": "verb", "event": event, "network": 3, "payload": {}});
            assert_eq!(
                from_json(&incoming).unwrap().payload(),
                json!({ "network_id": 3 })
            );
        }

        // `motd` and `admin` take an optional target server. A blank one is not
        // a target — it is dropped here rather than sent to earn a 402.
        for event in ["motd", "admin"] {
            let filled = json!({"type": "verb", "event": event, "network": 3,
                                "payload": {"target": "irc.example"}});
            assert_eq!(
                from_json(&filled).unwrap().payload(),
                json!({ "network_id": 3, "target": "irc.example" })
            );
            let blank = json!({"type": "verb", "event": event, "network": 3,
                               "payload": {"target": "  "}});
            assert_eq!(
                from_json(&blank).unwrap().payload(),
                json!({ "network_id": 3 })
            );
        }
    }

    #[test]
    fn links_takes_the_same_optional_filter_under_its_own_name() {
        // `links` narrows the mesh by a SERVER name, and the wire keeps the RFC
        // spelling `mask`; a blank one is not a filter, so it is dropped.
        let bare = json!({"type": "verb", "event": "links", "network": 3, "payload": {}});
        let command = from_json(&bare).expect("links is a verb");
        assert_eq!(command.event(), "links");
        assert_eq!(command.payload(), json!({ "network_id": 3 }));
        // No window of its own: the answer is ephemeral and lands in `$server`.
        assert_eq!(command.channel(), None);

        let masked = json!({"type": "verb", "event": "links", "network": 3,
                            "payload": {"mask": "irc.example"}});
        assert_eq!(
            from_json(&masked).unwrap().payload(),
            json!({ "network_id": 3, "mask": "irc.example" })
        );

        let blank = json!({"type": "verb", "event": "links", "network": 3,
                           "payload": {"mask": " "}});
        assert_eq!(
            from_json(&blank).unwrap().payload(),
            json!({ "network_id": 3 })
        );
    }

    #[test]
    fn away_names_its_network_by_slug_and_says_set_or_unset() {
        // The one verb whose payload carries the slug: the wire matches it against
        // `get_network_by_slug/1`, so an id here would be a network it never finds.
        let set = json!({"type": "verb", "event": "away", "network": 3,
                         "payload": {"slug": "azzurra", "reason": "pranzo"}});
        let command = from_json(&set).expect("away is a verb");
        assert_eq!(command.event(), "away");
        assert_eq!(
            command.payload(),
            json!({"action": "set", "network": "azzurra", "reason": "pranzo"})
        );
        assert_eq!(command.network(), Some(3));
        // No window: the row it draws is about the session.
        assert_eq!(command.channel(), None);

        // No reason means «unset» — and the wire wants the key absent, not empty.
        let unset = json!({"type": "verb", "event": "away", "network": 3,
                           "payload": {"slug": "azzurra"}});
        assert_eq!(
            from_json(&unset).unwrap().payload(),
            json!({"action": "unset", "network": "azzurra"})
        );

        // A slug that is not one is not a network: refused here, not upstream.
        let empty = json!({"type": "verb", "event": "away", "network": 3,
                           "payload": {"slug": "  ", "reason": "x"}});
        assert!(from_json(&empty).is_none());
    }

    #[test]
    fn a_closed_query_is_the_open_one_with_the_other_verb() {
        // The frame `pushCloseQuery` builds: the same two fields, and the row
        // it deletes is the server's, so every other client stops seeing it.
        let line = json!({"type": "verb", "event": "close_query_window", "network": 3,
                          "payload": {"target_nick": "alice"}});
        let command = from_json(&line).expect("close_query_window is a verb");
        assert_eq!(command.event(), "close_query_window");
        assert_eq!(
            command.payload(),
            json!({"network_id": 3, "target_nick": "alice"})
        );
        assert_eq!(command.channel(), None);
        let empty = json!({"type": "verb", "event": "close_query_window", "network": 3,
                           "payload": {}});
        assert_eq!(from_json(&empty), None);
    }

    fn op() -> Command {
        Command::Grant {
            network: 3,
            channel: "#it-opers".into(),
            grant: Grant::Op,
            nicks: vec!["alice".into(), "bob".into()],
        }
    }

    #[test]
    fn a_native_grant_carries_the_channel_and_the_nicks() {
        assert_eq!(op().event(), "op");
        assert_eq!(
            op().payload(),
            json!({"network_id": 3, "channel": "#it-opers", "nicks": ["alice", "bob"]})
        );
    }

    #[test]
    fn halfop_is_a_mode_because_grappa_has_no_such_verb() {
        let half = Command::Grant {
            network: 3,
            channel: "#it-opers".into(),
            grant: Grant::Halfop,
            nicks: vec!["alice".into()],
        };
        assert_eq!(half.event(), "mode");
        assert_eq!(
            half.payload(),
            json!({"network_id": 3, "target": "#it-opers", "modes": "+h", "params": ["alice"]})
        );
        assert_eq!(Grant::Dehalfop.mode_letters(), Some("-h"));
        assert_eq!(Grant::Op.mode_letters(), None);
    }

    #[test]
    fn the_six_grants_survive_a_round_trip_through_their_spelling() {
        for grant in [
            Grant::Op,
            Grant::Deop,
            Grant::Halfop,
            Grant::Dehalfop,
            Grant::Voice,
            Grant::Devoice,
        ] {
            assert_eq!(Grant::from_word(grant.as_str()), Some(grant));
        }
        assert_eq!(Grant::from_word("  OP "), Some(Grant::Op));
        assert_eq!(Grant::from_word("oper"), None);
    }

    #[test]
    fn kick_names_a_nick_and_a_reason_and_ban_names_a_mask() {
        let kick = Command::Kick {
            network: 7,
            channel: "#rust".into(),
            nick: "spammer".into(),
            reason: "flood".into(),
        };
        assert_eq!(kick.event(), "kick");
        assert_eq!(
            kick.payload(),
            json!({"network_id": 7, "channel": "#rust", "nick": "spammer", "reason": "flood"})
        );

        let ban = Command::Ban {
            network: 7,
            channel: "#rust".into(),
            mask: "*!*@evil.example".into(),
        };
        assert_eq!(
            ban.payload(),
            json!({"network_id": 7, "channel": "#rust", "mask": "*!*@evil.example"})
        );
        assert_eq!(ban.event(), "ban");
    }

    #[test]
    fn clearing_a_topic_is_the_empty_trailing_irssi_sends() {
        let clear = Command::Topic {
            network: 1,
            channel: "#tazzina".into(),
            text: None,
        };
        assert_eq!(clear.event(), "topic_clear");
        assert_eq!(clear.payload().get("text"), Some(&json!("")));

        let set = Command::Topic {
            network: 1,
            channel: "#tazzina".into(),
            text: Some("IRC a bolle".into()),
        };
        assert_eq!(set.event(), "topic_set");
        assert_eq!(set.payload().get("text").unwrap(), "IRC a bolle");
    }

    #[test]
    fn a_mode_passes_its_params_as_a_list_never_as_a_string() {
        let mode = Command::Mode {
            network: 2,
            target: "#tazzina".into(),
            modes: "+k".into(),
            params: vec!["secret".into()],
        };
        let payload = mode.payload();
        assert_eq!(payload["modes"], "+k");
        assert_eq!(payload["params"], json!(["secret"]));
        assert!(payload["params"].is_array());
    }

    #[test]
    fn the_frame_is_a_v2_array_on_the_user_topic() {
        let frame = op().frame("grappa:user:vjt", "9");
        assert_eq!(
            frame.encode(),
            concat!(
                r##"[null,"9","grappa:user:vjt","op","##,
                r##"{"channel":"#it-opers","network_id":3,"nicks":["alice","bob"]}]"##
            )
        );
    }

    #[test]
    fn a_control_line_decodes_into_the_verb_it_names() {
        let voice = json!({"type": "verb", "event": "voice", "network": 1,
                           "payload": {"channel": "#tazzina", "nicks": ["a", "b"]}});
        assert_eq!(
            from_json(&voice),
            Some(Command::Grant {
                network: 1,
                channel: "#tazzina".into(),
                grant: Grant::Voice,
                nicks: vec!["a".into(), "b".into()],
            })
        );

        // No text is `topic_clear`, and no reason is an empty one: both are real.
        let clear = json!({"type": "verb", "event": "topic", "network": 2,
                           "payload": {"channel": "#c", "text": null}});
        assert_eq!(
            from_json(&clear),
            Some(Command::Topic {
                network: 2,
                channel: "#c".into(),
                text: None
            })
        );
        let kick = json!({"type": "verb", "event": "kick", "network": 2,
                          "payload": {"channel": "#c", "nick": "pippo"}});
        assert_eq!(
            from_json(&kick),
            Some(Command::Kick {
                network: 2,
                channel: "#c".into(),
                nick: "pippo".into(),
                reason: String::new(),
            })
        );
    }

    #[test]
    fn a_control_line_the_webview_may_not_send_is_refused() {
        let raw =
            json!({"type": "verb", "event": "raw", "network": 1, "payload": {"line": "JOIN #x"}});
        assert_eq!(from_json(&raw), None);
        // A verb missing the field it cannot do without is not a verb.
        let opless = json!({"type": "verb", "event": "op", "network": 1, "payload": {}});
        assert_eq!(from_json(&opless), None);
        let not_a_verb = json!({"type": "frame", "event": "op", "network": 1, "payload": {}});
        assert_eq!(from_json(&not_a_verb), None);
    }

    /// The vocabulary and the match are one fact, and rustc cannot see it: a
    /// `match` on `&str` is not exhaustiveness-checked against a list. So this
    /// reads the file it is in — the trick `src-tauri` already uses for its own
    /// snake_case rule — and pins both directions:
    ///
    /// - a word in [`VERBS`] with no arm is a verb this client claims and cannot
    ///   build: the guard in `from_json` refuses it before the match, so a line
    ///   the relay accepts would leave as nothing;
    /// - an arm whose word is not in [`VERBS`] is dead code for the same reason,
    ///   and would read as a verb this client supports.
    #[test]
    fn the_verb_list_is_the_match_it_names() {
        let source = include_str!("command.rs");
        let start = source.find("pub fn from_json(").expect("the decoder is in this file");
        let end = source.find("fn wire_token").expect("the token rule follows the decoder");

        // An arm head is quoted words and pipes only: `"kick" => …`,
        // `"op" | "deop" => …`. Everything else to the left of a `=>` in that
        // region — a closure's `|key: &str|`, the `_` catch-all, a comment — has
        // a character outside that alphabet and is skipped.
        let mut named: Vec<&str> = Vec::new();
        for line in source[start..end].lines() {
            let trimmed = line.trim();
            if trimmed.starts_with("//") {
                continue;
            }
            let Some((head, _)) = trimmed.split_once("=>") else {
                continue;
            };
            let words: Vec<&str> = head
                .trim()
                .split('|')
                .map(str::trim)
                .filter_map(|piece| {
                    piece
                        .strip_prefix('"')
                        .and_then(|rest| rest.strip_suffix('"'))
                        .filter(|word| {
                            !word.is_empty()
                                && word.chars().all(|c| c.is_ascii_lowercase() || c == '_')
                        })
                })
                .collect();
            if !words.is_empty() && head.contains('"') {
                named.extend(words);
            }
        }

        let mut claimed: Vec<&str> = named.clone();
        let mut listed: Vec<&str> = VERBS.to_vec();
        claimed.sort_unstable();
        listed.sort_unstable();
        // A decoder that grew an arm this test could not read would make both
        // lists short together, so the count is pinned first: a change there is
        // meant to be looked at, and a new verb is a change to this line too.
        const ARMS: usize = 31;
        assert_eq!(VERBS.len(), ARMS, "the vocabulary grew or shrank");
        assert_eq!(claimed.len(), listed.len(), "arms named: {claimed:?}");
        assert_eq!(claimed, listed);
    }

    #[test]
    fn a_mode_control_line_reads_its_params_from_params() {
        // The webview's `/mode` line carries its arguments in `params`
        // (`slash.ts`), while the grants carry theirs in `nicks`: reading one
        // key for both arms made every `/mode +o nick` leave without its
        // argument, and the member menu was the only door that worked.
        let line = json!({"type": "verb", "event": "mode", "network": 1,
                          "payload": {"target": "#tazzina", "modes": "+o",
                                      "params": ["pippo"]}});
        match from_json(&line).expect("the line the webview sends") {
            Command::Mode { target, modes, params, .. } => {
                assert_eq!(target, "#tazzina");
                assert_eq!(modes, "+o");
                assert_eq!(params, vec!["pippo".to_string()]);
            }
            _ => panic!("a mode line decodes as a Mode"),
        }
    }

    #[test]
    fn an_invite_is_a_verb_the_webview_may_send() {
        // `/invite` and the member menu both build this line, and the guard that
        // reads [`VERBS`] used to refuse it before the match could run: the
        // command left the shell, answered nothing, and changed nothing.
        let line = json!({"type": "verb", "event": "invite", "network": 4,
                          "payload": {"channel": "#tazzina", "nick": "pippo"}});
        let command = from_json(&line).expect("invite is a verb now");
        assert_eq!(
            command,
            Command::Invite {
                network: 4,
                channel: "#tazzina".into(),
                nick: "pippo".into(),
            }
        );
        assert_eq!(
            command.payload(),
            json!({"network_id": 4, "channel": "#tazzina", "nick": "pippo"})
        );
        // Both halves are required: INVITE with no channel has no target.
        let incomplete = json!({"type": "verb", "event": "invite", "network": 4,
                                "payload": {"nick": "pippo"}});
        assert_eq!(from_json(&incomplete), None);
    }

    #[test]
    fn a_half_op_letters_one_sign_per_nick() {
        // An ircd pairs one mode letter with one parameter, in order: `+h` with
        // two nicks gave the second nick's grant away to the letter that had
        // none, and the server refused the line instead of op-ing both.
        let two = Command::Grant {
            network: 1,
            channel: "#c".into(),
            grant: Grant::Halfop,
            nicks: vec!["a".into(), "b".into()],
        };
        assert_eq!(
            two.payload(),
            json!({"network_id": 1, "target": "#c", "modes": "+hh", "params": ["a", "b"]})
        );
        let one = Command::Grant {
            network: 1,
            channel: "#c".into(),
            grant: Grant::Halfop,
            nicks: vec!["a".into()],
        };
        assert_eq!(
            one.payload(),
            json!({"network_id": 1, "target": "#c", "modes": "+h", "params": ["a"]})
        );
        // The removal spells the same way, and the native grants keep the
        // payload grappa builds the MODE from: no letters at all.
        let off = Command::Grant {
            network: 1,
            channel: "#c".into(),
            grant: Grant::Dehalfop,
            nicks: vec!["a".into(), "b".into(), "c".into()],
        };
        assert_eq!(off.payload()["modes"], json!("-hhh"));
        let voice = Command::Grant {
            network: 1,
            channel: "#c".into(),
            grant: Grant::Voice,
            nicks: vec!["a".into(), "b".into()],
        };
        assert_eq!(voice.payload(), json!({"network_id": 1, "channel": "#c", "nicks": ["a", "b"]}));
    }

    #[test]
    fn every_command_reports_its_network_and_its_window() {
        assert_eq!(op().network(), Some(3));
        assert_eq!(op().channel(), Some("#it-opers"));
        let raw = Command::Raw {
            network: 3,
            line: "VERSION".into(),
        };
        assert_eq!(raw.channel(), None);
    }

    #[test]
    fn oper_carries_the_two_halves_as_single_wire_tokens() {
        let oper = Command::Oper {
            network: 3,
            name: "admin".into(),
            password: "s3cret".into(),
        };
        assert_eq!(oper.event(), "oper");
        assert_eq!(
            oper.payload(),
            json!({ "network_id": 3, "name": "admin", "password": "s3cret" })
        );
        assert_eq!(oper.network(), Some(3));
        // The ircd's answer is a `$server` numeric, so the verb names no window.
        assert_eq!(oper.channel(), None);

        let line = json!({
            "type": "verb",
            "event": "oper",
            "network": 3,
            "payload": { "name": "admin", "password": "s3cret" },
        });
        assert_eq!(from_json(&line), Some(oper));

        // A space in either half is `invalid_line` upstream: refused here, where
        // the caller can be told which half it was.
        let spaced = json!({
            "type": "verb",
            "event": "oper",
            "network": 3,
            "payload": { "name": "ad min", "password": "s3cret" },
        });
        assert_eq!(from_json(&spaced), None);
        let no_password = json!({
            "type": "verb",
            "event": "oper",
            "network": 3,
            "payload": { "name": "admin" },
        });
        assert_eq!(from_json(&no_password), None);
    }

    #[test]
    fn recover_asks_about_one_network_and_names_no_window() {
        let recover = Command::Recover { network: 3 };
        assert_eq!(recover.event(), "recover");
        assert_eq!(recover.payload(), json!({ "network_id": 3 }));
        assert_eq!(recover.network(), Some(3));
        // Its rows are the connection's, so the caller picks `$server` for them.
        assert_eq!(recover.channel(), None);
        // The webview's line: no argument but the id it already carries.
        assert_eq!(
            from_json(&json!({ "type": "verb", "event": "recover", "network": 3, "payload": {} })),
            Some(Command::Recover { network: 3 })
        );
        // A recover with no network is a guess about whose identity to recover.
        assert!(from_json(&json!({ "type": "verb", "event": "recover", "payload": {} })).is_none());
    }

    #[test]
    fn a_refusal_is_read_from_the_reply_not_from_a_guess() {
        let refused = json!({"status": "error", "response": {"error": "invalid_nick"}});
        assert_eq!(error_token(&refused), Some("invalid_nick"));

        let limited = json!({"status": "error", "response": {"error": "rate_limited", "retry_after_ms": 1200}});
        assert_eq!(error_token(&limited), Some("rate_limited"));
        assert_eq!(retry_after_ms(&limited), Some(1200));

        let ok = json!({"status": "ok", "response": {}});
        assert_eq!(error_token(&ok), None);
        assert_eq!(retry_after_ms(&ok), None);
    }
}
