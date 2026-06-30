//! Tauri command surface — the ONLY bridge between the webview and MiniMax.
//!
//! Each command is `async`, holds no MiniMax state of its own (it borrows the
//! shared [`AppState`]), and returns `Result<T, MiniMaxError>` so failures
//! surface as structured objects in the webview. The API key never leaves this
//! layer; the webview only ever sees a masked prefix.

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};

use crate::minimax::{balance, files, image, music, speech, text, video};
use crate::minimax::error::MiniMaxError;
use crate::minimax::types::{GeneratedImage, TokenRemains, VideoTask};
use crate::jobs::{Job, JobKind, JobRefs, JobResult};
use crate::project::{
    self, AspectRatio, Asset, AssetKind, AssetSource, GenerationPresets,
    Language, Locale, Project, ProjectError, ProjectSummary, RenderJob, UsageEntry, VisualDirection,
    Voice,
};
use crate::state::AppState;

/// Build a placeholder `TokenRemains` for the local-estimate fallback path.
/// Kept here (not in `minimax::types`) so the wire shape stays a one-field-
/// per-thing struct that the webview mirrors directly.
/// Build a placeholder `TokenRemains` for the local-estimate fallback path.
/// `err` is the message we surface to the badge so the user can tell *why*
/// the live fetch failed (auth, network, schema, etc.) instead of a generic
/// "estimating" string.
fn token_remains_placeholder(err: Option<&str>) -> TokenRemains {
    let error = err.map(|s| s.to_string());
    let label = match err {
        Some(m) => format!("Quota API: {m}"),
        None => "Estimating usage…".to_string(),
    };
    TokenRemains {
        remaining_fraction: None,
        label,
        primary_label: String::new(),
        plan_name: None,
        live: false,
        window: None,
        services: Vec::new(),
        error,
    }
}

// --- Catalog wrappers (docs/18) --------------------------------------------
//
// Most generation commands are synchronous from the webview's perspective:
// they `await` a single MiniMax call and resolve. The catalog still wants
// to track them so the header bell shows "image / lyrics just finished"
// and **Retry** is one click. These two helpers cover both shapes:
//
// - `run_tracked_sync`: wrap a sync inner call, register the job before
//   it runs, mark it succeeded on `Ok` and failed on `Err`.
// - The `JobHandle` returned by `catalog.create` is for a worker that
//   lives across awaits. A sync call doesn't need it, so we drop it
//   after registering.

/// Run a synchronous generation under the catalog. The job is registered
/// as `queued` → `running` → `succeeded` (or `failed`).
async fn run_tracked_sync<F, T, E>(
    catalog: &std::sync::Arc<crate::jobs::Catalog>,
    kind: JobKind,
    title_key: &str,
    refs: JobRefs,
    inner: F,
) -> Result<T, E>
where
    F: std::future::Future<Output = Result<T, E>>,
    E: std::fmt::Display,
{
    let job = Job::new_queued(kind, title_key, refs);
    let handle = catalog.create(job);
    catalog.start(&handle.id);
    match inner.await {
        Ok(v) => {
            catalog.complete(&handle.id, JobResult::default());
            Ok(v)
        }
        Err(e) => {
            catalog.fail(&handle.id, e.to_string());
            Err(e)
        }
    }
}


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
pub async fn minimax_generate_text(
    req: text::TextRequest,
    state: State<'_, AppState>,
    app: AppHandle,
    catalog: State<'_, std::sync::Arc<crate::jobs::Catalog>>,
) -> Result<String, MiniMaxError> {
    let key = state.require_key()?;
    let result = run_tracked_sync(
        &catalog,
        JobKind::Text,
        JobKind::Text.title_key(),
        JobRefs::default(),
        text::generate(&state.http, &key, req, &app),
    )
    .await;
    emit_remains(&state, &app).await;
    result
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
    Ok(balance::fetch(&state.http, &key)
        .await
        .unwrap_or_else(|e| token_remains_placeholder(Some(&e.to_string()))))
}

/// After any generation, push a fresh remaining-quota figure to the webview so
/// the header badge stays live without a manual refresh. Best-effort: errors
/// are swallowed — the badge simply keeps its last known value.
async fn emit_remains(state: &AppState, app: &AppHandle) {
    if let Ok(key) = state.require_key() {
        let remains = balance::fetch(&state.http, &key)
            .await
            .unwrap_or_else(|e| token_remains_placeholder(Some(&e.to_string())));
        let _ = app.emit("minimax://token-remains", remains);
    }
}

