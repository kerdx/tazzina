//! Protocol floors, compared and never equalled.
//!
//! grappa has two numbers and they mean different things: `protocol_version` is
//! what the server speaks *now*, `min_protocol_version` is the only value that
//! can refuse a client. `protocol_version` moves on every wire-shape change,
//! including additive ones, so a client tests `>= N` for the newest feature it
//! requires and never `== N` — and it must never gate on the release `version`
//! string.

use serde::Deserialize;

#[derive(Debug, Clone, Deserialize, PartialEq)]
pub struct ServerConfig {
    pub server: String,
    pub version: String,
    pub protocol_version: u32,
    pub min_protocol_version: u32,
    /// Absent before the 2026-08-14 server. When present and not `aes128gcm`,
    /// the server cannot deliver a self-contained encrypted push payload.
    #[serde(default)]
    pub push_content_encoding: Option<String>,
}

/// A wire feature this client relies on, with the protocol version that
/// introduced it. Reading one of these fields without checking `since` is the
/// request-lying-to-yourself bug the protocol's own notes describe.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Feature {
    pub name: &'static str,
    pub since: u32,
}

pub const FEATURES: &[Feature] = &[
    Feature {
        name: "presence muting as a channel-topic join param",
        since: 7,
    },
    Feature {
        name: "inbound DCC offer prompts",
        since: 19,
    },
    Feature {
        name: "the per-network DCC auto-accept switch",
        since: 22,
    },
    Feature {
        name: "dm_with on scrollback rows",
        since: 36,
    },
    Feature {
        name: "end-to-end encrypted channel messages",
        since: 63,
    },
];

impl ServerConfig {
    pub fn speaks(&self, since: u32) -> bool {
        self.protocol_version >= since
    }

    /// The features this server is too old for. Empty on any recent server.
    pub fn missing(&self) -> Vec<Feature> {
        FEATURES
            .iter()
            .copied()
            .filter(|feature| !self.speaks(feature.since))
            .collect()
    }

    /// Whether a client declaring `declared` would be refused at the socket.
    pub fn accepts_client_declaring(&self, declared: u32) -> bool {
        declared >= self.min_protocol_version
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const LIVE: &str = r#"{"server":"grappa","version":"1.7.0","protocol_version":68,"min_protocol_version":1,"push_content_encoding":"aes128gcm"}"#;

    #[test]
    fn the_live_config_endpoint_decodes() {
        let config: ServerConfig = serde_json::from_str(LIVE).unwrap();
        assert_eq!(config.server, "grappa");
        assert_eq!(config.protocol_version, 68);
        assert_eq!(config.min_protocol_version, 1);
        assert_eq!(config.push_content_encoding.as_deref(), Some("aes128gcm"));
        assert!(config.missing().is_empty());
    }

    #[test]
    fn an_old_server_answers_without_the_push_capability() {
        let config: ServerConfig =
            serde_json::from_str(r#"{"server":"grappa","version":"1.0.0","protocol_version":5,"min_protocol_version":1}"#)
                .unwrap();
        assert_eq!(config.push_content_encoding, None);
        assert_eq!(
            config.missing().iter().map(|f| f.since).collect::<Vec<_>>(),
            vec![7, 19, 22, 36, 63]
        );
    }

    #[test]
    fn the_floor_is_the_only_number_that_refuses() {
        let config: ServerConfig = serde_json::from_str(LIVE).unwrap();
        assert!(!config.accepts_client_declaring(0));
        assert!(config.accepts_client_declaring(1));
        // No upper bound exists: a client ahead of the server is accepted.
        assert!(config.accepts_client_declaring(99));
    }

    #[test]
    fn a_server_ahead_of_us_is_still_usable() {
        let config = ServerConfig {
            server: "grappa".into(),
            version: "9.9.9".into(),
            protocol_version: 500,
            min_protocol_version: 1,
            push_content_encoding: None,
        };
        // Whatever this build requires of 68, a 500-speaks server meets.
        assert!(config.speaks(68));
        assert!(config.speaks(500));
        assert!(config.missing().is_empty());
        // And there is no upper bound: a client ahead of the server is let in.
        assert!(config.accepts_client_declaring(501));
    }
}
