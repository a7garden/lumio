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
//!  - `minimax://job`            — emitted by the [`crate::jobs::Catalog`] on
//!                                every catalog mutation; webview mirrors it.
//!
//! The webview subscribes once in each view (shots / speech) to update
//! local state without polling.

use std::time::Duration;

use reqwest::Client;
use serde::Serialize;
use tauri::{AppHandle, Emitter};
use tokio_util::sync::CancellationToken;

use crate::jobs::worker;
use crate::jobs::{Catalog, JobHandle, JobResult};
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

/// Map a MiniMax video status string to a coarse 0.0–1.0 progress value for
/// the catalog's progress bar. MiniMax has no explicit percent endpoint, so
/// the bar moves at known state boundaries.
fn video_status_progress(status: &str) -> f32 {
    match status {
        "Preparing" => 0.1,
        "Queueing" => 0.25,
        "Processing" => 0.6,
        "Success" => 1.0,
        _ => 0.0,
    }
}

/// Fire-and-forget video poller. Pushes events for every status flip,
/// downloads the clip on `Success`, persists it into the project's
/// `assets/vid/` directory, debits the ledger, and emits the terminal
/// `Success` event with the persisted asset id. The frontend correlates
/// the task id back to its shot row in its own store.
///
/// The `JobHandle` (from the catalog) is what the **Cancel** button in the
/// bell popover signals. The worker checks `handle.is_cancelled()` between
/// polls and on the `Processing → Success` boundary.
pub fn spawn_video_poll(
    app: AppHandle,
    http: Client,
    key: String,
    project_id: String,
    task_id: String,
    prompt: String,
    model: String,
    handle: JobHandle,
) {
    tauri::async_runtime::spawn(async move {
        let catalog = match resolve_catalog(&app) {
            Some(c) => c,
            None => {
                tracing::warn!("jobs catalog not registered; video poll running without tracking");
                return run_video_poll_inner(
                    &app, &http, &key, &project_id, &task_id, &prompt, &model, None,
                )
                .await;
            }
        };
        worker::start(&catalog, &handle);
        run_video_poll_inner(
            &app,
            &http,
            &key,
            &project_id,
            &task_id,
            &prompt,
            &model,
            Some((&catalog, &handle)),
        )
        .await;
    });
}

#[allow(clippy::too_many_arguments)]
async fn run_video_poll_inner(
    app: &AppHandle,
    http: &Client,
    key: &str,
    project_id: &str,
    task_id: &str,
    prompt: &str,
    model: &str,
    tracker: Option<(&Catalog, &JobHandle)>,
) {
    let start = std::time::Instant::now();
    loop {
        if let Some((c, h)) = tracker {
            if h.is_cancelled() {
                worker::fail(c, h, "cancelled");
                return;
            }
        }
        let task = match video::query(http, key, task_id).await {
            Ok(t) => t,
            Err(e) => {
                let _ = app.emit(
                    "minimax://video-task",
                    &VideoTaskEvent {
                        task_id: task_id.into(),
                        project_id: project_id.into(),
                        status: "Fail".into(),
                        asset_id: None,
                        error_message: Some(format!("poll failed: {e}")),
                    },
                );
                if let Some((c, h)) = tracker {
                    worker::fail(c, h, format!("poll failed: {e}"));
                }
                return;
            }
        };
        if let Some((c, h)) = tracker {
            worker::progress(c, h, video_status_progress(&task.status));
        }
        let _ = app.emit(
            "minimax://video-task",
            &VideoTaskEvent {
                task_id: task_id.into(),
                project_id: project_id.into(),
                status: task.status.clone(),
                asset_id: task.asset_id.clone(),
                error_message: task.error_message.clone(),
            },
        );
        match task.status.as_str() {
            "Success" => {
                finish_video_success(
                    app,
                    http,
                    key,
                    project_id,
                    task_id,
                    prompt,
                    model,
                    task.asset_id.as_deref(),
                    tracker,
                )
                .await;
                return;
            }
            "Fail" => {
                if let Some((c, h)) = tracker {
                    worker::fail(
                        c,
                        h,
                        task.error_message
                            .clone()
                            .unwrap_or_else(|| "video task failed".into()),
                    );
                }
                return;
            }
            _ => {}
        }
        if start.elapsed() > VIDEO_POLL_TIMEOUT {
            let _ = app.emit(
                "minimax://video-task",
                &VideoTaskEvent {
                    task_id: task_id.into(),
                    project_id: project_id.into(),
                    status: "Fail".into(),
                    asset_id: None,
                    error_message: Some("video generation timed out".into()),
                },
            );
            if let Some((c, h)) = tracker {
                worker::fail(c, h, "video generation timed out");
            }
            return;
        }
        tokio::time::sleep(VIDEO_POLL_INTERVAL).await;
    }
}

