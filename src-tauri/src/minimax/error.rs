//! Unified error type for every MiniMax call. Serializes to the webview so a
//! command's `Result<T, MiniMaxError>` surfaces as a structured error object.

use serde::Serialize;

#[derive(Debug, Serialize)]
#[serde(tag = "kind", content = "message")]
pub enum MiniMaxError {
    NoApiKey,
    #[serde(rename = "keychain")]
    Keychain(String),
    #[serde(rename = "http")]
    Http(String),
    #[serde(rename = "websocket")]
    WebSocket(String),
    #[serde(rename = "api")]
    Api { code: i64, message: String },
    #[serde(rename = "decode")]
    Decode(String),
    #[serde(rename = "other")]
    Other(String),
}

impl std::fmt::Display for MiniMaxError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::NoApiKey => write!(f, "no MiniMax API key configured"),
            Self::Keychain(m) => write!(f, "keychain error: {m}"),
            Self::Http(m) => write!(f, "http error: {m}"),
            Self::WebSocket(m) => write!(f, "websocket error: {m}"),
            Self::Api { code, message } => write!(f, "api error {code}: {message}"),
            Self::Decode(m) => write!(f, "invalid response: {m}"),
            Self::Other(m) => write!(f, "{m}"),
        }
    }
}

impl std::error::Error for MiniMaxError {}

impl From<reqwest::Error> for MiniMaxError {
    fn from(e: reqwest::Error) -> Self {
        Self::Http(e.to_string())
    }
}

impl From<serde_json::Error> for MiniMaxError {
    fn from(e: serde_json::Error) -> Self {
        Self::Decode(e.to_string())
    }
}

impl From<tokio_tungstenite::tungstenite::Error> for MiniMaxError {
    fn from(e: tokio_tungstenite::tungstenite::Error) -> Self {
        Self::WebSocket(e.to_string())
    }
}

impl From<keyring::Error> for MiniMaxError {
    fn from(e: keyring::Error) -> Self {
        Self::Keychain(e.to_string())
    }
}
