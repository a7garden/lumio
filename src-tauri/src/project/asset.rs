//! Asset persistence: turns MiniMax outputs (base64 data URLs, or temporary
//! download URLs resolved from a `file_id`) into immutable, content-addressed
//! blobs under the project's `blobs/` directory and returns a fully-formed
//! `Asset` for the data model. The frontend then links the asset id into
//! `LookDev` / `Shot` / `Timeline` and persists the project.
//!
//! The asset id IS the SHA-256 of the blob's bytes (see
//! `docs/17-versioning-and-asset-store.md` §Asset store). This gives free
//! dedup — identical bytes write exactly one blob — and integrity by
//! construction: the filename is the checksum. Blobs are laid out as
//! `blobs/<sha256[0..2]>/<sha256[2..]>.<ext>`, sharded by the first two hex
//! characters exactly like git's loose-object store.

use std::fs;
use std::path::{Path, PathBuf};

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use chrono::Utc;
use tauri::AppHandle;

use super::{Asset, AssetKind, AssetSource, ProjectError, project_blobs_dir};

/// Persist a base64 image (from `image_generation`) as a content-addressed
/// blob `blobs/<sha256[..2]>/<sha256[2..]>.<ext>`. Identical bytes write once.
pub fn save_image(
    app: &AppHandle,
    project_id: &str,
    data_url: &str,
    source: AssetSource,
) -> Result<Asset, ProjectError> {
    let blobs = project_blobs_dir(app, project_id)?;
    let (mime, bytes) = decode_data_url(data_url)?;
    let ext = mime_extension(&mime);
    let (id, path) = blob_path(&blobs, &bytes, ext);
    write_blob_dedup(&path, &bytes)?;

    Ok(Asset {
        id,
        kind: AssetKind::Image,
        path: path.to_string_lossy().into_owned(),
        mime,
        width: None,
        height: None,
        duration_ms: None,
        cost_usd: None,
        currency: None,
        mini_max_file_id: None,
        name: None,
        source,
        created_at: Utc::now().to_rfc3339(),
    })
}

/// Download a resolved MiniMax file URL (video / audio) into the content-
/// addressed blob store. The URL is temporary (~9h), so the download must
/// happen once and the timeline then references the local asset id.
pub async fn save_from_url(
    http: &reqwest::Client,
    app: &AppHandle,
    project_id: &str,
    url: &str,
    kind: AssetKind,
    mut source: AssetSource,
) -> Result<Asset, ProjectError> {
    let blobs = project_blobs_dir(app, project_id)?;
    let resp = http
        .get(url)
        .send()
        .await
        .map_err(|e| ProjectError::Other(format!("download failed: {e}")))?;
    if !resp.status().is_success() {
        return Err(ProjectError::Other(format!(
            "download status {}",
            resp.status()
        )));
    }

    let mime = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.split(';').next().unwrap_or(s).trim().to_string())
        .unwrap_or_else(|| fallback_mime(&kind));
    let bytes = resp
        .bytes()
        .await
        .map_err(|e| ProjectError::Other(format!("download body failed: {e}")))?;

    let ext = mime_extension(&mime);
    let (id, path) = blob_path(&blobs, &bytes, ext);
    write_blob_dedup(&path, &bytes)?;

    // Record the source URL/file when the caller did not supply one.
    if source.endpoint.is_empty() {
        source.endpoint = url.to_string();
    }

    Ok(Asset {
        id,
        kind,
        path: path.to_string_lossy().into_owned(),
        mime,
        width: None,
        height: None,
        duration_ms: None,
        cost_usd: None,
        currency: None,
        mini_max_file_id: None,
        name: None,
        source,
        created_at: Utc::now().to_rfc3339(),
    })
}

/// Copy an already-written local file (e.g. the temp MP3 produced by the
/// speech WebSocket pipeline) into the content-addressed blob store. The
/// source bytes are hashed, so a re-import of identical bytes is a no-op.
/// Returns a fully-formed `Asset` for the data model.
pub fn save_local(
    app: &AppHandle,
    project_id: &str,
    source_path: &str,
    kind: AssetKind,
    source: AssetSource,
) -> Result<Asset, ProjectError> {
    let src = Path::new(source_path);
    if !src.exists() {
        return Err(ProjectError::Other(format!(
            "source file not found: {source_path}"
        )));
    }
    let blobs = project_blobs_dir(app, project_id)?;
    let bytes = fs::read(src)
        .map_err(|e| ProjectError::Other(format!("read source: {e}")))?;
    let ext = src
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("bin");
    let (id, path) = blob_path(&blobs, &bytes, ext);
    write_blob_dedup(&path, &bytes)?;

    Ok(Asset {
        id,
        kind,
        path: path.to_string_lossy().into_owned(),
        mime: match kind {
            AssetKind::Image => "image/jpeg".into(),
            AssetKind::Video => "video/mp4".into(),
            _ => "audio/mpeg".into(),
        },
        width: None,
        height: None,
        duration_ms: None,
        cost_usd: None,
        currency: None,
        mini_max_file_id: None,
        name: None,
        source,
        created_at: Utc::now().to_rfc3339(),
    })
}

// --- helpers ----------------------------------------------------------------

