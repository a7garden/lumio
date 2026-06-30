//! Shared request/response types, mirrored (in camelCase) by the TypeScript
//! contract in `src/lib/tauri.ts`.

use serde::{Deserialize, Serialize};

/// MiniMax envelopes most REST responses with `base_resp`.
#[derive(Debug, Clone, Default, Deserialize)]
pub struct BaseResp {
    #[serde(default)]
    pub status_code: i64,
    #[serde(default)]
    pub status_msg: String,
}

impl BaseResp {
    /// Convert a non-zero status into a structured [`super::error::MiniMaxError`].
    pub fn ok_or_error(&self) -> Result<(), super::error::MiniMaxError> {
        if self.status_code == 0 {
            Ok(())
        } else {
            Err(super::error::MiniMaxError::Api {
                code: self.status_code,
                message: self.status_msg.clone(),
            })
        }
    }
}

// --- Token balance (header badge) -------------------------------------------

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageWindow {
    pub start: String,
    pub end: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceUsage {
    /// Display name for this service (e.g. "Text Generation", "Video").
    pub label: String,
    /// Window type: "5 hours", "Today", "Weekly".
    pub window_type: String,
    /// Formatted time range string.
    pub time_range: String,
    /// Number of tokens/requests used in this window.
    pub usage: i64,
    /// Total limit for this window.
    pub limit: i64,
    /// Percent used, in [0, 100].
    pub percent: f64,
    /// When this window resets.
    pub resets_at: Option<UsageWindow>,
    /// Human-readable reset description.
    pub reset_description: String,
    /// True when this lane is unlimited (status=3 + 100% remaining).
    pub is_unlimited: bool,
}

#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TokenRemains {
    /// Remaining quota in [0,1]; None when unknown.
    pub remaining_fraction: Option<f64>,
    /// Short label for the badge (e.g. "77% left" or "Auth failed").
    pub label: String,
    /// Primary lane label with name and counts (e.g. "Text Generation · 7650 / 10000 left").
    pub primary_label: String,
    /// Plan name from the API (e.g. "Plus", "Max") or inferred from quota shape.
    pub plan_name: Option<String>,
    /// True when from live Token/Coding Plan API.
    pub live: bool,
    /// Current interval window.
    pub window: Option<UsageWindow>,
    /// All service lanes parsed from the multi-service API response.
    #[serde(default)]
    pub services: Vec<ServiceUsage>,
    /// Set when the live fetch failed and we're showing the placeholder.
    /// Frontend surfaces this so the user knows *why* the badge is "estimating".
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

// --- Video task -------------------------------------------------------------

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "PascalCase")]
pub enum VideoStatus {
    Preparing,
    Queueing,
    Processing,
    Success,
    Fail,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoTask {
    pub task_id: String,
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub asset_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none", rename = "errorMessage")]
    pub error_message: Option<String>,
}

// --- Generated image --------------------------------------------------------

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GeneratedImage {
    pub asset_id: String,
    pub preview: String,
    pub width: i64,
    pub height: i64,
}

// --- Text streaming delta ---------------------------------------------------

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TextDelta {
    pub request_id: String,
    pub delta: String,
    pub done: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub finish_reason: Option<String>,
}
