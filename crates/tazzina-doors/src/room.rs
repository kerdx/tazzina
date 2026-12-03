//! A page of scrollback and the echo of a send, shaped where the room lives.
//!
//! The server answers rows; a thread draws messages. The shape is
//! [`tazzina_core::state::row_to_message`] — the same function the socket fold uses — so a
//! row from history, a row from `/boot` and a row that arrives live cannot disagree about
//! what a row is. What is left here is the two things the wire does not say: the order a
//! thread reads in, and which rows are not rows at all.

use serde_json::{json, Value};
use tazzina_core::state::{is_phrased, is_speech};

/// One page of wire rows as the thread draws it.
///
/// The server answers **newest first**; a thread reads **oldest first**, so the page is
/// reversed. `count` is how many rows the server sent, before any was found unreadable:
/// «was this page full?» is a question about the page, not about what survived it, and a
/// caller that counted the survivors would ask for one more page than it needs.
pub fn page(nick: Option<&str>, window_id: &str, rows: &[Value]) -> Value {
    let mut messages: Vec<Value> = Vec::new();
    for row in rows.iter().rev() {
        if let Some(message) = one(nick, window_id, row) {
            messages.push(message);
        }
    }
    json!({ "messages": messages, "count": rows.len() })
}

/// The echo of a send: the server's own row for what this session just wrote.
///
/// `row` is `null` when the row has nothing to say — a `201` with a bare `server_event`
/// would otherwise draw the server's host name in the channel the reader just typed in.
pub fn echo(nick: Option<&str>, window_id: &str, row: &Value) -> Value {
    json!({ "row": one(nick, window_id, row) })
}

/// One wire row, or `None` when it has nothing to draw.
fn one(nick: Option<&str>, window_id: &str, row: &Value) -> Option<Value> {
    let kind = row.get("kind").and_then(Value::as_str).unwrap_or("");
    let body = row.get("body").and_then(Value::as_str).unwrap_or("");
    // `server_event` is how the server records what happened to the connection, and with no
    // text the row carries the server's own host and nothing else: one per reconnect, and
    // the connect-time MOTD buried thousands of lines behind it.
    if kind == "server_event" && body.trim().is_empty() {
        return None;
    }
    // An empty body whose kind the catalogue cannot phrase is the same silence: nothing to
    // draw is not a row. The list is the fold's own (`state::is_phrased`), because a client
    // that dropped a row the thread phrases would lose lines the socket path keeps.
    if body.trim().is_empty() && !is_speech(kind) && !is_phrased(kind) {
        return None;
    }

    let message = tazzina_core::state::row_to_message(row, window_id, nick);
    let mut value = serde_json::to_value(message).ok()?;
    // The runs are the renderer's, but resolving them here is what keeps a page from
    // carrying a body with `\u{2}` in the middle of it: `Message` has no field for them, and
    // a shaper that forgets them draws the codes instead of the word.
    if let Value::Object(map) = &mut value {
        if !body.trim().is_empty() {
            map.insert(
                "plain".into(),
                Value::String(tazzina_core::mirc::plain(body)),
            );
            map.insert(
                "runs".into(),
                serde_json::to_value(tazzina_core::mirc::parse(body)).unwrap_or(Value::Null),
            );
        }
    }
    Some(value)
}

