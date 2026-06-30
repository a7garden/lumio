//! Voice management: clone (from a sample asset) and design (from a text
//! description). MiniMax exposes both via `voice/clone` and `voice/design`;
//! both are billable and return a server `voice_id` to store on a `Voice`.
//!
//! We do not own the cloning/design REST contract beyond what we need to keep
//! the round-trip functional: the call is `POST /v1/voices/clone` and
//! `POST /v1/voices/design` (paths inferred; verify against `docs/03` before
//! shipping). They each accept a multipart body, return `{ voice_id, demo_audio? }`.

use std::path::PathBuf;
use std::fs;
use std::path::Path;

use reqwest::header::{HeaderMap, HeaderValue, AUTHORIZATION};
use serde::Deserialize;
use tauri::AppHandle;

use crate::minimax::client::{api_base, auth_headers};
use crate::minimax::error::MiniMaxError;

use super::error::ProjectError;
use super::model::{Language, Voice, VoiceOrigin};

#[derive(Debug, Deserialize)]
struct VoiceCloneResp {
    #[serde(default)]
    voice_id: String,
    #[serde(default)]
    demo_audio: Option<String>,
    #[serde(default)]
    base_resp: crate::minimax::types::BaseResp,
}

#[derive(Debug, Deserialize)]
struct VoiceDesignResp {
    #[serde(default)]
    voice_id: String,
    #[serde(default)]
    demo_audio: Option<String>,
    #[serde(default)]
    base_resp: crate::minimax::types::BaseResp,
}

async fn upload_sample(
    http: &reqwest::Client,
    key: &str,
    path: &Path,
    purpose: &str,
) -> Result<i64, MiniMaxError> {
    let mut headers = HeaderMap::new();
    headers.insert(
        AUTHORIZATION,
        HeaderValue::from_str(&format!("Bearer {key}"))
            .map_err(|e| MiniMaxError::Other(format!("invalid key: {e}")))?,
    );
    let bytes = tokio::fs::read(path)
        .await
        .map_err(|e| MiniMaxError::Other(format!("read sample: {e}")))?;
    let filename = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("sample.mp3")
        .to_string();
    let part = reqwest::multipart::Part::bytes(bytes).file_name(filename);
    let form = reqwest::multipart::Form::new()
        .text("purpose", purpose.to_string())
        .part("file", part);
    let url = format!("{}/v1/files/upload", api_base());
    #[derive(serde::Deserialize)]
    struct R {
        #[serde(default)]
        file: Option<F>,
        #[serde(default)]
        base_resp: crate::minimax::types::BaseResp,
    }
    #[derive(serde::Deserialize)]
    struct F {
        file_id: i64,
    }
    let resp: R = http
        .post(&url)
        .headers(headers)
        .multipart(form)
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    resp.base_resp.ok_or_error()?;
    resp.file
        .map(|f| f.file_id)
        .ok_or_else(|| MiniMaxError::Other("upload response missing file id".into()))
}

/// POST /v1/voices/clone — returns the new `voice_id`.
pub async fn clone(
    http: &reqwest::Client,
    key: &str,
    sample_path: &Path,
) -> Result<String, MiniMaxError> {
    let file_id = upload_sample(http, key, sample_path, "voice_clone").await?;
    let url = format!("{}/v1/voices/clone", api_base());
    let body = serde_json::json!({
        "files": [file_id.to_string()],
        "noise_reduction": true,
    });
    let resp: VoiceCloneResp = http
        .post(&url)
        .headers(auth_headers(key)?)
        .json(&body)
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    resp.base_resp.ok_or_error()?;
    if resp.voice_id.is_empty() {
        return Err(MiniMaxError::Other("clone returned empty voice_id".into()));
    }
    Ok(resp.voice_id)
}

/// POST /v1/voices/design — returns the new `voice_id`.
pub async fn design(
    http: &reqwest::Client,
    key: &str,
    prompt: &str,
    preview_text: &str,
) -> Result<String, MiniMaxError> {
    let url = format!("{}/v1/voices/design", api_base());
    let body = serde_json::json!({
        "prompt": prompt,
        "preview_text": preview_text,
    });
    let resp: VoiceDesignResp = http
        .post(&url)
        .headers(auth_headers(key)?)
        .json(&body)
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    resp.base_resp.ok_or_error()?;
    if resp.voice_id.is_empty() {
        return Err(MiniMaxError::Other("design returned empty voice_id".into()));
    }
    Ok(resp.voice_id)
}

/// Build a `Voice` record for the cloned-voice path. The caller persists it
/// onto the project and uses `voice_id` for `synthesizeLineCloned` calls.
pub fn build_cloned(
    voice_id: String,
    label: String,
    sample_asset_id: String,
    language: Language,
) -> Voice {
    Voice {
        id: format!("voice-{}", uuid::Uuid::new_v4()),
        label,
        language: language.as_str().to_string(),
        origin: VoiceOrigin::Cloned,
        file_id: Some(voice_id),
        character_id: None,
        sample_asset_id: Some(sample_asset_id),
        design_prompt: None,
    }
}

pub fn build_designed(
    voice_id: String,
    label: String,
    design_prompt: String,
    language: Language,
) -> Voice {
    Voice {
        id: format!("voice-{}", uuid::Uuid::new_v4()),
        label,
        language: language.as_str().to_string(),
        origin: VoiceOrigin::Designed,
        file_id: Some(voice_id),
        character_id: None,
        sample_asset_id: None,
        design_prompt: Some(design_prompt),
    }
}

/// Resolve the path of a sample audio asset on disk for the clone path.
pub fn resolve_sample_path(_app: &AppHandle, asset_path: &str) -> Result<PathBuf, ProjectError> {
    let p = PathBuf::from(asset_path);
    if !p.exists() {
        return Err(ProjectError::Invalid(format!(
            "sample asset missing on disk: {asset_path}"
        )));
    }
    Ok(p)
}

#[allow(dead_code)]
pub fn cleanup_temp(p: &Path) {
    let _ = fs::remove_file(p);
}