/// After any generation, push a fresh remaining-quota figure to the webview so
/// the header badge stays live without a manual refresh. Best-effort: errors
/// are swallowed — the badge simply keeps its last known value.

#[tauri::command]
pub async fn minimax_generate_images(
    req: image::ImageRequest,
    state: State<'_, AppState>,
    app: AppHandle,
    catalog: State<'_, std::sync::Arc<crate::jobs::Catalog>>,
) -> Result<Vec<GeneratedImage>, MiniMaxError> {
    let key = state.require_key()?;
    let result = run_tracked_sync(
        &catalog,
        JobKind::Image,
        JobKind::Image.title_key(),
        JobRefs::default(),
        image::generate(&state.http, &key, req),
    )
    .await;
    emit_remains(&state, &app).await;
    result
}
#[tauri::command]
pub async fn minimax_generate_video(
    project_id: String,
    req: video::VideoRequest,
    state: State<'_, AppState>,
    app: AppHandle,
) -> Result<String, MiniMaxError> {
    let key = state.require_key()?;
    // Resolve each LOCAL reference asset id to a MiniMax-reachable URL by
    // uploading the asset (docs/05 §4, docs/08). All reference network I/O
    // stays in Rust — the webview passes asset ids, never URLs.
    let project = project::store::store_open(&app, &project_id)
        .map_err(|e| MiniMaxError::Other(format!("open project: {e}")))?;
    let refs = video::ResolvedRefs {
        first_frame: resolve_video_ref(&project, &state.http, &key, req.first_frame_asset_id.as_deref()).await?,
        last_frame: resolve_video_ref(&project, &state.http, &key, req.last_frame_asset_id.as_deref()).await?,
        subject: resolve_video_ref(&project, &state.http, &key, req.subject_reference_asset_id.as_deref()).await?,
    };
    let out = video::create(&state.http, &key, req, &refs).await?;
    emit_remains(&state, &app).await;
    Ok(out)
}

/// Start a background poller for a previously-created video generation
/// task. Returns immediately. Emits `minimax://video-task` events at
/// every status flip. On `Success` the backend downloads and persists
/// the clip into the project's `assets/vid/` directory, debits the
/// ledger, and emits the terminal event with the persisted asset id.
///
/// The frontend correlates the task id back to its shot row in its own
/// store and writes Shot.clipAssetId + Shot.status — that's the single
/// writer to project.json for shot fields.
///
/// The job is also registered with the background-jobs catalog (docs/18)
/// so the header bell shows progress and **Cancel** works. `refs` carries
/// optional shot/act/scene ids so the bell popover can deep-link to the
/// source row in the screenplay tree.
#[tauri::command]
pub fn minimax_track_video_task(
    project_id: String,
    task_id: String,
    prompt: String,
    model: String,
    shot_id: Option<String>,
    act_id: Option<String>,
    scene_id: Option<String>,
    state: State<'_, AppState>,
    app: AppHandle,
    catalog: State<'_, std::sync::Arc<crate::jobs::Catalog>>,
) -> Result<String, MiniMaxError> {
    let key = state
        .require_key()
        .map_err(|e| MiniMaxError::Other(format!("{e}")))?;
    let http = state.http.clone();
    let refs = JobRefs {
        project_id: Some(project_id.clone()),
        shot_id,
        act_id,
        scene_id,
        task_id: Some(task_id.clone()),
        ..Default::default()
    };
    let job = Job::new_queued(JobKind::Video, "jobs.kind.video", refs);
    let handle = catalog.create(job);
    crate::project::orchestrator::spawn_video_poll(
        app, http, key, project_id, task_id.clone(), prompt, model, handle,
    );
    Ok(task_id)
}

