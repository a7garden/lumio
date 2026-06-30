//! Background poller + event emission for long-running pipeline phases.
//!
//! The backend owns the **task lifecycle** for video generation and the
//! **asset persistence** for the resulting clip. The frontend owns the
//! **shot-state writes** (shot.status / shot.clipAssetId) so the project's
//! own write-through store doesn't race a backend write — both writers
//! converge on `project.json`, but only the frontend updates *shot* fields
//! because that's where `useProjects.persistCurrent` lives.
//!
//! Events this module emits:
//!  - `minimax://video-task`     — `{taskId, projectId, status, assetId?, errorMessage?}`
//!  - `minimax://speech-progress`— `{taskId, projectId, status}`
//!  - `minimax://usage-recorded` — emitted by `ledger::record` on Success.
//!
//! The webview subscribes once in each view (shots / speech) to update
//! local state without polling.

use std::time::Duration;

use reqwest::Client;
use serde::Serialize;
use tauri::{AppHandle, Emitter};

use crate::minimax::client::{api_base, auth_headers};
use crate::minimax::files;
use crate::minimax::video;
use crate::project::asset::save_from_url;
use crate::project::ledger;
use crate::project::model::{AssetKind, AssetSource};
use crate::project::pricing;

const VIDEO_POLL_INTERVAL: Duration = Duration::from_secs(10);
const VIDEO_POLL_TIMEOUT: Duration = Duration::from_secs(30 * 60);
const SPEECH_POLL_INTERVAL: Duration = Duration::from_secs(8);

/// Event payload for shot generation progress. Carries `projectId` so
/// the frontend can route the event to the right project's store, but
/// no `shotId` — the caller already knew which shot this task belongs to.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoTaskEvent {
    pub task_id: String,
    pub project_id: String,
    pub status: String,
    pub asset_id: Option<String>,
    pub error_message: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeechProgressEvent {
    pub task_id: String,
    pub project_id: String,
    pub status: String,
}

/// Fire-and-forget video poller. Pushes events for every status flip,
/// downloads the clip on `Success`, persists it into the project's
/// `assets/vid/` directory, debits the ledger, and emits the terminal
/// `Success` event with the persisted asset id. The frontend correlates
/// the task id back to its shot row in its own store.
pub fn spawn_video_poll(
    app: AppHandle,
    http: Client,
    key: String,
    project_id: String,
    task_id: String,
    prompt: String,
    model: String,
) {
    tauri::async_runtime::spawn(async move {
        let start = std::time::Instant::now();
        loop {
            let task = match video::query(&http, &key, &task_id).await {
                Ok(t) => t,
                Err(e) => {
                    let _ = app.emit(
                        "minimax://video-task",
                        &VideoTaskEvent {
                            task_id: task_id.clone(),
                            project_id: project_id.clone(),
                            status: "Fail".into(),
                            asset_id: None,
                            error_message: Some(format!("poll failed: {e}")),
                        },
                    );
                    return;
                }
            };
            let _ = app.emit(
                "minimax://video-task",
                &VideoTaskEvent {
                    task_id: task_id.clone(),
                    project_id: project_id.clone(),
                    status: task.status.clone(),
                    asset_id: task.asset_id.clone(),
                    error_message: task.error_message.clone(),
                },
            );
            match task.status.as_str() {
                "Success" => {
                    finish_video_success(
                        &app,
                        &http,
                        &key,
                        &project_id,
                        &task_id,
                        &prompt,
                        &model,
                        task.asset_id.as_deref(),
                    )
                    .await;
                    return;
                }
                "Fail" => return,
                _ => {}
            }
            if start.elapsed() > VIDEO_POLL_TIMEOUT {
                let _ = app.emit(
                    "minimax://video-task",
                    &VideoTaskEvent {
                        task_id: task_id.clone(),
                        project_id: project_id.clone(),
                        status: "Fail".into(),
                        asset_id: None,
                        error_message: Some("video generation timed out".into()),
                    },
                );
                return;
            }
            tokio::time::sleep(VIDEO_POLL_INTERVAL).await;
        }
    });
}

