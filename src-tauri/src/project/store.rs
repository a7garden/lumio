//! On-disk project persistence under `$APPDATA/lumio/projects/<id>/`.
//!
//! Layout (see `docs/17-versioning-and-asset-store.md`):
//! ```text
//! $APPDATA/lumio/
//! └─ projects/
//!    └─ <projectId>/
//!       ├─ project.json   # the Project tree, WITHOUT assets
//!       ├─ manifest.json  # the assets vec (content-addressed; see docs/17)
//!       ├─ blobs/         # generated binaries, named by SHA-256
//!       └─ assets/        # (legacy; frame-extraction scratch only)
//! ```
//!
//! `store_save` serializes the in-memory `Project` in two pieces: the body
//! minus `assets` to `project.json`, and the `assets` vec alone to
//! `manifest.json`. `store_open` reads both and reassembles. The in-memory
//! `Project` (and the TS contract) keep `assets` as a single field — the split
//! is serialization-only, so the frontend and render layer are untouched.
//! Write-ownership of the manifest (backend) vs partials (frontend) is a
//! phase-3 concern, not handled here.

use std::fs;
use std::path::{Path, PathBuf};

use tauri::{AppHandle, Manager};

use crate::project::error::ProjectError;
use crate::project::model::{
    Act, AspectRatio, Asset, Locale, LookDev, MusicBrief, Outline, Project, ProjectSummary,
    Screenplay, Timeline, VisualDirection, Voice,
};

const PROJECT_DIR: &str = "lumio";
const PROJECTS_SUBDIR: &str = "projects";
const PROJECT_FILE: &str = "project.json";
const ASSETS_SUBDIR: &str = "assets";
const MANIFEST_FILE: &str = "manifest.json";
const SCENARIO_FILE: &str = "scenario.md";
const SCREENPLAY_FILE: &str = "screenplay.json";
const LOOKDEV_FILE: &str = "lookdev.json";
const TIMELINE_FILE: &str = "timeline.json";
const VOICES_FILE: &str = "voices.json";
const OUTLINE_FILE: &str = "outline.json";
const MUSIC_BRIEF_FILE: &str = "music_brief.json";

/// Root of all Lumio projects on this device.
fn projects_root(app: &AppHandle) -> Result<PathBuf, ProjectError> {
    let base = app
        .path()
        .app_data_dir()
        .map_err(|e| ProjectError::Other(format!("app data dir unavailable: {e}")))?;
    Ok(base.join(PROJECT_DIR).join(PROJECTS_SUBDIR))
}

pub(crate) fn project_dir(app: &AppHandle, id: &str) -> Result<PathBuf, ProjectError> {
    Ok(projects_root(app)?.join(id))
}

/// Absolute path to a project's `assets/` directory (created on demand).
pub fn project_assets_dir(app: &AppHandle, id: &str) -> Result<PathBuf, ProjectError> {
    let dir = project_dir(app, id)?.join(ASSETS_SUBDIR);
    fs::create_dir_all(&dir)?;
    Ok(dir)
}

/// Absolute path to a project's `blobs/` directory — the content-addressed
/// store for generated binaries. Asset ids are SHA-256s of the bytes, so the
/// kind (image/video/audio) no longer needs its own subdirectory. Created on
/// demand. See `docs/17-versioning-and-asset-store.md`.
pub fn project_blobs_dir(app: &AppHandle, id: &str) -> Result<PathBuf, ProjectError> {
    let dir = project_dir(app, id)?.join("blobs");
    fs::create_dir_all(&dir)?;
    Ok(dir)
}

fn now_iso() -> String {
    chrono::Utc::now().to_rfc3339()
}

fn empty_screenplay() -> Screenplay {
    Screenplay {
        acts: Vec::new(),
        raw_expand: None,
    }
}

fn count_shots(project: &Project) -> u32 {
    project
        .screenplay
        .acts
        .iter()
        .flat_map(|a| a.scenes.iter())
        .map(|s| s.shots.len() as u32)
        .sum()
}

