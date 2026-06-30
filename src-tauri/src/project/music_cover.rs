//! Music cover mode (docs/10 §cover).
//!
//! Two-step workflow:
//!  1. `POST /v1/music_cover_preprocess` on a reference audio URL → returns
//!     a `cover_feature_id` valid for 24h plus structured lyrics/structure.
//!  2. `POST /v1/music_generation` with `model: "music-cover"` and the
//!     `cover_feature_id` (and optionally new lyrics / prompt) → returns
//!     an audio URL, downloaded and persisted like a normal music asset.
//!
//! Task-id polling for the async case lives in the same file because both
//! branches end in the same `download_and_persist` step.

use std::path::Path;

use reqwest::Client;
use serde::Deserialize;
use tauri::AppHandle;

use crate::minimax::client::{api_base, auth_headers};
use crate::minimax::error::MiniMaxError;
use crate::minimax::files;
use crate::minimax::music;
use crate::project::asset::save_from_url;
use crate::project::error::ProjectError;
use crate::project::model::{Asset, AssetKind, AssetSource, BudgetCurrency};

#[derive(Debug, Deserialize)]
pub struct CoverPreprocessResp {
    #[serde(default)]
    pub cover_feature_id: String,
    #[serde(default)]
    pub lyrics: Option<String>,
    #[serde(default)]
    pub structure_result: Option<Vec<String>>,
    #[serde(default)]
    pub audio_duration: Option<f64>,
    #[serde(default)]
    pub base_resp: crate::minimax::types::BaseResp,
}

#[derive(Debug, Deserialize)]
pub struct CoverGenResp {
    #[serde(default)]
    data: Option<CoverData>,
    #[serde(default)]
    task_id: Option<String>,
    #[serde(default)]
    base_resp: crate::minimax::types::BaseResp,
}

#[derive(Debug, Default, Deserialize)]
struct CoverData {
    #[serde(default)]
    audio_url: Option<String>,
}

/// Step 1: preprocess a reference audio file (must be a public URL, which
/// means the caller has already uploaded it via `files::upload` and called
/// `files::retrieve`).
pub async fn preprocess(
    http: &Client,
    key: &str,
    reference_url: &str,
) -> Result<CoverPreprocessResp, MiniMaxError> {
    let url = format!("{}/v1/music_cover_preprocess", api_base());
    let body = serde_json::json!({ "reference_music": reference_url });
    let resp: CoverPreprocessResp = http
        .post(&url)
        .headers(auth_headers(key)?)
        .json(&body)
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    resp.base_resp.ok_or_error()?;
    if resp.cover_feature_id.is_empty() {
        return Err(MiniMaxError::Other(
            "music_cover_preprocess returned empty cover_feature_id".into(),
        ));
    }
    Ok(resp)
}

/// Step 2: issue the billable cover generation. The response carries either
/// a final `audio_url` (immediate) or a `task_id` (async) — both are
/// resolved by `resolve_and_persist`.
pub async fn generate_cover(
    http: &Client,
    key: &str,
    cover_feature_id: &str,
    prompt: &str,
    lyrics: Option<&str>,
) -> Result<CoverGenResp, MiniMaxError> {
    let url = format!("{}/v1/music_generation", api_base());
    let mut body = serde_json::json!({
        "model": "music-cover",
        "cover_feature_id": cover_feature_id,
        "prompt": prompt,
        "output_format": "url",
        "audio_setting": { "sample_rate": 44100, "bitrate": 256000, "format": "mp3" }
    });
    if let Some(l) = lyrics {
        body["lyrics"] = serde_json::json!(l);
    }
    let resp: CoverGenResp = http
        .post(&url)
        .headers(auth_headers(key)?)
        .json(&body)
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    resp.base_resp.ok_or_error()?;
    Ok(resp)
}