/// Resolve an optional LOCAL reference asset id to a MiniMax download URL by
/// uploading the asset bytes via `video_ref::upload_and_resolve`. `None`
/// passes through unchanged (the mode simply omits that image field).
async fn resolve_video_ref(
    project: &Project,
    http: &reqwest::Client,
    key: &str,
    asset_id: Option<&str>,
) -> Result<Option<String>, MiniMaxError> {
    match asset_id {
        Some(id) => {
            let asset = project
                .assets
                .iter()
                .find(|a| a.id == id)
                .ok_or_else(|| MiniMaxError::Other(format!("reference asset not found: {id}")))?;
            let path = std::path::Path::new(&asset.path);
            let url = project::video_ref::upload_and_resolve(http, key, path).await?;
            Ok(Some(url))
        }
        None => Ok(None),
    }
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
    catalog: State<'_, std::sync::Arc<crate::jobs::Catalog>>,
) -> Result<String, MiniMaxError> {
    let key = state.require_key()?;
    let result = run_tracked_sync(
        &catalog,
        JobKind::Speech,
        JobKind::Speech.title_key(),
        JobRefs::default(),
        speech::generate(&state.http, &key, req),
    )
    .await;
    emit_remains(&state, &app).await;
    result
}
#[tauri::command]
pub async fn minimax_generate_music(
    req: music::MusicRequest,
    state: State<'_, AppState>,
    app: AppHandle,
    catalog: State<'_, std::sync::Arc<crate::jobs::Catalog>>,
) -> Result<String, MiniMaxError> {
    let key = state.require_key()?;
    let result = run_tracked_sync(
        &catalog,
        JobKind::Music,
        JobKind::Music.title_key(),
        JobRefs::default(),
        music::generate(&state.http, &key, req),
    )
    .await;
    emit_remains(&state, &app).await;
    result
}

#[tauri::command]
pub async fn minimax_generate_lyrics(
    theme: String,
    seed: Option<String>,                                  // NEW per docs/19 §3.2
    state: State<'_, AppState>,
    catalog: State<'_, std::sync::Arc<crate::jobs::Catalog>>,
) -> Result<String, MiniMaxError> {
    let key = state.require_key()?;
    run_tracked_sync(
        &catalog,
        JobKind::Lyrics,
        JobKind::Lyrics.title_key(),
        JobRefs::default(),
        music::lyrics(&state.http, &key, theme, seed.as_deref()),
    )
    .await
}


// --- Project lifecycle (local persistence) ----------------------------------
//
// Synchronous commands: each touches the on-disk project store under
// `$APPDATA/lumio/projects/<id>/`. Tauri runs sync commands on a dedicated
// thread, so blocking file I/O does not stall the async runtime.

#[tauri::command]
pub fn project_create(
    name: String,
    locale: Locale,
    aspect_ratio: AspectRatio,
    scenario: String,
    visual_direction: VisualDirection,
    app: AppHandle,
) -> Result<Project, ProjectError> {
    project::store_create(&app, name, locale, aspect_ratio, scenario, visual_direction)
}

#[tauri::command]
pub fn project_list(app: AppHandle) -> Result<Vec<ProjectSummary>, ProjectError> {
    project::store_list(&app)
}

#[tauri::command]
pub fn project_open(id: String, app: AppHandle) -> Result<Project, ProjectError> {
    project::store_open(&app, &id)
}

#[tauri::command]
pub fn project_save(project: Project, app: AppHandle) -> Result<Project, ProjectError> {
    project::store_save(&app, project)
}

// --- Version history (savepoints) ------------------------------------------
//
// See `docs/17-versioning-and-asset-store.md`. Savepoints are explicit
// commits at pipeline milestones; the working tree (partials) is always
// the durable source of truth. `restore_savepoint` is a user-initiated
// history-UI action; it overwrites working-tree partials from a chosen
// commit but never deletes `blobs/`.

#[tauri::command]
pub fn commit_savepoint(
    project_id: String,
    label: String,
    app: AppHandle,
) -> Result<String, ProjectError> {
    project::vcs::commit_savepoint(&app, &project_id, &label)
}

#[tauri::command]
pub fn savepoint_log(
    project_id: String,
    app: AppHandle,
) -> Result<Vec<project::vcs::Savepoint>, ProjectError> {
    project::vcs::log(&app, &project_id)
}

#[tauri::command]
pub fn restore_savepoint(
    project_id: String,
    commit_id: String,
    app: AppHandle,
) -> Result<(), ProjectError> {
    project::vcs::checkout(&app, &project_id, &commit_id)
}

#[tauri::command]
pub fn project_delete(id: String, app: AppHandle) -> Result<(), ProjectError> {
    project::store_delete(&app, &id)
}