/// The rows of a page the session already holds, dressed for the screen.
///
/// `Message` has no field for the resolved runs — they belong to the renderer — and the
/// scrollback cache keeps the fold's own rows, so a page served from it arrived with
/// `\u{2}`/`\u{3}` still in the body while the same rows drawn live were styled, and one
/// page older (served from the archive, which dresses) was styled again. Same rule as
/// `page`, one shape lower.
pub fn cached(messages: Vec<tazzina_core::window::Message>) -> Value {
    let rows: Vec<Value> = messages
        .into_iter()
        .map(|message| {
            let body = message.body.clone();
            let mut value = serde_json::to_value(&message).unwrap_or(Value::Null);
            if let Value::Object(map) = &mut value {
                if !body.trim().is_empty() {
                    map.insert(
                        "plain".into(),
                        Value::String(tazzina_core::mirc::plain(&body)),
                    );
                    map.insert(
                        "runs".into(),
                        serde_json::to_value(tazzina_core::mirc::parse(&body)).unwrap_or(Value::Null),
                    );
                }
            }
            value
        })
        .collect();
    Value::Array(rows)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(id: i64, over: Value) -> Value {
        let mut base = json!({
            "id": id,
            "network": "azzurra",
            "channel": "#tazzina",
            "server_time": 1_795_000_000,
        });
        if let (Value::Object(base), Value::Object(over)) = (&mut base, over) {
            base.extend(over);
        }
        base
    }

    #[test]
    fn a_page_reads_oldest_first_because_the_server_answers_newest_first() {
        let rows = vec![
            row(30, json!({ "kind": "privmsg", "sender": "vjt", "body": "c" })),
            row(29, json!({ "kind": "privmsg", "sender": "vjt", "body": "b" })),
            row(28, json!({ "kind": "privmsg", "sender": "vjt", "body": "a" })),
        ];
        let page = page(Some("vjt"), "azzurra/#tazzina", &rows);
        let bodies: Vec<&str> = page["messages"]
            .as_array()
            .unwrap()
            .iter()
            .map(|message| message["body"].as_str().unwrap())
            .collect();
        assert_eq!(bodies, vec!["a", "b", "c"]);
        // The count is the page's, not the survivors': a caller asking "was this full?"
        // must not ask for one more page than it needs.
        assert_eq!(page["count"], json!(3));
    }

    #[test]
    fn a_row_with_nothing_to_draw_is_not_in_the_page() {
        let rows = vec![
            // One per reconnect, with the host's name and no words.
            row(2, json!({ "kind": "server_event", "sender": "ergo.test" })),
            // A kind nobody knows, with no text: silence, not a line.
            row(3, json!({ "kind": "brand_new", "sender": "x" })),
            row(4, json!({ "kind": "join", "sender": "pippo" })),
        ];
        let page = page(Some("vjt"), "azzurra/$server", &rows);
        let ids: Vec<&str> = page["messages"]
            .as_array()
            .unwrap()
            .iter()
            .map(|message| message["id"].as_str().unwrap())
            .collect();
        assert_eq!(ids, vec!["4"]);
        // The page was three rows long, and that is what the caller is told.
        assert_eq!(page["count"], json!(3));
    }

    #[test]
    fn a_system_row_carries_its_event_and_no_words() {
        let rows = vec![row(7, json!({ "kind": "join", "sender": "pippo" }))];
        let page = page(Some("vjt"), "azzurra/#tazzina", &rows);
        let message = &page["messages"][0];
        assert_eq!(message["kind"], json!("system"));
        assert_eq!(message["body"], json!(""));
        assert_eq!(message["event"]["kind"], json!("join"));
        assert_eq!(message["event"]["sender"], json!("pippo"));
        assert_eq!(message["time"], json!(""));
        assert_eq!(message["at"], json!(1_795_000_000_000i64));
    }

    #[test]
    fn a_body_arrives_with_its_runs_already_resolved() {
        let rows = vec![row(
            8,
            json!({ "kind": "privmsg", "sender": "x", "body": "\u{2}forte\u{2}" }),
        )];
        let page = page(Some("vjt"), "azzurra/#tazzina", &rows);
        let message = &page["messages"][0];
        assert_eq!(message["plain"], json!("forte"));
        assert_eq!(message["runs"][0]["bold"], json!(true));
        // Own is the nick's comparison, and it is made here, once.
        assert_eq!(message["own"], json!(false));
    }

    #[test]
    fn an_encrypted_line_is_sealed_and_carries_the_msgid_that_pairs_it() {
        // The body of an encrypted row is the CTCP frame, not a sentence: drawn as text it
        // would put base64 in the channel. What travels instead is the msgid, which is what
        // the decrypted line (`landE2e`) is keyed by.
        let rows = vec![row(
            11,
            json!({ "kind": "privmsg", "sender": "pippo", "body": "\u{1}E2E MSG abc123 1/1 pippo vjt c2VncmV0bw==\u{1}" }),
        )];
        let page = page(Some("vjt"), "azzurra/#cifrata", &rows);
        let message = &page["messages"][0];
        assert_eq!(message["body"], json!(""));
        assert_eq!(message["event"]["kind"], json!("e2e_sealed"));
        assert_eq!(message["event"]["meta"]["msgid"], json!("abc123"));
        assert_eq!(message["wire"], json!("privmsg"));
    }

    #[test]
    fn the_echo_of_a_send_is_one_row_or_nothing() {
        let said = echo(
            Some("vjt"),
            "azzurra/#tazzina",
            &row(9, json!({ "kind": "privmsg", "sender": "vjt", "body": "ciao" })),
        );
        assert_eq!(said["row"]["body"], json!("ciao"));
        assert_eq!(said["row"]["own"], json!(true));

        let silent = echo(
            Some("vjt"),
            "azzurra/$server",
            &row(10, json!({ "kind": "server_event", "sender": "ergo.test" })),
        );
        assert_eq!(silent["row"], Value::Null);
    }
}