#[allow(clippy::too_many_arguments)]
async fn finish_video_success(
    app: &AppHandle,
    http: &Client,
    key: &str,
    project_id: &str,
    task_id: &str,
    prompt: &str,
    model: &str,
    file_id: Option<&str>,
    tracker: Option<(&Catalog, &JobHandle)>,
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
        if let Some((c, h)) = tracker {
            worker::fail(c, h, "video task succeeded but server returned no file_id");
        }
        return;
    };

    // Honor cancel: if the user signaled cancel between the poll and here,
    // skip the download. The upstream task already finished, but the
    // result is discarded (the bell shows `cancelled`, not the asset).
    if let Some((c, h)) = tracker {
        if h.is_cancelled() {
            worker::fail(c, h, "cancelled");
            return;
        }
    }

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
            if let Some((c, h)) = tracker {
                worker::fail(c, h, format!("file retrieve: {e}"));
            }
            return;
        }
    };

    let source = AssetSource {
        endpoint: "/v1/video_generation".into(),
        model: model.to_string(),
        file_id: Some(file_id.into()),
        prompt: Some(prompt.to_string()),
        task_id: Some(task_id.into()),
        cover_for_music_asset_id: None,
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
            if let Some((c, h)) = tracker {
                worker::fail(c, h, format!("persist: {e}"));
            }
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
            asset_id: Some(asset.id.clone()),
            error_message: None,
        },
    );
    if let Some((c, h)) = tracker {
        worker::complete(
            c,
            h,
            JobResult {
                asset_id: Some(asset.id),
                output_path: Some(asset.path),
                asset_kind: Some("video".into()),
            },
        );
    }
}

/// Fire-and-forget long-form speech poller. Emits
/// `minimax://speech-progress` for every poll cycle until the upstream
/// reports `Success` / `Done` / `Fail`. The companion
/// `speech_synthesize_async` Tauri command owns the blocking path and
/// the file persistence + ledger write; this exists for callers that
/// launch a long-form task via `submit()` directly (e.g. batch cover
/// pre-rolls) and want streaming UI progress without blocking on the
/// full result.
#[allow(clippy::too_many_arguments)]
pub fn spawn_speech_progress(
    app: AppHandle,
    http: Client,
    key: String,
    project_id: String,
    task_id: String,
) {
    tauri::async_runtime::spawn(async move {
        // This variant doesn't create its own job (the caller of
        // `speech_long::run` does, via the `speech_synthesize_async` command).
        // We just drive the poll loop and emit progress events.
        let _ = poll_speech_inner(&app, &http, &key, &project_id, &task_id, None).await;
    });
}

async fn poll_speech_inner(
    app: &AppHandle,
    http: &Client,
    key: &str,
    project_id: &str,
    task_id: &str,
    handle: Option<(Catalog, JobHandle)>,
) -> Result<String, crate::project::error::ProjectError> {
    let url = format!("{}/v1/query/t2a_async_v2", api_base());
    let start = std::time::Instant::now();
    let timeout = Duration::from_secs(30 * 60);
    loop {
        if let Some((_, ref h)) = handle {
            if h.is_cancelled() {
                if let Some((c, h)) = handle.as_ref() {
                    worker::fail(c, h, "cancelled");
                }
                return Err(crate::project::error::ProjectError::Other("cancelled".into()));
            }
        }
        let resp: SpeechPollBody = http
            .get(&url)
            .headers(auth_headers(key).map_err(|e| crate::project::error::ProjectError::Other(format!("auth: {e}")))?)
            .query(&[("task_id", task_id)])
            .send()
            .await
            .map_err(|e| crate::project::error::ProjectError::Other(format!("speech poll: {e}")))?
            .error_for_status()
            .map_err(|e| crate::project::error::ProjectError::Other(format!("speech poll status: {e}")))?
            .json()
            .await
            .map_err(|e| crate::project::error::ProjectError::Other(format!("speech poll parse: {e}")))?;
        resp.base_resp.ok_or_error().map_err(|e| crate::project::error::ProjectError::Other(format!("{e}")))?;
        let s = resp.status.to_ascii_lowercase();
        let _ = app.emit(
            "minimax://speech-progress",
            SpeechProgressEvent {
                task_id: task_id.into(),
                project_id: project_id.into(),
                status: resp.status.clone(),
            },
        );
        if let Some((c, h)) = handle.as_ref() {
            let progress = match s.as_str() {
                "success" | "done" => 1.0,
                "fail" | "failed" => 1.0,
                _ => 0.5,
            };
            worker::progress(c, h, progress);
        }
        if s == "success" || s == "done" {
            let file_id = resp.file_id.clone().ok_or_else(|| {
                crate::project::error::ProjectError::Other("speech task succeeded but no file_id".into())
            })?;
            return Ok(file_id);
        }
        if s == "fail" || s == "failed" {
            if let Some((c, h)) = handle.as_ref() {
                worker::fail(c, h, format!("speech task failed: status={}", resp.status));
            }
            return Err(crate::project::error::ProjectError::Other(format!(
                "speech task failed: status={}",
                resp.status
            )));
        }
        if start.elapsed() > timeout {
            if let Some((c, h)) = handle.as_ref() {
                worker::fail(c, h, "speech task timed out");
            }
            return Err(crate::project::error::ProjectError::Other(format!(
                "speech task {task_id} timed out"
            )));
        }
        tokio::time::sleep(SPEECH_POLL_INTERVAL).await;
    }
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

/// Convenience for orchestrators: get the catalog from Tauri state without
/// crashing if the integration isn't wired (e.g. in unit tests).
fn resolve_catalog(app: &AppHandle) -> Option<std::sync::Arc<crate::jobs::Catalog>> {
    use tauri::Manager;
    app.try_state::<std::sync::Arc<crate::jobs::Catalog>>()
        .map(|s| std::sync::Arc::clone(&s))
}

// `CancellationToken` import kept for downstream use (e.g. the speech
// `poll_speech_inner` accepts an optional `JobHandle`).
#[allow(dead_code)]
fn _assert_token_send_sync(t: CancellationToken) -> CancellationToken {
    t
}
