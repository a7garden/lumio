//! Last-frame extraction for shot chaining (docs/05 cross-cutting).
//!
//! `ffmpeg -sseof -0.1 -i <clip> -vframes 1 <out.png>` grabs the frame ~100ms
//! before the end of a video clip. The output is written to the project's
//! `assets/img/` and returned as a path. The orchestration layer is then
//! responsible for uploading it via `video_ref::upload_and_resolve` so the
//! next shot can use it as `firstFrameAssetId` / `lastFrameAssetId`.

use std::path::{Path, PathBuf};
use std::process::Command;

use tauri::AppHandle;
use tauri_plugin_shell::ShellExt;

use crate::project::project_assets_dir;
use crate::project::error::ProjectError;

const FFMPEG_TOOL: &str = "ffmpeg";

/// Extract the last frame of `clip_path` as a PNG under the project's
/// `assets/img/` directory. Returns the absolute path of the PNG.
pub async fn extract_last_frame(
    app: &AppHandle,
    project_id: &str,
    clip_path: &Path,
) -> Result<PathBuf, ProjectError> {
    if !clip_path.exists() {
        return Err(ProjectError::Invalid(format!(
            "clip not on disk: {}",
            clip_path.display()
        )));
    }
    let dir = project_assets_dir(app, project_id)?.join("img");
    std::fs::create_dir_all(&dir)?;
    let out = dir.join(format!("lastframe-{}.png", uuid::Uuid::new_v4()));
    let out_str = out.to_string_lossy().into_owned();

    // `sseof -0.1` seeks to 100 ms before EOF. `-update 1` rewrites the
    // single-frame image atomically. `-y` overwrites if the user retries.
    let shell = app.shell();
    let cmd = shell.command(FFMPEG_TOOL).args([
        "-y",
        "-sseof",
        "-0.1",
        "-i",
        clip_path.to_string_lossy().as_ref(),
        "-vframes",
        "1",
        "-update",
        "1",
        &out_str,
    ]);
    let out_handle = cmd
        .output()
        .await
        .map_err(|e| ProjectError::Other(format!("ffmpeg spawn failed: {e}")))?;
    if !out_handle.status.success() {
        let stderr = String::from_utf8_lossy(&out_handle.stderr).into_owned();
        return Err(ProjectError::Other(format!("ffmpeg last-frame: {stderr}")));
    }
    Ok(out)
}

/// Synchronous variant using `std::process::Command`. Useful in tests or
/// where the async shell is unavailable; it blocks the current thread.
#[allow(dead_code)]
pub fn extract_last_frame_sync(
    project_assets_root: &Path,
    clip_path: &Path,
) -> Result<PathBuf, ProjectError> {
    let dir = project_assets_root.join("img");
    std::fs::create_dir_all(&dir)?;
    let out = dir.join(format!("lastframe-{}.png", uuid::Uuid::new_v4()));
    let status = Command::new(FFMPEG_TOOL)
        .args([
            "-y",
            "-sseof",
            "-0.1",
            "-i",
            clip_path.to_string_lossy().as_ref(),
            "-vframes",
            "1",
            "-update",
            "1",
            out.to_string_lossy().as_ref(),
        ])
        .status()
        .map_err(|e| ProjectError::Other(format!("ffmpeg spawn: {e}")))?;
    if !status.success() {
        return Err(ProjectError::Other(format!(
            "ffmpeg last-frame exit status {status}"
        )));
    }
    Ok(out)
}
