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
pub struct TokenRemains {
    /// Remaining quota in `[0,1]`; `None` when unknown.
    pub remaining_fraction: Option<f64>,
    pub label: String,
    /// `true` when the figure came from the live Token/Coding Plan API
    /// (`/v1/token_plan/remains`, falling back to
    /// `/v1/api/openplatform/coding_plan/remains`).
    pub live: bool,
    pub window: Option<UsageWindow>,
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
