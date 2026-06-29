//! Base URLs and a tiny helper for authenticated requests.
//!
//! MiniMax exposes a global host (`api.minimax.io`) and a China host
//! (`api.minimaxi.com`). The host is configurable per request via the
//! `LUMIO_MINIMAX_HOST` env var; the global host is the default.

use reqwest::header::{HeaderMap, HeaderValue, AUTHORIZATION};

use crate::minimax::error::MiniMaxError;

/// Global host (default). China deployments override with `api.minimaxi.com`.
pub fn api_base() -> String {
    std::env::var("LUMIO_MINIMAX_HOST").unwrap_or_else(|_| "https://api.minimax.io".into())
}

/// WebSocket host for synchronous TTS.
pub fn ws_base() -> String {
    std::env::var("LUMIO_MINIMAX_WS_HOST")
        .unwrap_or_else(|_| "wss://api.minimax.io".into())
}

/// Headers carrying the bearer API key for REST calls.
pub fn auth_headers(key: &str) -> Result<HeaderMap, MiniMaxError> {
    let mut headers = HeaderMap::new();
    let value = HeaderValue::from_str(&format!("Bearer {key}"))
        .map_err(|e| MiniMaxError::Other(format!("invalid key characters: {e}")))?;
    headers.insert(AUTHORIZATION, value);
    headers.insert(
        reqwest::header::CONTENT_TYPE,
        HeaderValue::from_static("application/json"),
    );
    Ok(headers)
}