/// Create a new empty project, persist it, and return the full tree.
pub fn store_create(
    app: &AppHandle,
    name: String,
    locale: Locale,
    aspect_ratio: AspectRatio,
    scenario: String,
    visual_direction: VisualDirection,
) -> Result<Project, ProjectError> {
    let id = uuid::Uuid::new_v4().to_string();
    let now = now_iso();
    let project = Project {
        id: id.clone(),
        name,
        created_at: now.clone(),
        updated_at: now,
        locale,
        aspect_ratio,
        visual_direction,
        scenario,
        screenplay: empty_screenplay(),
        look_dev: LookDev::default(),
        timeline: Timeline::default(),
        assets: Vec::new(),
        voices: Vec::new(),
        render_jobs: Vec::new(),
        presets: None,
        outline: None,
        music_brief: None,
    };

    let dir = project_dir(app, &id)?;
    fs::create_dir_all(&dir)?;
    project_assets_dir(app, &id)?;
    // Initialize per-project git history (docs/17). Idempotent.
    super::vcs::init(app, &id)
        .map_err(|e| ProjectError::Other(format!("vcs init: {e}")))?;
    write_project(app, &project)?;
    Ok(project)
}

/// List all projects as lightweight summaries (newest first).
pub fn store_list(app: &AppHandle) -> Result<Vec<ProjectSummary>, ProjectError> {
    let root = projects_root(app)?;
    if !root.exists() {
        return Ok(Vec::new());
    }

    let mut summaries = Vec::new();
    for entry in fs::read_dir(&root)? {
        let entry = entry?;
        if !entry.file_type()?.is_dir() {
            continue;
        }
        let path = entry.path().join(PROJECT_FILE);
        if !path.exists() {
            continue;
        }
        match read_project_file(&path) {
            Ok(mut project) => {
                // Phase 3: scenario + screenplay live in their own partials;
                // layer them so the dashboard summary stays correct
                // (shot_count reads screenplay.acts).
                layer_string(&entry.path().join(SCENARIO_FILE), |s| project.scenario = s)?;
                layer_json(&entry.path().join(SCREENPLAY_FILE), |v: Screenplay| project.screenplay = v)?;
                let shot_count = count_shots(&project);
                let Project {
                    id,
                    name,
                    created_at,
                    updated_at,
                    locale,
                    aspect_ratio,
                    scenario,
                    ..
                } = project;
                summaries.push(ProjectSummary {
                    id,
                    name,
                    created_at,
                    updated_at,
                    locale,
                    aspect_ratio,
                    scenario,
                    shot_count,
                });
            }
            Err(e) => tracing::warn!("skipping unreadable project: {e}"),
        }
    }

    summaries.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    Ok(summaries)
}

