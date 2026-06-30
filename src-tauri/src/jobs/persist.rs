//! Persistence — `$APPDATA/lumio/jobs.json` as the audit log. The file is
//! rewritten atomically (write to `*.tmp`, then `rename`) on every change.
//!
//! Reads happen on boot and on every command that touches a job. To avoid
//! the cost of re-reading the file on every access, the in-memory catalog
//! keeps a `BTreeMap<String, Job>` and the file is a shadow that the
//! catalog refreshes on load and writes when the catalog flushes.

use std::collections::BTreeMap;
use std::fs;
use std::path::PathBuf;
#[cfg(test)]
use std::path::Path;

use tauri::Manager;

use crate::jobs::model::Job;

const JOBS_FILE: &str = "jobs.json";

fn jobs_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let base = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("app data dir: {e}"))?;
    Ok(base.join("lumio").join(JOBS_FILE))
}

/// Snapshot of all jobs, keyed by id. Stable on disk; the webview sees
/// `Vec<Job>` (the catalog turns the map into a sorted vec per query).
#[derive(Debug, Default, serde::Serialize, serde::Deserialize)]
struct JobsFile {
    #[serde(default)]
    jobs: BTreeMap<String, Job>,
}

pub fn load(app: &tauri::AppHandle) -> Result<BTreeMap<String, Job>, String> {
    let path = jobs_path(app)?;
    if !path.exists() {
        return Ok(BTreeMap::new());
    }
    let bytes = fs::read(&path).map_err(|e| format!("read jobs.json: {e}"))?;
    if bytes.is_empty() {
        return Ok(BTreeMap::new());
    }
    let parsed: JobsFile =
        serde_json::from_slice(&bytes).map_err(|e| format!("parse jobs.json: {e}"))?;
    Ok(parsed.jobs)
}

pub fn save(
    app: &tauri::AppHandle,
    jobs: &BTreeMap<String, Job>,
) -> Result<(), String> {
    let path = jobs_path(app)?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("mkdir jobs dir: {e}"))?;
    }
    let tmp = path.with_extension("json.tmp");
    let file = JobsFile {
        jobs: jobs.clone(),
    };
    let bytes = serde_json::to_vec_pretty(&file).map_err(|e| format!("serialize jobs: {e}"))?;
    fs::write(&tmp, &bytes).map_err(|e| format!("write jobs tmp: {e}"))?;
    fs::rename(&tmp, &path).map_err(|e| format!("rename jobs tmp: {e}"))?;
    Ok(())
}

/// Helper for tests / recovery: read the on-disk file directly from a path
/// (bypasses `AppHandle`). Mirrors `load` but takes a path.
#[cfg(test)]
pub fn load_at(path: &Path) -> Result<BTreeMap<String, Job>, String> {
    if !path.exists() {
        return Ok(BTreeMap::new());
    }
    let bytes = fs::read(path).map_err(|e| format!("read jobs.json: {e}"))?;
    if bytes.is_empty() {
        return Ok(BTreeMap::new());
    }
    let parsed: JobsFile =
        serde_json::from_slice(&bytes).map_err(|e| format!("parse jobs.json: {e}"))?;
    Ok(parsed.jobs)
}
