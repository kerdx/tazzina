//! The socket: Phoenix Channels over the system TLS stack.
//!
//! Two signals ride the upgrade request, and both are deliberate:
//!
//! - the **bearer in `Sec-WebSocket-Protocol`**, as `base64url.bearer.phx.<b64>`
//!   alongside `phoenix` — never in the URL, so the credential stays out of
//!   access logs. The `<b64>` part is the token **base64-encoded without
//!   padding**: Phoenix's transport runs `Base.decode64!(token, padding: false)`
//!   on it, so sending the raw token crashes the upgrade with an
//!   `ArgumentError` on the first `-` (a UUID has five). The prefix says
//!   "base64url" but the alphabet Phoenix decodes is the standard one.
//! - the **client protocol version in `client_proto`** on the query string.
//!   Omitting it is legal and means "treat me as current"; declaring a version
//!   below the server's floor is refused with **426**, which is a different
//!   failure from the **403** of a bad bearer.

use futures_util::stream::{SplitSink, SplitStream};
use futures_util::{SinkExt, StreamExt};
use thiserror::Error;
use tokio::net::TcpStream;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::HeaderValue;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::{connect_async, MaybeTlsStream, WebSocketStream};
use url::Url;

use crate::phoenix::{Frame, FrameError, VSN};

/// The bearer subprotocol prefix, as `GrappaWeb.UserSocket` expects it.
pub const BEARER_PREFIX: &str = "base64url.bearer.phx.";

/// `base64url.bearer.phx.<b64>, phoenix`, with `<b64>` the standard base64 of
/// the token, unpadded — the exact inverse of Phoenix's
/// `Base.decode64!(encoded_token, padding: false)`.
pub fn bearer_subprotocol(token: &str) -> String {
    use base64::Engine;
    let encoded = base64::engine::general_purpose::STANDARD_NO_PAD.encode(token.as_bytes());
    format!("{BEARER_PREFIX}{encoded}, phoenix")
}
pub const SUBPROTOCOL_HEADER: &str = "sec-websocket-protocol";

pub type Socket = WebSocketStream<MaybeTlsStream<TcpStream>>;
pub type Sink = SplitSink<Socket, Message>;
pub type Stream = SplitStream<Socket>;