/// Load the full project tree. Reads `project.json` (meta only), then layers
/// each partial — `scenario.md`, `screenplay.json`, `lookdev.json`,
/// `timeline.json`, `voices.json`, `manifest.json` — on top when present. A
/// legacy single-file `project.json` carrying the full tree inline still
/// loads: partials only override the fields they exist for.
pub fn store_open(app: &AppHandle, id: &str) -> Result<Project, ProjectError> {
    let dir = project_dir(app, id)?;
    let path = dir.join(PROJECT_FILE);
    if !path.exists() {
        return Err(ProjectError::NotFound(id.to_string()));
    }
    let mut project = read_project_file(&path)?;
    layer_string(&dir.join(SCENARIO_FILE), |s| project.scenario = s)?;
    layer_json(&dir.join(SCREENPLAY_FILE), |v: Screenplay| project.screenplay = v)?;
    layer_json(&dir.join(LOOKDEV_FILE), |v: LookDev| project.look_dev = v)?;
    layer_json(&dir.join(TIMELINE_FILE), |v: Timeline| project.timeline = v)?;
    layer_json(&dir.join(VOICES_FILE), |v: Vec<Voice>| project.voices = v)?;
    layer_json(&dir.join(OUTLINE_FILE), |v: Outline| project.outline = Some(v))?;
    layer_json(&dir.join(MUSIC_BRIEF_FILE), |v: MusicBrief| project.music_brief = Some(v))?;
    layer_json(&dir.join(MANIFEST_FILE), |v: Vec<Asset>| project.assets = v)?;

    // Pipeline v1 migration (doc 19): if no flag file and screenplay has acts
    // but no per-act directory, extract acts to per-act files non-destructively.
    let acts_dir = dir.join("screenplay").join("acts");
    let flag = dir.join(".lumio-pipeline-v1");
    if !flag.exists() && !acts_dir.exists() && !project.screenplay.acts.is_empty() {
        if let Err(e) = migrate_pipeline_v1(&dir, &project) {
            // Non-destructive: don't write flag on failure. Legacy partials are untouched.
            eprintln!("pipeline v1 migration skipped: {e}");
        } else {
            let _ = fs::write(&flag, b"1");
        }
    }

    // Authority assembly: if per-act files exist, they override screenplay.json.
    if acts_dir.exists() {
        let mut assembled = Vec::new();
        if let Ok(entries) = fs::read_dir(&acts_dir) {
            let mut acts: Vec<Act> = entries
                .filter_map(|e| e.ok())
                .filter_map(|e| {
                    let bytes = fs::read(e.path()).ok()?;
                    serde_json::from_slice(&bytes).ok()
                })
                .collect();
            // Order by outline act sequence if available, otherwise by id.
            if let Some(outline) = &project.outline {
                let order: Vec<&str> = outline.acts.iter().map(|a| a.id.as_str()).collect();
                acts.sort_by_key(|a| order.iter().position(|id| id == &a.id).unwrap_or(usize::MAX));
            } else {
                acts.sort_by(|a, b| a.id.cmp(&b.id));
            }
            assembled = acts;
        }
        if !assembled.is_empty() {
            project.screenplay.acts = assembled;
        }
    }

    Ok(project)
}

/// One-shot non-destructive migration: extract acts and characters to
/// per-artifact files. Legacy partials are never deleted.
fn migrate_pipeline_v1(dir: &Path, project: &Project) -> Result<(), ProjectError> {
    let acts_dir = dir.join("screenplay").join("acts");
    fs::create_dir_all(&acts_dir)?;

    // Extract acts to per-act files.
    for act in &project.screenplay.acts {
        let bytes = serde_json::to_vec_pretty(act)
            .map_err(|e| ProjectError::Other(format!("serialize act: {e}")))?;
        write_atomic(&acts_dir.join(format!("{}.json", act.id)), &bytes)?;
    }

    // Write a minimal outline.json so resume logic works.
    let outline = Outline {
        premise: String::new(),
        length: String::from("short"),
        characters: project
            .look_dev
            .characters
            .iter()
            .map(|c| crate::project::model::CharacterRoster {
                id: c.id.clone(),
                name: c.name.clone(),
                role: c.role.clone().unwrap_or_default(),
            })
            .collect(),
        acts: project
            .screenplay
            .acts
            .iter()
            .map(|a| crate::project::model::ActSkeleton {
                id: a.id.clone(),
                title: a.title.clone(),
                summary: a.summary.clone(),
                scenes: a
                    .scenes
                    .iter()
                    .map(|s| crate::project::model::SceneSkeleton {
                        id: s.id.clone(),
                        heading: s.heading.clone(),
                        location: s.location.clone(),
                        time_of_day: s.time_of_day,
                        mood: s.mood.clone(),
                    })
                    .collect(),
            })
            .collect(),
    };
    let outline_bytes = serde_json::to_vec_pretty(&outline)
        .map_err(|e| ProjectError::Other(format!("serialize outline: {e}")))?;
    write_atomic(&dir.join(OUTLINE_FILE), &outline_bytes)?;

    Ok(())
}

/// Persist the full project tree, stamping `updatedAt`.
pub fn store_save(app: &AppHandle, mut project: Project) -> Result<Project, ProjectError> {
    project.updated_at = now_iso();
    // Ensure the directory exists (handles manually-moved projects).
    fs::create_dir_all(project_dir(app, &project.id)?)?;
    write_project(app, &project)?;
    Ok(project)
}