/// Absolute path to a project's `assets/` directory. The frontend uses it to
/// write generated files via the fs plugin (local paths, never MiniMax URLs).
#[tauri::command]
pub fn project_assets_dir(id: String, app: AppHandle) -> Result<String, ProjectError> {
    Ok(project::project_assets_dir(&app, &id)?
        .to_string_lossy()
        .into_owned())
}

// --- Asset persistence ------------------------------------------------------

/// Persist a base64 image (from `image_generation`) into the project store.
#[tauri::command]
pub fn asset_save_image(
    project_id: String,
    data_url: String,
    source: AssetSource,
    app: AppHandle,
) -> Result<Asset, ProjectError> {
    project::save_image(&app, &project_id, &data_url, source)
}

/// Download a resolved MiniMax file URL (video / audio) into the project store.
#[tauri::command]
pub async fn asset_save_from_url(
    project_id: String,
    url: String,
    kind: AssetKind,
    source: AssetSource,
    state: State<'_, AppState>,
    app: AppHandle,
) -> Result<Asset, ProjectError> {
    project::save_from_url(&state.http, &app, &project_id, &url, kind, source).await
}

/// Copy a local temp file (e.g. speech MP3) into the project asset store.
#[tauri::command]
pub async fn asset_save_local(
    project_id: String,
    source_path: String,
    kind: AssetKind,
    source: AssetSource,
    app: AppHandle,
) -> Result<Asset, ProjectError> {
    project::save_local(&app, &project_id, &source_path, kind, source)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RenderResult {
    pub output_path: String,
    pub log: String,
}

/// Render the project's video clips to a final MP4 via the FFmpeg sidecar.
#[tauri::command]
pub async fn render_run(
    project: Project,
    app: AppHandle,
    catalog: State<'_, std::sync::Arc<crate::jobs::Catalog>>,
) -> Result<RenderResult, ProjectError> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| ProjectError::Other(format!("app data dir unavailable: {e}")))?
        .join("lumio")
        .join("projects")
        .join(&project.id)
        .join("render");
    let output = dir.join("output.mp4");
    let refs = JobRefs {
        project_id: Some(project.id.clone()),
        ..Default::default()
    };
    let inner = async {
        let log = crate::render::render_concat(&app, &project, output.clone()).await?;
        Ok::<_, ProjectError>(RenderResult {
            output_path: output.to_string_lossy().into_owned(),
            log,
        })
    };
    run_tracked_sync(
        &catalog,
        JobKind::Render,
        JobKind::Render.title_key(),
        refs,
        inner,
    )
    .await
}

// --- Asset upload (for video references, music cover reference, voice clone) ---

/// Upload a local file to MiniMax and return its `file_id`. Used for video
/// reference images, music cover source, and voice-clone samples.
#[tauri::command]
pub async fn files_upload(
    _project_id: String,
    path: String,
    purpose: String,
    state: State<'_, AppState>,
) -> Result<i64, ProjectError> {
    let key = state.require_key().map_err(|e| ProjectError::Other(format!("{e}")))?;
    crate::minimax::files::upload(&state.http, &key, &purpose, &path)
        .await
        .map_err(|e| ProjectError::Other(format!("files upload: {e}")))
}