/// Compute the content-addressed blob path for `bytes`:
/// `blobs/<sha256[0..2]>/<sha256[2..]>.<ext>`. Returns `(id, path)` where
/// `id` is the full hex digest (== `Asset.id`).
///
/// Pure function — safe to unit-test without an `AppHandle`. The same bytes
/// always yield the same `(id, path)` pair, which is the dedup invariant.
fn blob_path(blobs_dir: &Path, bytes: &[u8], ext: &str) -> (String, PathBuf) {
    let hash = sha256::digest(bytes);
    let path = blobs_dir
        .join(&hash[..2])
        .join(format!("{}.{}", &hash[2..], ext));
    (hash, path)
}

/// Write `bytes` to `path` only if no blob is already stored there. Because
/// the path is derived from the bytes' hash, an existing file is by
/// construction identical content — skip the write (dedup) and leave the
/// original byte-for-byte untouched. Creates parent directories as needed.
fn write_blob_dedup(path: &Path, bytes: &[u8]) -> Result<(), ProjectError> {
    if path.exists() {
        return Ok(()); // identical bytes → identical hash → already stored
    }
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::write(path, bytes)?;
    Ok(())
}

/// Split a `data:image/jpeg;base64,<…>` URL into `(mime, decoded bytes)`.
fn decode_data_url(data_url: &str) -> Result<(String, Vec<u8>), ProjectError> {
    let (header, payload) = data_url
        .split_once(',')
        .ok_or_else(|| ProjectError::Invalid("not a data URL".into()))?;
    let mime = header
        .strip_prefix("data:")
        .and_then(|h| h.split(';').next())
        .filter(|m| !m.is_empty())
        .unwrap_or("image/jpeg")
        .to_string();
    let bytes = STANDARD
        .decode(payload.trim())
        .map_err(|e| ProjectError::Other(format!("base64 decode: {e}")))?;
    Ok((mime, bytes))
}

fn mime_extension(mime: &str) -> &'static str {
    match mime {
        "image/png" => "png",
        "image/webp" => "webp",
        "image/gif" => "gif",
        "audio/mpeg" | "audio/mp3" => "mp3",
        "audio/wav" | "audio/x-wav" => "wav",
        "video/mp4" => "mp4",
        "video/webm" => "webm",
        _ => "jpg",
    }
}

fn fallback_mime(kind: &AssetKind) -> String {
    match kind {
        AssetKind::Video => "video/mp4",
        AssetKind::AudioSpeech | AssetKind::AudioMusic | AssetKind::Sfx => "audio/mpeg",
        AssetKind::Image => "image/jpeg",
    }
    .to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blob_path_is_deterministic_for_identical_bytes() {
        let blobs = Path::new("/tmp/lumio-test-blobs");
        let (id1, path1) = blob_path(blobs, b"identical-content", "mp4");
        let (id2, path2) = blob_path(blobs, b"identical-content", "mp4");
        assert_eq!(id1, id2, "identical bytes must hash to the same id");
        assert_eq!(path1, path2, "identical bytes must map to the same path");
    }

    #[test]
    fn blob_path_differs_for_distinct_bytes() {
        let blobs = Path::new("/tmp/lumio-test-blobs");
        let (id_a, _) = blob_path(blobs, b"content-a", "mp4");
        let (id_b, _) = blob_path(blobs, b"content-b", "mp4");
        assert_ne!(id_a, id_b, "distinct bytes must hash to different ids");
    }

    #[test]
    fn blob_path_shards_by_first_two_hex() {
        let blobs = Path::new("/tmp/lumio-test-blobs");
        let (id, path) = blob_path(blobs, b"some-bytes", "mp4");
        assert_eq!(path.parent().unwrap(), blobs.join(&id[..2]));
        assert!(
            path.file_name().unwrap().to_str().unwrap().starts_with(&id[2..]),
            "filename must be the tail of the hash plus extension"
        );
    }

    #[test]
    fn write_blob_dedup_is_idempotent() {
        // Unique temp dir so parallel test runs don't collide.
        let dir = std::env::temp_dir().join(format!(
            "lumio-asset-test-{}",
            uuid::Uuid::new_v4()
        ));
        fs::create_dir_all(&dir).unwrap();
        let blobs = dir.join("blobs");
        let (_, path) = blob_path(&blobs, b"dedup-me", "mp4");
        write_blob_dedup(&path, b"dedup-me").unwrap();
        assert!(path.exists());
        let first_len = fs::metadata(&path).unwrap().len();
        // Second write must be a no-op: file already exists for this hash.
        write_blob_dedup(&path, b"dedup-me").unwrap();
        let second_len = fs::metadata(&path).unwrap().len();
        assert_eq!(first_len, second_len, "second write must not rewrite");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn write_blob_dedup_creates_sharded_parent_dirs() {
        let dir = std::env::temp_dir().join(format!(
            "lumio-asset-test-{}",
            uuid::Uuid::new_v4()
        ));
        let blobs = dir.join("blobs");
        fs::create_dir_all(&blobs).unwrap();
        let (_, path) = blob_path(&blobs, b"needs-parents", "mp3");
        assert!(!path.parent().unwrap().exists(), "precondition: shard dir absent");
        write_blob_dedup(&path, b"needs-parents").unwrap();
        assert!(path.exists(), "blob written with parent dirs created");
        let _ = fs::remove_dir_all(&dir);
    }
}