/// Delete a project and all its assets.
pub fn store_delete(app: &AppHandle, id: &str) -> Result<(), ProjectError> {
    let dir = project_dir(app, id)?;
    if dir.exists() {
        fs::remove_dir_all(&dir).map_err(|e| {
            // If the directory vanished between the check and the removal,
            // treat it as already deleted.
            if e.kind() == std::io::ErrorKind::NotFound {
                ProjectError::NotFound(id.to_string())
            } else {
                ProjectError::Io(e.to_string())
            }
        })?;
    }
    Ok(())
}

fn write_project(app: &AppHandle, project: &Project) -> Result<(), ProjectError> {
    let dir = project_dir(app, &project.id)?;
    // Authority model (doc 19): when per-act files exist, screenplay.json
    // carries acts:[] to avoid divergence. The frontend is the sole writer
    // of per-act files via write_partial.
    let acts_dir = dir.join("screenplay").join("acts");
    let mut for_serialization = project.clone();
    if acts_dir.exists() {
        for_serialization.screenplay.acts = Vec::new();
    }
    for (name, bytes) in serialize_partials(&for_serialization)? {
        write_atomic(&dir.join(name), &bytes)?;
    }
    Ok(())
}

fn read_project_file(path: &PathBuf) -> Result<Project, ProjectError> {
    let bytes = fs::read(path)?;
    serde_json::from_slice(&bytes).map_err(ProjectError::from)
}

// --- split / reassembly helpers --------------------------------------------

/// Split a `Project` into its on-disk partials as `(filename, bytes)` pairs.
/// `project.json` carries only meta — the split-out sections are removed;
/// each section becomes its own file so git diffs stay narrow (docs/17).
/// `scenario.md` is raw UTF-8 text (markdown); the rest are pretty JSON.
/// Pure function — unit-testable without an `AppHandle`.
fn serialize_partials(
    project: &Project,
) -> Result<Vec<(&'static str, Vec<u8>)>, ProjectError> {
    let mut meta = serde_json::to_value(project)
        .map_err(|e| ProjectError::Other(format!("serialize project: {e}")))?;
    if let Some(obj) = meta.as_object_mut() {
        for key in ["scenario", "screenplay", "lookDev", "timeline", "voices", "assets", "outline", "musicBrief"] {
            obj.remove(key);
        }
    }
    let project_json = serde_json::to_string_pretty(&meta)
        .map_err(|e| ProjectError::Other(format!("stringify project: {e}")))?;

    let mut partials = vec![
        (PROJECT_FILE, project_json.into_bytes()),
        (SCENARIO_FILE, project.scenario.as_bytes().to_vec()),
        (SCREENPLAY_FILE, to_bytes(&project.screenplay)?),
        (LOOKDEV_FILE, to_bytes(&project.look_dev)?),
        (TIMELINE_FILE, to_bytes(&project.timeline)?),
        (VOICES_FILE, to_bytes(&project.voices)?),
        (MANIFEST_FILE, to_bytes(&project.assets)?),
    ];
    if let Some(outline) = &project.outline {
        partials.push((OUTLINE_FILE, to_bytes(outline)?));
    }
    if let Some(brief) = &project.music_brief {
        partials.push((MUSIC_BRIEF_FILE, to_bytes(brief)?));
    }
    Ok(partials)
}

fn to_bytes<T: serde::Serialize>(v: &T) -> Result<Vec<u8>, ProjectError> {
    serde_json::to_vec_pretty(v)
        .map_err(|e| ProjectError::Other(format!("serialize section: {e}")))
}

/// If `path` exists, read it as UTF-8 text and pass the string to `apply`.
fn layer_string<F: FnOnce(String)>(path: &Path, apply: F) -> Result<(), ProjectError> {
    if path.exists() {
        let s = fs::read_to_string(path)?;
        apply(s);
    }
    Ok(())
}

/// If `path` exists, read and deserialize it as JSON, then pass to `apply`.
fn layer_json<T: serde::de::DeserializeOwned, F: FnOnce(T)>(
    path: &Path,
    apply: F,
) -> Result<(), ProjectError> {
    if path.exists() {
        let bytes = fs::read(path)?;
        let v: T = serde_json::from_slice(&bytes).map_err(ProjectError::from)?;
        apply(v);
    }
    Ok(())
}

