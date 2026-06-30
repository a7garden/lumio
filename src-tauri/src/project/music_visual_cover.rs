//! Visual cover art for a music track (docs/19 §7).
//!
//! Generates a square image that serves as the album artwork for an
//! existing `audio-music` asset. The image is persisted as a standard
//! `Asset` with `kind: Image` and `source.coverForMusicAssetId` set to
//! the music asset's id, so the UI can reverse-lookup the cover via
//! `coverForMusic(assets, musicAssetId)`.
//!
//! Upstream API: `/v1/image_generation` (model `image-01`), text-only.
//! MiniMax does not currently support audio-conditioned image
//! generation (docs/19 §7.3 fallback), so the prompt is text-only and
//! pre-seeded with a "album cover art" suffix.

use crate::minimax::image::{generate as generate_images, ImageRequest};
use crate::project::asset::save_image;
use crate::project::model::{Asset, AssetSource};
use crate::project::ProjectError;
use tauri::AppHandle;

/// Generate a visual cover image for a music asset.
///
/// `music_asset_id` — the id of the `audio-music` asset this cover
/// depicts. Stored in `AssetSource.cover_for_music_asset_id`.
/// `prompt` — the visual style description.
/// `aspect_ratio` — `"1:1"` for album art, or any supported ratio.
pub async fn generate_visual_cover(
    app: &AppHandle,
    http: &reqwest::Client,
    key: &str,
    project_id: &str,
    music_asset_id: &str,
    prompt: &str,
    aspect_ratio: &str,
) -> Result<Asset, ProjectError> {
    let req = ImageRequest {
        prompt: format!("{prompt}, album cover art"),
        aspect_ratio: Some(aspect_ratio.to_string()),
        subject_reference_url: None,
        count: Some(1),
    };

    let images = generate_images(http, key, req)
        .await
        .map_err(|e| ProjectError::Other(format!("visual cover image generation: {e}")))?;

    let img = images
        .into_iter()
        .next()
        .ok_or_else(|| ProjectError::Other("visual cover: no image returned".into()))?;

    // `GeneratedImage.preview` is already a `data:image/jpeg;base64,...`
    // data URL — `save_image` accepts this format directly.
    let source = AssetSource {
        endpoint: "/v1/image_generation".into(),
        model: "image-01".into(),
        prompt: Some(prompt.to_string()),
        cover_for_music_asset_id: Some(music_asset_id.to_string()),
        ..Default::default()
    };

    save_image(app, project_id, &img.preview, source)
}
