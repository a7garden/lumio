//! Video reference upload (docs/05 §4 / docs/08).
//!
//! i2v, fl2v, and s2v modes need a publicly accessible URL for their
//! reference image (key frame / last frame / subject face). Lumio's local
//! asset path isn't reachable from MiniMax's servers, so the orchestration
//! layer uploads the asset to the MiniMax files API, gets a `file_id`, then
//! resolves that to a download URL via `files::retrieve`, and finally passes
//! the URL to `video_generation`. The pipeline is:
//!
//!   local asset path  →  POST /v1/files/upload (purpose)  →  file_id
//!   file_id           →  GET  /v1/files/retrieve         →  download_url
//!   download_url      →  POST /v1/video_generation (mode-specific field)

use std::path::Path;

use reqwest::Client;
use serde::Deserialize;
use tauri::AppHandle;
use uuid::Uuid;

use crate::minimax::files;
use crate::minimax::error::MiniMaxError;
use crate::project::asset::save_image;
use crate::project::error::ProjectError;
use crate::project::model::{Asset, AssetSource};

/// Upload an existing local asset (image) to MiniMax and return its public
/// download URL. The caller is responsible for using the URL in the
/// `video_generation` request before the 9-hour window expires.
pub async fn upload_and_resolve(
    http: &Client,
    key: &str,
    path: &Path,
) -> Result<String, MiniMaxError> {
    let purpose = "video_reference";
    let file_id = files::upload(http, key, purpose, path.to_string_lossy().as_ref()).await?;
    files::retrieve(http, key, &file_id.to_string()).await
}

/// Persist a `first_frame` / `last_frame` / `subject_ref` reference image as
/// a new project asset (copying the bytes if `data_url` is provided) and
/// upload it to MiniMax, returning both the local `Asset` and the public URL
/// the renderer / generator will reference.
pub async fn persist_and_upload(
    app: &AppHandle,
    http: &Client,
    key: &str,
    project_id: &str,
    data_url: &str,
    source_model: &str,
) -> Result<(Asset, String), ProjectError> {
    let asset_source = AssetSource {
        endpoint: "/v1/files/upload".into(),
        model: source_model.to_string(),
        prompt: None,
        file_id: None,
        task_id: None,
        cover_for_music_asset_id: None,
    };
    let asset = save_image(app, project_id, data_url, asset_source)
        .map_err(|e| ProjectError::Other(format!("save_image: {e}")))?;
    let path = std::path::Path::new(&asset.path);
    if !path.exists() {
        return Err(ProjectError::Other(format!(
            "asset missing on disk: {}",
            asset.path
        )));
    }
    let url = upload_and_resolve(http, key, path)
        .await
        .map_err(|e| ProjectError::Other(format!("video_ref upload: {e}")))?;
    Ok((asset, url))
}

#[derive(Debug, Deserialize)]
struct _Unused {
    #[allow(dead_code)]
    _x: i32,
}

/// A unique upload id used in the asset's `file_id` cache. The renderer may
/// want to refresh URLs past the 9-hour expiry.
pub fn fresh_upload_id() -> String {
    Uuid::new_v4().to_string()
}
