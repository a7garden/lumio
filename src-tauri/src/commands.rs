//! Tauri command surface — the ONLY bridge between the webview and MiniMax.
//!
//! Each command is `async`, holds no MiniMax state of its own (it borrows the
//! shared [`AppState`]), and returns `Result<T, MiniMaxError>` so failures
//! surface as structured objects in the webview. The API key never leaves this
//! layer; the webview only ever sees a masked prefix.

use serde::Serialize;
use tauri::{AppHandle, Emitter, State};

use crate::minimax::{balance, files, image, music, speech, text, video};
use crate::minimax::error::MiniMaxError;
use crate::minimax::types::{GeneratedImage, TokenRemains, VideoTask};
use crate::state::AppState;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiKeyStatus {
    pub has_key: bool,
    pub masked: Option<String>,
}

#[tauri::command]
pub async fn minimax_api_key_status(state: State<'_, AppState>) -> Result<ApiKeyStatus, MiniMaxError> {
    let (has_key, masked) = state.status();
    Ok(ApiKeyStatus { has_key, masked })
}

#[tauri::command]
pub async fn minimax_set_api_key(
    key: String,
    state: State<'_, AppState>,
) -> Result<ApiKeyStatus, MiniMaxError> {
    let (has_key, masked) = state.set_key(key)?;
    Ok(ApiKeyStatus { has_key, masked })
}

#[tauri::command]
pub async fn minimax_clear_api_key(state: State<'_, AppState>) -> Result<(), MiniMaxError> {
    state.clear_key()
}

/// Live remaining quota (Token Plan `/v1/token_plan/remains`), falling back to
/// a local-estimate placeholder when the endpoint is unavailable.
#[tauri::command]
pub async fn minimax_token_remains(
    state: State<'_, AppState>,
) -> Result<TokenRemains, MiniMaxError> {
    let key = state.require_key()?;
    Ok(balance::fetch(&state.http, &key).await.unwrap_or(TokenRemains {
        remaining_fraction: None,
        label: "Estimating usage…".to_string(),
        live: false,
        window: None,
    }))
}

/// After any generation, push a fresh remaining-quota figure to the webview so
/// the header badge stays live without a manual refresh. Best-effort: errors
/// are swallowed — the badge simply keeps its last known value.
async fn emit_remains(state: &AppState, app: &AppHandle) {
    if let Ok(key) = state.require_key() {
        let remains = balance::fetch(&state.http, &key).await.unwrap_or(TokenRemains {
            remaining_fraction: None,
            label: "Estimating usage…".to_string(),
            live: false,
            window: None,
        });
        let _ = app.emit("minimax://token-remains", remains);
    }
}

#[tauri::command]
pub async fn minimax_generate_text(
    req: text::TextRequest,
    state: State<'_, AppState>,
    app: AppHandle,
) -> Result<String, MiniMaxError> {
    let key = state.require_key()?;
    let out = text::generate(&state.http, &key, req, &app).await?;
    emit_remains(&state, &app).await;
    Ok(out)
}

#[tauri::command]
pub async fn minimax_generate_images(
    req: image::ImageRequest,
    state: State<'_, AppState>,
    app: AppHandle,
) -> Result<Vec<GeneratedImage>, MiniMaxError> {
    let key = state.require_key()?;
    let out = image::generate(&state.http, &key, req).await?;
    emit_remains(&state, &app).await;
    Ok(out)
}

#[tauri::command]
pub async fn minimax_generate_video(
    req: video::VideoRequest,
    state: State<'_, AppState>,
    app: AppHandle,
) -> Result<String, MiniMaxError> {
    let key = state.require_key()?;
    let out = video::create(&state.http, &key, req).await?;
    emit_remains(&state, &app).await;
    Ok(out)
}

#[tauri::command]
pub async fn minimax_video_task(
    task_id: String,
    state: State<'_, AppState>,
) -> Result<VideoTask, MiniMaxError> {
    let key = state.require_key()?;
    video::query(&state.http, &key, &task_id).await
}

/// Resolve a MiniMax `file_id` to a temporary download URL (valid ~9h). The
/// orchestration layer fetches this into the local asset store so the timeline
/// references stable local paths, not ephemeral MiniMax URLs.
#[tauri::command]
pub async fn minimax_file_url(
    file_id: String,
    state: State<'_, AppState>,
) -> Result<String, MiniMaxError> {
    let key = state.require_key()?;
    files::retrieve(&state.http, &key, &file_id).await
}

#[tauri::command]
pub async fn minimax_generate_speech(
    req: speech::SpeechRequest,
    state: State<'_, AppState>,
    app: AppHandle,
) -> Result<String, MiniMaxError> {
    let key = state.require_key()?;
    let out = speech::generate(&state.http, &key, req).await?;
    emit_remains(&state, &app).await;
    Ok(out)
}

#[tauri::command]
pub async fn minimax_generate_music(
    req: music::MusicRequest,
    state: State<'_, AppState>,
    app: AppHandle,
) -> Result<String, MiniMaxError> {
    let key = state.require_key()?;
    let out = music::generate(&state.http, &key, req).await?;
    emit_remains(&state, &app).await;
    Ok(out)
}

#[tauri::command]
pub async fn minimax_generate_lyrics(
    theme: String,
    state: State<'_, AppState>,
) -> Result<String, MiniMaxError> {
    let key = state.require_key()?;
    music::lyrics(&state.http, &key, theme).await
}