/// Resolve a `file_id` to a temporary download URL (valid ~9h).
#[tauri::command]
pub async fn files_retrieve_url(
    file_id: String,
    state: State<'_, AppState>,
) -> Result<String, ProjectError> {
    let key = state.require_key().map_err(|e| ProjectError::Other(format!("{e}")))?;
    crate::minimax::files::retrieve(&state.http, &key, &file_id)
        .await
        .map_err(|e| ProjectError::Other(format!("files retrieve: {e}")))
}
/// Upload an existing local image asset to MiniMax and return its public
/// download URL (~9h). Used to feed a character's canonical face back into
/// `image-01` as a `subject_reference` for on-model variations.
#[tauri::command]
pub async fn asset_resolve_url(
    project_id: String,
    asset_id: String,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<String, ProjectError> {
    let key = state.require_key().map_err(|e| ProjectError::Other(format!("{e}")))?;
    let project = project::store_open(&app, &project_id)?;
    let asset = project
        .assets
        .iter()
        .find(|a| a.id == asset_id)
        .ok_or_else(|| ProjectError::Other(format!("asset not found: {asset_id}")))?;
    let path = std::path::Path::new(&asset.path);
    if !path.exists() {
        return Err(ProjectError::Other(format!(
            "asset missing on disk: {}",
            asset.path
        )));
    }
    project::video_ref::upload_and_resolve(&state.http, &key, path)
        .await
        .map_err(|e| ProjectError::Other(format!("asset upload: {e}")))
}

/// Extract the last frame of a video clip as a PNG (used for shot chaining).
#[tauri::command]
pub async fn video_extract_last_frame(
    project_id: String,
    clip_path: String,
    app: AppHandle,
) -> Result<String, ProjectError> {
    let path = std::path::PathBuf::from(&clip_path);
    let out = crate::project::frame_extract::extract_last_frame(&app, &project_id, &path)
        .await
        .map_err(|e| ProjectError::Other(format!("frame extract: {e}")))?;
    Ok(out.to_string_lossy().into_owned())
}

// --- Voice clone / design ---

#[tauri::command]
pub async fn voice_clone(
    project_id: String,
    sample_asset_id: String,
    label: String,
    language: String,
    state: State<'_, AppState>,
    app: AppHandle,
) -> Result<Voice, ProjectError> {
    let key = state.require_key().map_err(|e| ProjectError::Other(format!("{e}")))?;
    let project = crate::project::store::store_open(&app, &project_id)?;
    let sample_path = project
        .assets
        .iter()
        .find(|a| a.id == sample_asset_id)
        .ok_or_else(|| ProjectError::Invalid(format!("sample asset not found: {sample_asset_id}")))?;
    let path = crate::project::voice::resolve_sample_path(&app, &sample_path.path)?;
    let voice_id = crate::project::voice::clone(&state.http, &key, &path)
        .await
        .map_err(|e| ProjectError::Other(format!("voice clone: {e}")))?;
    let lang = parse_language(&language);
    Ok(crate::project::voice::build_cloned(voice_id, label, sample_asset_id, lang))
}

#[tauri::command]
pub async fn voice_design(
    label: String,
    design_prompt: String,
    preview_text: String,
    language: String,
    state: State<'_, AppState>,
) -> Result<Voice, ProjectError> {
    let key = state.require_key().map_err(|e| ProjectError::Other(format!("{e}")))?;
    let voice_id = crate::project::voice::design(&state.http, &key, &design_prompt, &preview_text)
        .await
        .map_err(|e| ProjectError::Other(format!("voice design: {e}")))?;
    let lang = parse_language(&language);
    Ok(crate::project::voice::build_designed(voice_id, label, design_prompt, lang))
}

fn parse_language(s: &str) -> Language {
    match s {
        "ko" => Language::Ko,
        "zh" => Language::Zh,
        "ja" => Language::Ja,
        "es" => Language::Es,
        _ => Language::En,
    }
}

// --- Async long-form speech ---

#[tauri::command]
pub async fn speech_synthesize_async(
    project_id: String,
    text: String,
    voice_id: String,
    model: Option<String>,
    state: State<'_, AppState>,
    app: AppHandle,
    catalog: State<'_, std::sync::Arc<crate::jobs::Catalog>>,
) -> Result<Asset, ProjectError> {
    let key = state.require_key().map_err(|e| ProjectError::Other(format!("{e}")))?;
    let refs = JobRefs {
        project_id: Some(project_id.clone()),
        ..Default::default()
    };
    let result = run_tracked_sync(
        &catalog,
        JobKind::Speech,
        JobKind::Speech.title_key(),
        refs,
        crate::project::speech_long::run(
            &app,
            &state.http,
            &key,
            &project_id,
            &text,
            &voice_id,
            model.as_deref(),
        ),
    )
    .await;
    emit_remains(&state, &app).await;
    result
}
// --- Music cover ---

#[tauri::command]
pub async fn music_cover(
    project_id: String,
    reference_audio_path: String,
    prompt: String,
    lyrics: Option<String>,
    state: State<'_, AppState>,
    app: AppHandle,
    catalog: State<'_, std::sync::Arc<crate::jobs::Catalog>>,
) -> Result<Asset, ProjectError> {
    let key = state.require_key().map_err(|e| ProjectError::Other(format!("{e}")))?;
    let path = std::path::PathBuf::from(&reference_audio_path);
    let url = crate::project::music_cover::upload_reference(&state.http, &key, &path)
        .await
        .map_err(|e| ProjectError::Other(format!("music cover reference upload: {e}")))?;
    let refs = JobRefs {
        project_id: Some(project_id.clone()),
        ..Default::default()
    };
    run_tracked_sync(
        &catalog,
        JobKind::Music,
        JobKind::Music.title_key(),
        refs,
        crate::project::music_cover::run_cover(
            &app,
            &state.http,
            &key,
            &project_id,
            &url,
            &prompt,
            lyrics.as_deref(),
        ),
    )
    .await
}

/// Generate a visual cover art image for a music asset (docs/19 §7).
/// Returns a new `image` Asset with `source.coverForMusicAssetId` set.
#[tauri::command]
pub async fn music_visual_cover(
    project_id: String,
    music_asset_id: String,
    prompt: String,
    aspect_ratio: Option<String>,
    state: State<'_, AppState>,
    app: AppHandle,
) -> Result<Asset, ProjectError> {
    let key = state.require_key().map_err(|e| ProjectError::Other(format!("{e}")))?;
    let ar = aspect_ratio.as_deref().unwrap_or("1:1");
    crate::project::music_visual_cover::generate_visual_cover(
        &app,
        &state.http,
        &key,
        &project_id,
        &music_asset_id,
        &prompt,
        ar,
    )
    .await
}
// --- Ledger -----------------------------------------------------------------

/// Read all usage ledger entries for a project.
#[tauri::command]
pub fn ledger_get(
    project_id: String,
    app: AppHandle,
) -> Result<Vec<UsageEntry>, ProjectError> {
    crate::project::ledger::read_ledger(&app, &project_id)
}
// --- Generation presets -------------------------------------------------------

/// Return the project's generation presets, or `None` if never configured.
#[tauri::command]
pub fn presets_get(
    project_id: String,
    app: AppHandle,
) -> Result<Option<GenerationPresets>, ProjectError> {
    let project = crate::project::store::store_open(&app, &project_id)?;
    Ok(project.presets)
}

/// Save generation presets into the project. Returns the saved presets.
#[tauri::command]
pub fn presets_set(
    project_id: String,
    presets: GenerationPresets,
    app: AppHandle,
) -> Result<GenerationPresets, ProjectError> {
    let mut project = crate::project::store::store_open(&app, &project_id)?;
    project.presets = Some(presets.clone());
    crate::project::store::store_save(&app, project)?;
    Ok(presets)
}

// --- Host introspection (CN toggle) ---

/// Returns the currently active API base URL so the UI can show which host
/// is in effect. Reads the `LUMIO_MINIMAX_HOST` env var.
#[tauri::command]
pub fn minimax_active_host() -> String {
    crate::minimax::client::api_base()
}

// --- RenderJob persistence ---

/// Append a `RenderJob` record to the project. The actual render result is
/// saved separately by the caller; this command records the job metadata.
#[tauri::command]
pub fn render_job_record(
    project_id: String,
    job: RenderJob,
    app: AppHandle,
) -> Result<(), ProjectError> {
    let mut project = crate::project::store::store_open(&app, &project_id)?;
    project.render_jobs.push(job);
    crate::project::store::store_save(&app, project)?;
    Ok(())
}

// --- Background-jobs catalog (docs/18) -------------------------------------
//
// The catalog is the single source of truth for in-flight work. The webview
// subscribes to `minimax://job` once at boot and mirrors the result in
// `src/stores/jobs.ts`. The commands here are the read/control surface.

/// All jobs, newest first. Used by the bell popover and the **History** tab.
#[tauri::command]
pub fn jobs_list(state: State<'_, std::sync::Arc<crate::jobs::Catalog>>) -> Vec<Job> {
    state.list()
}

/// Subset of `jobs_list` where `status.is_active()`. Used by the header
/// bell badge — count = `length(jobs_active)`.
#[tauri::command]
pub fn jobs_active(state: State<'_, std::sync::Arc<crate::jobs::Catalog>>) -> Vec<Job> {
    state.list_active()
}

/// Signal cancel on a job. The worker observes the signal at its next safe
/// boundary; the catalog keeps the job in `running` (or whatever it was)
/// until the worker calls `complete` / `fail` itself. If the job is
/// already terminal, this is a no-op and returns the current state.
#[tauri::command]
pub fn jobs_cancel(
    id: String,
    state: State<'_, std::sync::Arc<crate::jobs::Catalog>>,
) -> Option<Job> {
    state.cancel(&id)
}

/// Hide a terminal job from the bell badge. Preserved in the on-disk log
/// and the **History** tab. **Retry** still works.
#[tauri::command]
pub fn jobs_dismiss(
    id: String,
    state: State<'_, std::sync::Arc<crate::jobs::Catalog>>,
) -> Option<Job> {
    state.dismiss(&id)
}

/// Trim terminal jobs older than 7 days. Returns the number of jobs
/// removed. The cap is hardcoded for v1; later, expose via settings.
#[tauri::command]
pub fn jobs_clear_history(
    state: State<'_, std::sync::Arc<crate::jobs::Catalog>>,
) -> usize {
    state.trim_terminal(std::time::Duration::from_secs(7 * 24 * 60 * 60))
}

// --- Generic catalog commands (docs/18) -----------------------------------
//
// Three thin commands let the webview drive the catalog directly for
// kinds whose work is not background-polled by the backend (e.g. a
// streaming screenplay expansion whose upstream is an SSE connection the
// Rust side doesn't own). The backend remains the source of truth —
// emitted events and persisted state both flow through the catalog.

/// Register a new job. The webview generates the id and references; the
/// catalog emits the queued event and returns the canonical job.
#[tauri::command]
pub fn jobs_register(
    job: Job,
    state: State<'_, std::sync::Arc<crate::jobs::Catalog>>,
) -> Job {
    let handle = state.create(job);
    // The handle exists for a worker to signal cancel; the webview
    // caller doesn't need it back. We do, however, want the canonical
    // record (with `startedAt` filled by the catalog).
    state.get(&handle.id).expect("just-created job must exist")
}

/// Update progress on an active job. Idempotent; no-op on terminal jobs.
#[tauri::command]
pub fn jobs_progress(
    id: String,
    progress: f32,
    state: State<'_, std::sync::Arc<crate::jobs::Catalog>>,
) -> Option<Job> {
    state.set_progress(&id, progress)
}

/// Mark a webview-driven job as succeeded. Pass the optional result
/// payload (asset id, output path, etc.) so **View** in the bell can
/// deep-link.
#[tauri::command]
pub fn jobs_complete(
    id: String,
    result: Option<JobResult>,
    state: State<'_, std::sync::Arc<crate::jobs::Catalog>>,
) -> Option<Job> {
    state.complete(&id, result.unwrap_or_default())
}

/// Mark a webview-driven job as failed. The webview passes the localized
/// error string; the catalog stores it on the job and emits a final
/// event so the bell can surface a toast.
#[tauri::command]
pub fn jobs_fail(
    id: String,
    message: String,
    state: State<'_, std::sync::Arc<crate::jobs::Catalog>>,
) -> Option<Job> {
    state.fail(&id, message)
}

// --- Pipeline partial writer (doc 19) ---------------------------------------

/// Write a single partial file (e.g. `outline.json`, `music_brief.json`,
/// `characters/<id>.json`) atomically into the project directory. The
/// frontend calls this after each pipeline stage completes so the result
/// is durable before the next stage starts. The write is temp+rename
/// (same-filesystem atomic under POSIX).
#[tauri::command]
pub fn write_partial(
    project_id: String,
    name: String,
    bytes: Vec<u8>,
    app: AppHandle,
) -> Result<(), String> {
    let dir = crate::project::store::project_dir(&app, &project_id)
        .map_err(|e| e.to_string())?;
    // Allow subdirectories (e.g. "characters/<id>.json").
    // Reject path traversal — `name` must stay inside the project dir.
    if name.split('/').any(|seg| seg == "..") {
        return Err(format!("invalid partial name: {name}"));
    }
    let target = dir.join(&name);
    if let Some(parent) = target.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("mkdir partial parent: {e}"))?;
    }
    let tmp = target.with_extension("json.tmp");
    std::fs::write(&tmp, &bytes).map_err(|e| format!("write partial tmp: {e}"))?;
    std::fs::rename(&tmp, &target).map_err(|e| format!("rename partial tmp: {e}"))?;
    Ok(())
}