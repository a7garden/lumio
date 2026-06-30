//! Lumio application bootstrap.
//!
//! Wires Tauri plugins, builds the shared [`AppState`] and the background
//! [`jobs::Catalog`], and registers every `#[tauri::command]` exposed to the
//! webview. The webview never talks to MiniMax directly — every call is
//! routed through the commands in [`commands`], which in turn use the
//! [`minimax`] client. See `docs/02-integration-boundary.md`.
//! Foundation modules define the full API surface from the design docs; some
//! are not yet wired to commands and would otherwise warn as dead code.
#![allow(dead_code)]

mod commands;
mod jobs;
mod minimax;
mod project;
mod render;
mod state;
mod timeline;

use state::AppState;
use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "lumio=info,tauri=info".into()),
        )
        .init();

    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_store::Builder::default().build())
        .setup(|app| {
            // API key lives in a TOML file under the app data root (state.rs).
            // Resolved here — app_data_dir needs an AppHandle, unavailable
            // before setup.
            let base = app.path().app_data_dir()?;
            app.manage(AppState::new(base.join("lumio").join("secrets.toml")));
            // Background-jobs catalog (docs/18). Loads $APPDATA/lumio/jobs.json
            // and downgrades any `running`/`queued` jobs to `cancelled`
            // ("app restarted") since the in-process worker that owned them is
            // gone. New generations register fresh jobs on the way out.
            app.manage(jobs::Catalog::bootstrap(app.handle().clone()));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::minimax_api_key_status,
            commands::minimax_set_api_key,
            commands::minimax_clear_api_key,
            commands::minimax_token_remains,
            commands::minimax_generate_text,
            commands::minimax_generate_images,
            commands::minimax_generate_video,
            commands::minimax_track_video_task,
            commands::minimax_video_task,
            commands::minimax_file_url,
            commands::minimax_generate_speech,
            commands::minimax_generate_music,
            commands::minimax_generate_lyrics,
            commands::project_create,
            commands::project_list,
            commands::project_open,
            commands::project_save,
            commands::project_delete,
            commands::project_assets_dir,
            commands::asset_save_image,
            commands::asset_save_from_url,
            commands::asset_save_local,
            commands::render_run,
            commands::files_upload,
            commands::files_retrieve_url,
            commands::asset_resolve_url,
            commands::video_extract_last_frame,
            commands::voice_clone,
            commands::voice_design,
            commands::speech_synthesize_async,
            commands::music_cover,
            commands::music_visual_cover,
            commands::ledger_get,
            commands::presets_get,
            commands::presets_set,
             commands::minimax_active_host,
            commands::commit_savepoint,
            commands::savepoint_log,
            commands::restore_savepoint,
            commands::render_job_record,
            // Background-jobs catalog (docs/18).
            commands::jobs_list,
            commands::jobs_active,
            commands::jobs_cancel,
            commands::jobs_dismiss,
            commands::jobs_clear_history,
            commands::jobs_register,
            commands::jobs_progress,
            commands::jobs_complete,
            commands::jobs_fail,
            commands::write_partial,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Lumio");
}
