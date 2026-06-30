//! Per-project cost ledger (docs/12 §3.2 / §7).
//!
//! Each successful generation records a `UsageEntry` in `<project>/ledger.json`.
//! The aggregate powers the header-badge fallback ("estimated from local
//! ledger") and the Settings usage ledger list. Entries are also emitted over the
//! `minimax://usage-recorded` Tauri event so the webview can update the badge
//! without polling.

use std::fs;
use std::path::Path;

use chrono::Utc;
use tauri::{AppHandle, Emitter, Manager};
use uuid::Uuid;

use super::error::ProjectError;
use super::model::{AssetKind, BudgetCurrency, UsageEntry};
const LEDGER_FILE: &str = "ledger.json";

fn ledger_path(app: &AppHandle, project_id: &str) -> Result<std::path::PathBuf, ProjectError> {
    let base = app
        .path()
        .app_data_dir()
        .map_err(|e| ProjectError::Other(format!("app data dir: {e}")))?;
    Ok(base
        .join("lumio")
        .join("projects")
        .join(project_id)
        .join(LEDGER_FILE))
}

pub fn read_ledger(app: &AppHandle, project_id: &str) -> Result<Vec<UsageEntry>, ProjectError> {
    let path = ledger_path(app, project_id)?;
    if !path.exists() {
        return Ok(Vec::new());
    }
    let bytes = fs::read(&path)?;
    if bytes.is_empty() {
        return Ok(Vec::new());
    }
    Ok(serde_json::from_slice(&bytes)?)
}

pub fn write_ledger(
    app: &AppHandle,
    project_id: &str,
    entries: &[UsageEntry],
) -> Result<(), ProjectError> {
    let path = ledger_path(app, project_id)?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, serde_json::to_vec_pretty(entries)?)?;
    fs::rename(&tmp, &path)?;
    Ok(())
}

/// Append a new entry, emit it to the webview, and return the appended entry.
pub fn record(
    app: &AppHandle,
    project_id: &str,
    kind: AssetKind,
    cost_usd: f64,
    model: impl Into<String>,
    label: impl Into<String>,
) -> Result<UsageEntry, ProjectError> {
    let mut entries = read_ledger(app, project_id)?;
    let entry = UsageEntry {
        id: Uuid::new_v4().to_string(),
        kind,
        cost_usd,
        currency: BudgetCurrency::Usd,
        model: model.into(),
        occurred_at: Utc::now().to_rfc3339(),
        label: label.into(),
    };
    entries.push(entry.clone());
    write_ledger(app, project_id, &entries)?;
    let _ = app.emit("minimax://usage-recorded", &entry);
    Ok(entry)
}

pub fn total_usd(entries: &[UsageEntry]) -> f64 {
    entries.iter().map(|e| e.cost_usd).sum()
}

/// Sidecar for tests / future migration. Currently unused.
#[allow(dead_code)]
pub fn write_ledger_at(path: &Path, entries: &[UsageEntry]) -> Result<(), ProjectError> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::write(path, serde_json::to_vec_pretty(entries)?)?;
    Ok(())
}
