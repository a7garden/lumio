//! Shared application state: the MiniMax API key and a reusable HTTP client.
//!
//! The key lives in a local TOML file (`$APPDATA/lumio/secrets.toml`) — NOT the
//! OS keychain. The keychain approach was unreliable under unsigned `tauri dev`
//! rebuilds on macOS: `keyring` 3.x opened an ephemeral keychain whose entries
//! vanished on restart, so "key disappears after relaunch" was the default dev
//! experience. A plain file is predictable, easy to back up, and portable.
//!
//! The file is written with `0600` permissions on Unix so the plaintext key is
//! owner-only. It is loaded into memory once at startup and held behind a
//! `RwLock`; it is NEVER exposed to the webview in plaintext — only a masked
//! prefix is returned for display.

use std::path::{Path, PathBuf};
use std::sync::{Arc, RwLock};

use serde::{Deserialize, Serialize};

use crate::minimax::error::MiniMaxError;

pub struct AppState {
    /// Reused across all REST calls. rustls-tls, no OpenSSL dependency.
    pub http: reqwest::Client,
    key: Arc<RwLock<Option<String>>>,
    /// Absolute path to the TOML secrets file (`$APPDATA/lumio/secrets.toml`).
    /// Resolved from `app.path().app_data_dir()` in `lib.rs::setup`.
    config_path: PathBuf,
}

/// On-disk shape of `secrets.toml`. Extensible: future secrets slot in as new
/// sections without touching the API-key flow.
#[derive(Serialize, Deserialize, Default)]
struct SecretsFile {
    #[serde(default)]
    minimax: MinimaxSection,
}

#[derive(Serialize, Deserialize, Default)]
struct MinimaxSection {
    /// `None` / absent means "not yet configured".
    #[serde(skip_serializing_if = "Option::is_none")]
    api_key: Option<String>,
}

impl AppState {
    /// Load the key from `secrets.toml` at startup (none if not yet configured
    /// or the file is missing). `config_path` is resolved by the caller from
    /// `app.path().app_data_dir()`.
    pub fn new(config_path: PathBuf) -> Self {
        let key = load_key(&config_path);
        Self {
            http: reqwest::Client::builder()
                .user_agent(concat!("Lumio/", env!("CARGO_PKG_VERSION")))
                .build()
                .expect("failed to build reqwest client"),
            key: Arc::new(RwLock::new(key)),
            config_path,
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

    /// Persist a new key to `secrets.toml` and activate it for this session.
    /// The file write happens before the in-memory copy is updated, so the two
    /// can never diverge.
    pub fn set_key(&self, key: String) -> Result<(bool, Option<String>), MiniMaxError> {
        store_key(&self.config_path, Some(&key))?;
        let masked = mask_key(&key);
        *self
            .key
            .write()
            .map_err(|e| MiniMaxError::Other(format!("lock poisoned: {e}")))? = Some(key);
        Ok((true, masked))
    }

    /// Remove the key from `secrets.toml` and clear the in-memory copy.
    /// A failed file rewrite is logged but does not block forgetting the key
    /// in-memory, matching the old clear semantics.
    pub fn clear_key(&self) -> Result<(), MiniMaxError> {
        if let Err(e) = store_key(&self.config_path, None) {
            tracing::warn!(error = %e, "secrets.toml rewrite on clear failed");
        }
        *self
            .key
            .write()
            .map_err(|e| MiniMaxError::Other(format!("lock poisoned: {e}")))? = None;
        Ok(())
    }
}

/// Read the api key from the TOML file. Missing file / missing key collapse to
/// `None` (first-run-friendly); parse/read failures are logged loud so a
/// corrupt file is distinguishable from "never configured".
fn load_key(path: &Path) -> Option<String> {
    let contents = match std::fs::read_to_string(path) {
        Ok(c) => c,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return None,
        Err(e) => {
            tracing::warn!(
                error = %e, path = %path.display(),
                "secrets.toml read failed; starting with no api key"
            );
            return None;
        }
    };
    match toml::from_str::<SecretsFile>(&contents) {
        Ok(f) => f.minimax.api_key.filter(|k| !k.trim().is_empty()),
        Err(e) => {
            tracing::warn!(
                error = %e, path = %path.display(),
                "secrets.toml parse failed; starting with no api key (NOT missing-file — investigate root cause)"
            );
            None
        }
    }
}

/// Serialize the full `SecretsFile` and write it atomically with owner-only
/// permissions. `Some` writes the key; `None` writes a file with the key absent
/// (preserving the `[minimax]` section for any future fields).
fn store_key(path: &Path, key: Option<&str>) -> Result<(), MiniMaxError> {
    let file = SecretsFile {
        minimax: MinimaxSection {
            api_key: key.map(|k| k.to_string()),
        },
    };
    let contents = toml::to_string_pretty(&file)
        .map_err(|e| MiniMaxError::Storage(e.to_string()))?;

    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| MiniMaxError::Storage(format!("create dir {}: {e}", parent.display())))?;
    }