async fn finish_video_success(
    app: &AppHandle,
    http: &Client,
    key: &str,
    project_id: &str,
    task_id: &str,
    prompt: &str,
    model: &str,
    file_id: Option<&str>,
) {
    let Some(file_id) = file_id else {
        let _ = app.emit(
            "minimax://video-task",
            &VideoTaskEvent {
                task_id: task_id.into(),
                project_id: project_id.into(),
                status: "Fail".into(),
                asset_id: None,
                error_message: Some("video task succeeded but server returned no file_id".into()),
            },
        );
        return;
    };

    let url = match files::retrieve(http, key, file_id).await {
        Ok(u) => u,
        Err(e) => {
            let _ = app.emit(
                "minimax://video-task",
                &VideoTaskEvent {
                    task_id: task_id.into(),
                    project_id: project_id.into(),
                    status: "Fail".into(),
                    asset_id: None,
                    error_message: Some(format!("file retrieve: {e}")),
                },
            );
            return;
        }
    };

    let source = AssetSource {
        endpoint: "/v1/video_generation".into(),
        model: model.to_string(),
        file_id: Some(file_id.into()),
        prompt: Some(prompt.to_string()),
        task_id: Some(task_id.into()),
    };
    let asset = match save_from_url(http, app, project_id, &url, AssetKind::Video, source).await {
        Ok(a) => a,
        Err(e) => {
            let _ = app.emit(
                "minimax://video-task",
                &VideoTaskEvent {
                    task_id: task_id.into(),
                    project_id: project_id.into(),
                    status: "Fail".into(),
                    asset_id: None,
                    error_message: Some(format!("persist: {e}")),
                },
            );
            return;
        }
    };

    // Debit the local ledger. The exact cost depends on resolution +
    // duration; the pricing module is the authoritative pre-call calc.
    let _ = ledger::record(
        app,
        project_id,
        AssetKind::Video,
        pricing::cost_for(
            AssetKind::Video,
            1.0,
            crate::project::model::BudgetCurrency::Usd,
            crate::project::model::RenderResolution::P1080,
        )
        .usd,
        model,
        "video clip",
    );

    let _ = app.emit(
        "minimax://video-task",
        &VideoTaskEvent {
            task_id: task_id.into(),
            project_id: project_id.into(),
            status: "Success".into(),
            asset_id: Some(asset.id),
            error_message: None,
        },
    );
}

/// Fire-and-forget long-form speech poller. Emits
/// `minimax://speech-progress` for every poll cycle until the upstream
/// reports `Success` / `Done` / `Fail`. The companion
/// `speech_synthesize_async` Tauri command owns the blocking path and
/// the file persistence + ledger write; this exists for callers that
/// launch a long-form task via `submit()` directly (e.g. batch cover
/// pre-rolls) and want streaming UI progress without blocking on the
/// full result.
pub fn spawn_speech_progress(
    app: AppHandle,
    http: Client,
    key: String,
    project_id: String,
    task_id: String,
) {
    tauri::async_runtime::spawn(async move {
        let url = format!("{}/v1/query/t2a_async_v2", api_base());
        loop {
            let body: Result<SpeechPollBody, String> = async {
                let resp = http
                    .get(&url)
                    .headers(auth_headers(&key).map_err(|e| format!("auth: {e}"))?)
                    .query(&[("task_id", &task_id)])
                    .send()
                    .await
                    .map_err(|e| format!("transport: {e}"))?;
                let resp = resp.error_for_status().map_err(|e| format!("status: {e}"))?;
                resp.json::<SpeechPollBody>()
                    .await
                    .map_err(|e| format!("parse: {e}"))
            }
            .await;
            match body {
                Ok(b) => {
                    let status = b.status.clone();
                    let _ = app.emit(
                        "minimax://speech-progress",
                        &SpeechProgressEvent {
                            task_id: task_id.clone(),
                            project_id: project_id.clone(),
                            status: status.clone(),
                        },
                    );
                    let s = status.to_ascii_lowercase();
                    if s == "success" || s == "done" || s == "fail" || s == "failed" {
                        return;
                    }
                }
                Err(msg) => {
                    let _ = app.emit(
                        "minimax://speech-progress",
                        &SpeechProgressEvent {
                            task_id: task_id.clone(),
                            project_id: project_id.clone(),
                            status: format!("error: {msg}"),
                        },
                    );
                }
            }
            tokio::time::sleep(SPEECH_POLL_INTERVAL).await;
        }
    });
}

#[derive(serde::Deserialize)]
struct SpeechPollBody {
    #[serde(default)]
    status: String,
    #[serde(default)]
    file_id: Option<String>,
    #[serde(default)]
    base_resp: crate::minimax::types::BaseResp,
}
