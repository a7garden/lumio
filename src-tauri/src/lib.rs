//! Lumio application bootstrap.
//!
//! Wires Tauri plugins, builds the shared [`AppState`], and registers every
//! `#[tauri::command]` exposed to the webview. The webview never talks to
//! MiniMax directly — every call is routed through the commands in
//! [`commands`], which in turn use the [`minimax`] client. See
//! `docs/02-integration-boundary.md`.
// Foundation modules define the full API surface from the design docs; some
// are not yet wired to commands and would otherwise warn as dead code.
#![allow(dead_code)]

mod commands;
mod minimax;
mod state;

use state::AppState;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "lumio=info,tauri=info".into()),
        )
        .init();

    let state = AppState::new();

    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_store::Builder::default().build())
        .manage(state)
        .invoke_handler(tauri::generate_handler![
            commands::minimax_api_key_status,
            commands::minimax_set_api_key,
            commands::minimax_clear_api_key,
            commands::minimax_token_remains,
            commands::minimax_generate_text,
            commands::minimax_generate_images,
            commands::minimax_generate_video,
            commands::minimax_video_task,
            commands::minimax_file_url,
            commands::minimax_generate_speech,
            commands::minimax_generate_music,
            commands::minimax_generate_lyrics,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Lumio");
}
