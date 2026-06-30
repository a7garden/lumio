//! Long-form speech synthesis (≤ 1M chars, async, docs/09).
//!
//! Flow:
//!   POST /v1/t2a_async_v2  →  task_id
//!   GET  /v1/query/t2a_async_v2?task_id=…  (poll until success/file_id)
//!   GET  /v1/files/retrieve?file_id=…  →  download_url
//!   download bytes → save as audio-speech asset

use std::path::Path;
use std::time::{Duration, Instant};

use reqwest::Client;
use serde::Deserialize;
use tauri::{AppHandle, Emitter};
use uuid::Uuid;

use crate::minimax::client::{api_base, auth_headers};
use crate::minimax::files;
use crate::minimax::speech;
use crate::project::asset::save_from_url;
use crate::project::error::ProjectError;
use crate::project::model::{Asset, AssetKind, AssetSource};
use crate::project::orchestrator::SpeechProgressEvent;

#[derive(Debug, Deserialize)]
struct AsyncTaskResp {
    #[serde(default)]
    status: String,
    #[serde(default)]
    file_id: Option<String>,
    #[serde(default)]
    base_resp: crate::minimax::types::BaseResp,
}

const POLL_INTERVAL: Duration = Duration::from_millis(8_000);
const DEFAULT_TIMEOUT: Duration = Duration::from_secs(30 * 60);

/// Submit a long-form TTS task; returns the task_id (caller polls).
pub async fn submit(
    http: &Client,
    key: &str,
    text: &str,
    voice_id: &str,
    model: Option<&str>,
) -> Result<String, ProjectError> {
    let req = speech::SpeechRequest {
        text: text.to_string(),
        voice_id: voice_id.to_string(),
        model: model.map(|s| s.to_string()),
        speed: None,
        pitch: None,
        vol: None,
        english_normalization: None,
        long_form: Some(true),
    };
    speech::create_async(http, key, &req)
        .await
        .map_err(|e| ProjectError::Other(format!("speech async: {e}")))
}

async fn poll_until_done(
    app: &AppHandle,
    http: &Client,
    key: &str,
    task_id: &str,
    project_id: &str,
    timeout: Duration,
) -> Result<String, ProjectError> {
    let url = format!("{}/v1/query/t2a_async_v2", api_base());
    let start = Instant::now();
    loop {
        let resp: AsyncTaskResp = http
            .get(&url)
            .headers(auth_headers(key).map_err(|e| ProjectError::Other(format!("auth: {e}")))?)
            .query(&[("task_id", task_id)])
            .send()
            .await
            .map_err(|e| ProjectError::Other(format!("speech poll: {e}")))?
            .error_for_status()
            .map_err(|e| ProjectError::Other(format!("speech poll status: {e}")))?
            .json()
            .await
            .map_err(|e| ProjectError::Other(format!("speech poll parse: {e}")))?;
        resp.base_resp.ok_or_error().map_err(|e| ProjectError::Other(format!("{e}")))?;
        let s = resp.status.to_ascii_lowercase();
        let _ = app.emit(
            "minimax://speech-progress",
            SpeechProgressEvent {
                task_id: task_id.into(),
                project_id: project_id.into(),
                status: resp.status.clone(),
            },
        );
        if s == "success" || s == "done" {
            return resp.file_id.ok_or_else(|| {
                ProjectError::Other("speech task succeeded but no file_id".into())
            });
        }
        if s == "fail" || s == "failed" {
            return Err(ProjectError::Other(format!(
                "speech task failed: status={}",
                resp.status
            )));
        }
        if start.elapsed() > timeout {
            return Err(ProjectError::Other(format!(
                "speech task {task_id} timed out"
            )));
        }
        tokio::time::sleep(POLL_INTERVAL).await;
    }
}

/// Full long-form flow: submit → poll → download → persist as asset.
pub async fn run(
    app: &AppHandle,
    http: &Client,
    key: &str,
    project_id: &str,
    text: &str,
    voice_id: &str,
    model: Option<&str>,
) -> Result<Asset, ProjectError> {
    let task_id = submit(http, key, text, voice_id, model).await?;
    let _ = app.emit(
        "minimax://speech-progress",
        SpeechProgressEvent {
            task_id: task_id.clone(),
            project_id: project_id.into(),
            status: "queued".into(),
        },
    );
    let file_id = poll_until_done(app, http, key, &task_id, project_id, DEFAULT_TIMEOUT).await?;
    let url = files::retrieve(http, key, &file_id)
        .await
        .map_err(|e| ProjectError::Other(format!("speech file retrieve: {e}")))?;
    let source = AssetSource {
        endpoint: "/v1/t2a_async_v2".into(),
        model: model.unwrap_or("speech-2.8-hd").to_string(),
        file_id: Some(file_id.clone()),
        prompt: Some(text.to_string()),
        task_id: Some(task_id),
        cover_for_music_asset_id: None,
    };
    save_from_url(http, app, project_id, &url, AssetKind::AudioSpeech, source)
        .await
        .map_err(|e| ProjectError::Other(format!("speech save: {e}")))
}

#[allow(dead_code)]
pub fn local_temp_id() -> String {
    Uuid::new_v4().to_string()
}

#[allow(dead_code)]
pub fn has_local_audio(path: &Path) -> bool {
    path.exists()
}