#[derive(Debug, Error)]
pub enum WsError {
    #[error("the base url must be http or https, got `{0}`")]
    Scheme(String),
    #[error("invalid upgrade url: {0}")]
    Url(#[from] url::ParseError),
    #[error("invalid bearer header: {0}")]
    Header(String),
    #[error(transparent)]
    Handshake(#[from] tokio_tungstenite::tungstenite::Error),
    #[error(transparent)]
    Http(#[from] tokio_tungstenite::tungstenite::http::Error),
}

impl WsError {
    /// The HTTP status an upgrade was refused with, when the failure was an
    /// upgrade *response* rather than a transport fault. `403` is a bad
    /// bearer, `426` is the protocol floor, and a 5xx is the server refusing
    /// in a shape its own contract does not document.
    pub fn status(&self) -> Option<u16> {
        match self {
            WsError::Handshake(tokio_tungstenite::tungstenite::Error::Http(response)) => {
                Some(response.status().as_u16())
            }
            _ => None,
        }
    }
}

pub struct Connect<'a> {
    /// The instance base URL, `http(s)://host` — the same one the REST calls use.
    pub base: &'a Url,
    pub token: &'a str,
    /// Declare a protocol version; `None` means "treat me as current".
    pub client_proto: Option<u32>,
}

impl Connect<'_> {
    fn subprotocols(&self) -> String {
        bearer_subprotocol(self.token)
    }
}

/// `https://host` → `wss://host/socket/websocket?vsn=2.0.0[&client_proto=N]`.
pub fn upgrade_url(base: &Url, client_proto: Option<u32>) -> Result<Url, WsError> {
    let scheme = match base.scheme() {
        "http" => "ws",
        "https" => "wss",
        other => return Err(WsError::Scheme(other.to_string())),
    };
    let mut url = base.clone();
    url.set_scheme(scheme)
        .map_err(|_| WsError::Scheme(base.to_string()))?;
    url.set_path("/socket/websocket");
    url.set_query(None);
    {
        let mut query = url.query_pairs_mut();
        query.append_pair("vsn", VSN);
        if let Some(declared) = client_proto {
            query.append_pair("client_proto", &declared.to_string());
        }
    }
    Ok(url)
}

/// Open the multiplexed socket and hand back its two halves.
pub async fn connect(params: &Connect<'_>) -> Result<(Sink, Stream), WsError> {
    let url = upgrade_url(params.base, params.client_proto)?;
    let mut request = url.as_str().into_client_request()?;
    let value = HeaderValue::from_str(&params.subprotocols())
        .map_err(|error| WsError::Header(error.to_string()))?;
    request.headers_mut().insert(SUBPROTOCOL_HEADER, value);
    let (socket, _response) = connect_async(request).await?;
    Ok(socket.split())
}

pub async fn send(sink: &mut Sink, frame: &Frame) -> Result<(), WsError> {
    sink.send(Message::Text(frame.encode().into())).await?;
    Ok(())
}

/// Next decodable frame. `None` means the socket closed; transport failures
/// arrive as an `Err` so a caller can tell "closed" from "broken".
pub async fn next_frame(stream: &mut Stream) -> Option<Result<Frame, FrameError>> {
    loop {
        match stream.next().await? {
            Ok(Message::Text(text)) => return Some(Frame::decode(text.as_str())),
            Ok(Message::Binary(bytes)) => {
                return match std::str::from_utf8(&bytes) {
                    Ok(text) => Some(Frame::decode(text)),
                    Err(error) => Some(Err(FrameError::Transport(format!(
                        "non-utf8 frame: {error}"
                    )))),
                }
            }
            Ok(Message::Close(_)) => return None,
            Ok(_) => continue,
            Err(error) => return Some(Err(FrameError::Transport(error.to_string()))),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn base(url: &str) -> Url {
        Url::parse(url).unwrap()
    }

    #[test]
    fn the_upgrade_url_carries_vsn_and_the_declared_version() {
        let url = upgrade_url(&base("https://irc.sindro.me"), Some(1)).unwrap();
        assert_eq!(
            url.as_str(),
            "wss://irc.sindro.me/socket/websocket?vsn=2.0.0&client_proto=1"
        );
    }

    #[test]
    fn omitting_the_declaration_is_legal() {
        let url = upgrade_url(&base("http://127.0.0.1:4000/"), None).unwrap();
        assert_eq!(
            url.as_str(),
            "ws://127.0.0.1:4000/socket/websocket?vsn=2.0.0"
        );
    }

    #[test]
    fn a_base_path_is_replaced_not_appended() {
        // The transport path is fixed: a deployment behind /grappa is the
        // operator's proxy concern, not a query string baked into the url.
        let url = upgrade_url(&base("https://example.test/grappa/?x=1"), None).unwrap();
        assert_eq!(
            url.as_str(),
            "wss://example.test/socket/websocket?vsn=2.0.0"
        );
    }

    #[test]
    fn a_non_http_base_is_refused_before_dialling() {
        assert!(matches!(
            upgrade_url(&base("ftp://example.test"), None),
            Err(WsError::Scheme(_))
        ));
    }

    #[test]
    fn an_upgrade_refusal_keeps_its_status() {
        let response = tokio_tungstenite::tungstenite::http::Response::builder()
            .status(403)
            .body(None::<Vec<u8>>)
            .unwrap();
        let refused = WsError::Handshake(tokio_tungstenite::tungstenite::Error::Http(Box::new(
            response,
        )));
        assert_eq!(refused.status(), Some(403));
        assert_eq!(
            upgrade_url(&base("ftp://x"), None).unwrap_err().status(),
            None
        );
    }

    #[test]
    fn the_bearer_is_base64_encoded_and_unpadded() {
        // A UUID token is the case that used to crash the upgrade: its five
        // hyphens are not in the standard base64 alphabet Phoenix decodes.
        let token = "e57ff757-d7ee-494e-99fe-625d11c616e5";
        let header = bearer_subprotocol(token);
        let encoded = header
            .strip_prefix(BEARER_PREFIX)
            .and_then(|rest| rest.strip_suffix(", phoenix"))
            .expect("the header carries the prefix and the transport's subprotocol");

        assert!(!encoded.contains('-'), "standard base64 has no hyphen");
        assert!(!encoded.ends_with('='), "Phoenix decodes with padding: false");

        use base64::Engine;
        let decoded = base64::engine::general_purpose::STANDARD_NO_PAD
            .decode(encoded)
            .unwrap();
        assert_eq!(String::from_utf8(decoded).unwrap(), token);
    }

    #[test]
    fn the_transport_subprotocol_is_kept_beside_the_bearer() {
        let params = Connect {
            base: &base("https://example.test"),
            token: "abc.def.ghi",
            client_proto: None,
        };
        assert!(params.subprotocols().ends_with(", phoenix"));
    }
}