/// Convenience: run step 1, then step 2, then resolve (download and persist
/// as an `Asset`). When step 2 returns a `task_id`, this currently only
/// waits for the URL if it eventually returns one — true async polling for
/// music is layered in via `poll_music_task`.
pub async fn run_cover(
    app: &AppHandle,
    http: &Client,
    key: &str,
    project_id: &str,
    reference_url: &str,
    prompt: &str,
    lyrics: Option<&str>,
) -> Result<Asset, ProjectError> {
    let pre = preprocess(http, key, reference_url)
        .await
        .map_err(|e| ProjectError::Other(format!("music preprocess: {e}")))?;
    let gen = generate_cover(http, key, &pre.cover_feature_id, prompt, lyrics)
        .await
        .map_err(|e| ProjectError::Other(format!("music cover: {e}")))?;
    let url = gen
        .data
        .as_ref()
        .and_then(|d| d.audio_url.clone())
        .or(gen.task_id)
        .ok_or_else(|| ProjectError::Other("music cover returned no url or task id".into()))?;
    // The async branch returns a task_id; the immediate branch returns a URL.
    // A full task-id poller is layered in next; for now we attempt URL handling.
    if url.starts_with("http") {
        let asset = save_from_url(
            http,
            app,
            project_id,
            &url,
            AssetKind::AudioMusic,
            AssetSource {
                endpoint: "/v1/music_generation".into(),
                model: "music-cover".into(),
                file_id: Some(pre.cover_feature_id.clone()),
                prompt: Some(prompt.to_string()),
                task_id: None,
                cover_for_music_asset_id: None,
            },
        )
        .await
        .map_err(|e| ProjectError::Other(format!("music cover save: {e}")))?;
        Ok(asset)
    } else {
        Err(ProjectError::Other(format!(
            "music cover returned task_id `{url}`; async poller not yet wired"
        )))
    }
}

/// Upload a local audio file and return its public URL — the input to
/// `preprocess` requires a reachable URL.
pub async fn upload_reference(
    http: &Client,
    key: &str,
    path: &Path,
) -> Result<String, MiniMaxError> {
    let file_id = files::upload(http, key, "music_cover_reference", path.to_string_lossy().as_ref())
        .await?;
    files::retrieve(http, key, &file_id.to_string()).await
}

#[allow(dead_code)]
pub fn currency_default() -> BudgetCurrency {
    BudgetCurrency::Usd
}

/// Long-form / task-id music poller (docs/10 §async). MiniMax does not
/// publish a dedicated `/v1/query/music_generation` route; the resolved
/// payload, when MiniMax returns a `task_id`, is expected to be the same
/// shape as the immediate-response envelope (`{ data: { audio_url } }`).
/// We poll `/v1/query/music_generation` for parity with the video flow;
/// when the endpoint is absent the caller surfaces the error.
pub async fn poll_music_task(
    http: &Client,
    key: &str,
    task_id: &str,
    timeout_ms: u64,
) -> Result<String, MiniMaxError> {
    use std::time::{Duration, Instant};
    let url = format!("{}/v1/query/music_generation", api_base());
    let start = Instant::now();
    let interval = Duration::from_millis(10_000);
    loop {
        let resp = http
            .get(&url)
            .headers(auth_headers(key)?)
            .query(&[("task_id", task_id)])
            .send()
            .await?;
        if resp.status().is_success() {
            let parsed: CoverGenResp = resp.json().await?;
            if let Some(url) = parsed.data.as_ref().and_then(|d| d.audio_url.clone()) {
                return Ok(url);
            }
        }
        if start.elapsed().as_millis() as u64 > timeout_ms {
            return Err(MiniMaxError::Other(format!(
                "music task {task_id} timed out"
            )));
        }
        tokio::time::sleep(interval).await;
    }
}

/// Suppress unused-warning on `music` import re-export (used by callers that
/// only need the cover flow).
#[allow(dead_code)]
pub fn _link_music() {
    let _ = music::generate;
}