/// Stage `bytes` to a temp file in the same directory, then rename. A same-
/// filesystem rename is atomic under POSIX, so a crash mid-write never leaves
/// a truncated file. The `.tmp` suffix keeps the temp file next to its target.
fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), ProjectError> {
    let mut tmp = path.as_os_str().to_owned();
    tmp.push(".tmp");
    let tmp = PathBuf::from(tmp);
    fs::write(&tmp, bytes)?;
    fs::rename(&tmp, path)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::project::model::{AssetKind, AssetSource, Scene, TimeOfDay};

    fn project_with_asset() -> Project {
        Project {
            id: "p1".into(),
            name: "test".into(),
            created_at: "2026-01-01T00:00:00Z".into(),
            updated_at: "2026-01-01T00:00:00Z".into(),
            locale: Locale::En,
            aspect_ratio: AspectRatio::Landscape,
            visual_direction: VisualDirection::default(),
            scenario: "A neon-soaked Seoul night.".into(),
            screenplay: Screenplay::default(),
            look_dev: LookDev::default(),
            timeline: Timeline::default(),
            assets: vec![Asset {
                id: "abc123".into(),
                kind: AssetKind::Image,
                path: "/tmp/blobs/ab/c123.png".into(),
                mime: "image/png".into(),
                width: None,
                height: None,
                duration_ms: None,
                cost_usd: None,
                currency: None,
                mini_max_file_id: None,
                name: None,
                source: AssetSource::default(),
                created_at: "2026-01-01T00:00:00Z".into(),
            }],
            voices: Vec::new(),
            render_jobs: Vec::new(),
            presets: None,
            outline: None,
            music_brief: None,
        }
    }

    #[test]
    fn serialize_partials_emits_all_sections() {
        let project = project_with_asset();
        let partials = serialize_partials(&project).unwrap();
        let names: Vec<&str> = partials.iter().map(|(n, _)| *n).collect();
        for expected in [
            PROJECT_FILE,
            SCENARIO_FILE,
            SCREENPLAY_FILE,
            LOOKDEV_FILE,
            TIMELINE_FILE,
            VOICES_FILE,
            MANIFEST_FILE,
        ] {
            assert!(names.contains(&expected), "missing partial: {expected}");
        }
    }

    #[test]
    fn project_json_partial_omits_split_sections() {
        let project = project_with_asset();
        let partials = serialize_partials(&project).unwrap();
        let project_json = partials
            .iter()
            .find(|(n, _)| *n == PROJECT_FILE)
            .expect("project.json partial present");
        let pv: serde_json::Value = serde_json::from_slice(&project_json.1).unwrap();
        for key in ["scenario", "screenplay", "lookDev", "timeline", "voices", "assets"] {
            assert!(pv.get(key).is_none(), "project.json must omit {}", key);
        }
    }

    #[test]
    fn scenario_partial_is_raw_markdown_text() {
        let project = project_with_asset();
        let partials = serialize_partials(&project).unwrap();
        let scenario_bytes = partials
            .iter()
            .find(|(n, _)| *n == SCENARIO_FILE)
            .expect("scenario.md partial present");
        assert_eq!(std::str::from_utf8(&scenario_bytes.1).unwrap(), project.scenario);
    }

    #[test]
    fn partials_round_trip_into_a_project() {
        let project = project_with_asset();
        let partials = serialize_partials(&project).unwrap();
        let find = |name: &str| {
            partials.iter().find(|(n, _)| *n == name).unwrap().1.clone()
        };

        // Start from project.json (meta) and re-layer every section exactly
        // as store_open does, minus the disk hop.
        let mut restored: Project = serde_json::from_slice(&find(PROJECT_FILE)).unwrap();
        restored.scenario = String::from_utf8_lossy(&find(SCENARIO_FILE)).into_owned();
        restored.screenplay = serde_json::from_slice(&find(SCREENPLAY_FILE)).unwrap();
        restored.look_dev = serde_json::from_slice(&find(LOOKDEV_FILE)).unwrap();
        restored.timeline = serde_json::from_slice(&find(TIMELINE_FILE)).unwrap();
        restored.voices = serde_json::from_slice(&find(VOICES_FILE)).unwrap();
        restored.assets = serde_json::from_slice(&find(MANIFEST_FILE)).unwrap();

        assert_eq!(restored.scenario, project.scenario);
        assert_eq!(
            serde_json::to_string(&restored.screenplay).unwrap(),
            serde_json::to_string(&project.screenplay).unwrap()
        );
        assert_eq!(
            serde_json::to_string(&restored.look_dev).unwrap(),
            serde_json::to_string(&project.look_dev).unwrap()
        );
        assert_eq!(
            serde_json::to_string(&restored.timeline).unwrap(),
            serde_json::to_string(&project.timeline).unwrap()
        );
        assert_eq!(
            serde_json::to_string(&restored.voices).unwrap(),
            serde_json::to_string(&project.voices).unwrap()
        );
        assert_eq!(restored.assets.len(), project.assets.len());
        assert_eq!(restored.assets[0].id, project.assets[0].id);
    }
    fn project_with_acts() -> Project {
        Project {
            id: "p2".into(),
            name: "acts-test".into(),
            created_at: "2026-01-01T00:00:00Z".into(),
            updated_at: "2026-01-01T00:00:00Z".into(),
            locale: Locale::En,
            aspect_ratio: AspectRatio::Landscape,
            visual_direction: VisualDirection::default(),
            scenario: "Test scenario.".into(),
            screenplay: Screenplay {
                acts: vec![
                    Act {
                        id: "act-1".into(),
                        title: "Act I".into(),
                        summary: "Beginning.".into(),
                        scenes: vec![Scene {
                            id: "scene-1".into(),
                            heading: "INT. ROOM — DAY".into(),
                            location: "Room".into(),
                            time_of_day: TimeOfDay::Day,
                            mood: "calm".into(),
                            dialogue: vec![],
                            shots: vec![],
                            look_dev_refs: vec![],
                            environment_seed_asset_id: None,
                        }],
                    },
                    Act {
                        id: "act-2".into(),
                        title: "Act II".into(),
                        summary: "Middle.".into(),
                        scenes: vec![],
                    },
                ],
                raw_expand: None,
            },
            look_dev: LookDev::default(),
            timeline: Timeline::default(),
            assets: vec![],
            voices: vec![],
            render_jobs: vec![],
            presets: None,
            outline: None,
            music_brief: None,
        }
    }

    #[test]
    fn migrate_pipeline_v1_extracts_acts() {
        let dir = std::env::temp_dir().join(format!("lumio-migrate-test-{}", std::process::id()));
        // Clean slate.
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        let project = project_with_acts();
        migrate_pipeline_v1(&dir, &project).unwrap();

        // Per-act files exist.
        let acts_dir = dir.join("screenplay").join("acts");
        assert!(acts_dir.join("act-1.json").exists());
        assert!(acts_dir.join("act-2.json").exists());


        // Outline.json exists with roster.
        assert!(dir.join("outline.json").exists());

        // Legacy screenplay.json is NOT deleted (non-destructive).
        // (We didn't write it in this test, but the migration must not remove it.)

        // Per-act files parse as Act.
        let act1_bytes = std::fs::read(acts_dir.join("act-1.json")).unwrap();
        let act1: Act = serde_json::from_slice(&act1_bytes).unwrap();
        assert_eq!(act1.id, "act-1");
        assert_eq!(act1.scenes.len(), 1);

        // Cleanup.
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn migrate_pipeline_v1_outline_has_length() {
        let dir = std::env::temp_dir().join(format!("lumio-migrate-len-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        let project = project_with_acts();
        migrate_pipeline_v1(&dir, &project).unwrap();

        let outline_bytes = std::fs::read(dir.join("outline.json")).unwrap();
        let outline: Outline = serde_json::from_slice(&outline_bytes).unwrap();
        assert_eq!(outline.length, "short");
        assert_eq!(outline.acts.len(), 2);

        let _ = std::fs::remove_dir_all(&dir);
    }
}