    // Atomic write: stage to a sibling temp file, lock down perms, then rename.
    let tmp = path.with_extension("toml.tmp");
    std::fs::write(&tmp, &contents)
        .map_err(|e| MiniMaxError::Storage(format!("write {}: {e}", tmp.display())))?;
    set_owner_only(&tmp)?;
    std::fs::rename(&tmp, path)
        .map_err(|e| MiniMaxError::Storage(format!("rename {}: {e}", path.display())))?;
    // Rename preserves inode perms, but re-apply defensively.
    set_owner_only(path)?;
    Ok(())
}

/// Restrict a file to owner-read/write on Unix (`0600`). No-op elsewhere
/// (Windows ACLs default to user-private under %APPDATA%).
#[cfg(unix)]
fn set_owner_only(path: &Path) -> Result<(), MiniMaxError> {
    use std::os::unix::fs::PermissionsExt;
    let mut perms = std::fs::metadata(path)
        .map_err(|e| MiniMaxError::Storage(format!("stat {}: {e}", path.display())))?
        .permissions();
    perms.set_mode(0o600);
    std::fs::set_permissions(path, perms)
        .map_err(|e| MiniMaxError::Storage(format!("chmod {}: {e}", path.display())))?;
    Ok(())
}

#[cfg(not(unix))]
fn set_owner_only(_path: &Path) -> Result<(), MiniMaxError> {
    Ok(())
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

#[cfg(test)]
mod tests {
    use super::*;

    fn fresh_path() -> PathBuf {
        // Mirror render.rs::fresh_dir convention. process-id scoped so
        // parallel `cargo test` runs don't collide.
        std::env::temp_dir().join(format!(
            "lumio-state-test-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4()
        ))
    }

    #[test]
    fn set_key_then_new_instance_loads_it() {
        // The regression this guards: under the old keychain backend the key
        // vanished across "restarts". A fresh AppState over the same path
        // must observe the persisted key.
        let path = fresh_path();
        let state = AppState::new(path.clone());
        assert!(!state.status().0, "new store must start empty");

        let (ok, masked) = state
            .set_key("sk-test-0123456789abcdef".into())
            .expect("set_key");
        assert!(ok);
        assert_eq!(masked.as_deref(), Some("sk-…cdef"));

        let reloaded = AppState::new(path.clone());
        assert_eq!(
            reloaded.status().0,
            true,
            "key must survive across AppState instances (the original bug)"
        );
        assert_eq!(
            reloaded.require_key().unwrap(),
            "sk-test-0123456789abcdef"
        );

        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn written_file_is_owner_only_on_unix() {
        let path = fresh_path();
        let state = AppState::new(path.clone());
        state.set_key("sk-owner-only-test-12345".into()).unwrap();

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&path).unwrap().permissions().mode();
            assert_eq!(
                mode & 0o777,
                0o600,
                "secrets.toml must be owner-only (0600), got {:o}",
                mode
            );
        }

        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn clear_key_persists_absence() {
        let path = fresh_path();
        let state = AppState::new(path.clone());
        state.set_key("sk-to-be-cleared-abcdef".into()).unwrap();
        state.clear_key().unwrap();

        let reloaded = AppState::new(path.clone());
        assert!(!reloaded.status().0, "clear_key must persist");
        assert!(reloaded.require_key().is_err());

        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn missing_or_blank_key_loads_as_none() {
        // No file at all.
        let missing = fresh_path();
        assert!(!AppState::new(missing.clone()).status().0);

        // File exists but the key is whitespace-only → treated as unset so a
        // stray blank line can't masquerade as "configured".
        std::fs::write(&missing, "[minimax]\napi_key = \"   \"\n").unwrap();
        assert!(!AppState::new(missing.clone()).status().0);

        let _ = std::fs::remove_file(&missing);
    }

    #[test]
    fn written_file_is_valid_toml_with_minimax_section() {
        let path = fresh_path();
        let state = AppState::new(path.clone());
        state.set_key("sk-toml-shape-0123456789".into()).unwrap();

        let raw = std::fs::read_to_string(&path).unwrap();
        let parsed: SecretsFile = toml::from_str(&raw).expect("file must be valid TOML");
        assert_eq!(
            parsed.minimax.api_key.as_deref(),
            Some("sk-toml-shape-0123456789")
        );

        let _ = std::fs::remove_file(&path);
    }
}
