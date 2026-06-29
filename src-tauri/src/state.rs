//! Shared application state: the MiniMax API key and a reusable HTTP client.
//!
//! The key lives in the OS keychain (macOS Keychain / Windows Credential
//! Manager / Secret Service) via the `keyring` crate. It is loaded into memory
//! once at startup and held behind an `RwLock`; it is NEVER exposed to the
//! webview in plaintext — only a masked prefix is returned for display.

use std::sync::{Arc, RwLock};

use keyring::Entry;

use crate::minimax::error::MiniMaxError;

const KEYCHAIN_SERVICE: &str = "Lumio";
const KEYCHAIN_ACCOUNT: &str = "minimax-api-key";

pub struct AppState {
    /// Reused across all REST calls. rustls-tls, no OpenSSL dependency.
    pub http: reqwest::Client,
    key: Arc<RwLock<Option<String>>>,
}

impl AppState {
    /// Load the key from the keychain at startup (none if not yet configured).
    pub fn new() -> Self {
        let key = Entry::new(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT)
            .and_then(|e| e.get_password())
            .map(Some)
            .unwrap_or(None);

        Self {
            http: reqwest::Client::builder()
                .user_agent(concat!("Lumio/", env!("CARGO_PKG_VERSION")))
                .build()
                .expect("failed to build reqwest client"),
            key: Arc::new(RwLock::new(key)),
        }
    }

    /// Plaintext key for outgoing requests. Returns an error if unset so every
    /// command can surface "configure your API key" uniformly.
    pub fn require_key(&self) -> Result<String, MiniMaxError> {
        self.key
            .read()
            .map_err(|e| MiniMaxError::Other(format!("lock poisoned: {e}")))?
            .clone()
            .ok_or(MiniMaxError::NoApiKey)
    }

    /// `true` when a key is present, plus a masked prefix for the UI.
    pub fn status(&self) -> (bool, Option<String>) {
        let guard = self.key.read();
        let has = guard.as_ref().map(|g| g.is_some()).unwrap_or(false);
        let masked = guard
            .ok()
            .and_then(|g| g.as_ref().and_then(|k| mask_key(k)));
        (has, masked)
    }

    /// Persist a new key to the keychain and activate it for this session.
    pub fn set_key(&self, key: String) -> Result<(bool, Option<String>), MiniMaxError> {
        let entry = Entry::new(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT)
            .map_err(|e| MiniMaxError::Keychain(e.to_string()))?;
        entry
            .set_password(&key)
            .map_err(|e| MiniMaxError::Keychain(e.to_string()))?;
        let masked = mask_key(&key);
        *self
            .key
            .write()
            .map_err(|e| MiniMaxError::Other(format!("lock poisoned: {e}")))? = Some(key);
        Ok((true, masked))
    }

    /// Remove the key from the keychain and clear the in-memory copy.
    pub fn clear_key(&self) -> Result<(), MiniMaxError> {
        if let Ok(entry) = Entry::new(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT) {
            let _ = entry.delete_credential();
        }
        *self
            .key
            .write()
            .map_err(|e| MiniMaxError::Other(format!("lock poisoned: {e}")))? = None;
        Ok(())
    }
}

/// `sk-…3f2a`-style mask: first 3 and last 4 characters, never the middle.
fn mask_key(key: &str) -> Option<String> {
    if key.len() <= 8 {
        return Some("••••".to_string());
    }
    let bytes = key.as_bytes();
    let head = std::str::from_utf8(&bytes[..3]).unwrap_or("sk");
    let tail = std::str::from_utf8(&bytes[key.len() - 4..]).unwrap_or("");
    Some(format!("{head}…{tail}"))
}
