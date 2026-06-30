//! Job data model — the wire shape emitted to the webview and persisted to
//! `$APPDATA/lumio/jobs.json`. The webview mirrors this exact struct in
//! `src/stores/jobs.ts`; changes here MUST be mirrored there.
//!
//! A `Job` is a tracker, not a unit of work. The actual work (polling,
//! downloading, rendering) still happens in the orchestrators it has always
//! happened in. The catalog simply records what's in flight so the webview
//! can show progress, cancel, and survive a navigation or restart.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

/// What kind of generation this job represents. Determines the title key
/// (e.g. `jobs.kind.video`) and which command the **Retry** action re-invokes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum JobKind {
    Video,
    Image,
    Speech,
    Music,
    Lyrics,
    /// Generic text generation that isn't tied to a project artifact
    /// (e.g. ad-hoc chat completions, model probes). The screenplay
    /// pipeline uses `Screenplay` instead.
    Text,
    Screenplay,
    /// The final FFmpeg render of the timeline. Long-running; the
    /// orchestrator updates progress in coarse 0.0/0.5/1.0 ticks.
    Render,
}

impl JobKind {
    /// Stable title key; the webview pairs this with `titleArgs` to render
    /// the localized label (e.g. "Generate shot 1.2 WIDE").
    pub fn title_key(self) -> &'static str {
        match self {
            Self::Video => "jobs.kind.video",
            Self::Image => "jobs.kind.image",
            Self::Speech => "jobs.kind.speech",
            Self::Music => "jobs.kind.music",
            Self::Lyrics => "jobs.kind.lyrics",
            Self::Text => "jobs.kind.text",
            Self::Screenplay => "jobs.kind.screenplay",
            Self::Render => "jobs.kind.render",
        }
    }
}

/// Lifecycle states. Terminal states (`succeeded` / `failed` / `cancelled`)
/// never transition again.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum JobStatus {
    Queued,
    Running,
    Succeeded,
    Failed,
    Cancelled,
}

impl JobStatus {
    pub fn is_terminal(self) -> bool {
        matches!(self, Self::Succeeded | Self::Failed | Self::Cancelled)
    }

    pub fn is_active(self) -> bool {
        matches!(self, Self::Queued | Self::Running)
    }
}

/// Caller-supplied cross-references. The webview uses these to:
/// - Render context (e.g. shot location in the screenplay tree)
/// - Filter jobs by visible page (`refs.shotId`, `refs.actId`, etc.)
/// - Re-invoke the originating command on **Retry**
///
/// All fields are optional and stable across upgrades. Unknown fields are
/// preserved (the webview may add new ones over time).
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JobRefs {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub project_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub shot_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub act_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub scene_id: Option<String>,
    /// The text-generation request id for streaming jobs (screenplay).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub request_id: Option<String>,
    /// The upstream MiniMax task id (video, long-form speech, music cover).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub task_id: Option<String>,
    /// Free-form key/value bag for kind-specific data (e.g. shot mode,
    /// voice id). Avoid for new things — prefer a typed field above.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub extra: BTreeMap<String, String>,
}

/// Terminal-state success payload. Lets the webview deep-link straight to
/// the resulting asset (shot, speech clip, render output) without a second
/// round-trip to the project store.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JobResult {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub asset_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub output_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub asset_kind: Option<String>,
}

/// A single tracked generation. Serialized as JSON for both the Tauri
/// event payload (`minimax://job`) and the on-disk shadow file
/// (`$APPDATA/lumio/jobs.json`).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Job {
    pub id: String,
    pub kind: JobKind,
    /// I18n key (see [`JobKind::title_key`]). Optional overrides let
    /// callers supply a more specific key (e.g. `jobs.kind.shot`).
    pub title_key: String,
    /// Title interpolation args, e.g. `{"label": "1.2 WIDE"}`.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub title_args: BTreeMap<String, String>,
    pub status: JobStatus,
    /// 0.0–1.0 when known. `None` for jobs without a progress signal
    /// (image generation returns synchronously; render is binary).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub progress: Option<f32>,
    pub started_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub finished_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_message: Option<String>,
    #[serde(default)]
    pub refs: JobRefs,
    #[serde(default)]
    pub result: JobResult,
    /// `true` once the user clicks **Dismiss** in the bell popover. The job
    /// is preserved in the on-disk log and the history tab; only the badge
    /// count and the **Active** tab hide it.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub dismissed: bool,
}

impl Job {
    /// Create a fresh `queued` job. The catalog owns the id and `started_at`.
    pub fn new_queued(kind: JobKind, title_key: impl Into<String>, refs: JobRefs) -> Self {
        Self {
            id: uuid::Uuid::new_v4().to_string(),
            kind,
            title_key: title_key.into(),
            title_args: BTreeMap::new(),
            status: JobStatus::Queued,
            progress: None,
            started_at: chrono::Utc::now().to_rfc3339(),
            finished_at: None,
            error_message: None,
            refs,
            result: JobResult::default(),
            dismissed: false,
        }
    }
}
