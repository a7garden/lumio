//! Video generation — async, 3-step (create → poll → retrieve file).
//!
//! Endpoints:
//!   POST /v1/video_generation          (create; mode-specific payload)
//!   GET  /v1/query/video_generation    (poll until Success/Fail)
//!
//! Modes: `t2v`, `i2v` (first frame), `fl2v` (first+last frame), `s2v`
//! (subject reference / face consistency). The `prompt_optimizer` and camera
//! `[command]` syntax are documented in docs/08-video-generation.md.

use serde::Deserialize;

use crate::minimax::client::{api_base, auth_headers};
use crate::minimax::error::MiniMaxError;
use crate::minimax::types::{BaseResp, VideoTask};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoRequest {
    pub mode: String,
    pub model: String,
    pub prompt: String,
    #[serde(default)]
    pub duration: Option<u32>,
    #[serde(default)]
    pub resolution: Option<String>,
    /// i2v / fl2v first frame (URL or resolved asset URL).
    #[serde(default)]
    pub first_frame_asset_id: Option<String>,
    /// fl2v last frame.
    #[serde(default)]
    pub last_frame_asset_id: Option<String>,
    /// s2v subject reference face image.
    #[serde(default)]
    pub subject_reference_asset_id: Option<String>,
    #[serde(default)]
    pub prompt_optimizer: Option<bool>,
}

#[derive(Debug, Deserialize)]
struct CreateResp {
    task_id: String,
    #[serde(default)]
    base_resp: BaseResp,
}

#[derive(Debug, Deserialize)]
struct QueryResp {
    #[serde(default)]
    task_id: String,
    #[serde(default)]
    status: String,
    #[serde(default)]
    file_id: Option<String>,
    #[serde(default)]
    base_resp: BaseResp,
}

/// Build the mode-specific JSON payload. S2V forces the `S2V-01` model.
fn build_payload(req: &VideoRequest) -> serde_json::Value {
    let mut payload = serde_json::json!({
        "model": req.model,
        "prompt": req.prompt,
    });
    if let Some(b) = req.prompt_optimizer {
        payload["prompt_optimizer"] = serde_json::json!(b);
    }
    if let Some(d) = req.duration {
        payload["duration"] = serde_json::json!(d);
    }
    if let Some(r) = &req.resolution {
        payload["resolution"] = serde_json::json!(r);
    }

    match req.mode.as_str() {
        "i2v" => {
            if let Some(img) = &req.first_frame_asset_id {
                payload["first_frame_image"] = serde_json::json!(img);
            }
        }
        "fl2v" => {
            if let Some(img) = &req.first_frame_asset_id {
                payload["first_frame_image"] = serde_json::json!(img);
            }
            if let Some(img) = &req.last_frame_asset_id {
                payload["last_frame_image"] = serde_json::json!(img);
            }
        }
        "s2v" => {
            payload["model"] = serde_json::json!("S2V-01");
            if let Some(img) = &req.subject_reference_asset_id {
                payload["subject_reference"] =
                    serde_json::json!([{ "type": "character", "image": [img] }]);
            }
        }
        _ => {} // text-to-video uses only model + prompt.
    }
    payload
}

/// Create a generation task; returns the `task_id`.
pub async fn create(
    http: &reqwest::Client,
    key: &str,
    req: VideoRequest,
) -> Result<String, MiniMaxError> {
    let url = format!("{}/v1/video_generation", api_base());
    let resp: CreateResp = http
        .post(&url)
        .headers(auth_headers(key)?)
        .json(&build_payload(&req))
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    resp.base_resp.ok_or_error()?;
    Ok(resp.task_id)
}

/// Poll a task once and map it to the frontend shape.
pub async fn query(
    http: &reqwest::Client,
    key: &str,
    task_id: &str,
) -> Result<VideoTask, MiniMaxError> {
    let url = format!("{}/v1/query/video_generation", api_base());
    let resp: QueryResp = http
        .get(&url)
        .headers(auth_headers(key)?)
        .query(&[("task_id", task_id)])
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;

    let succeeded = resp.status == "Success";
    let failed = resp.status == "Fail";

    // Surface the server's reason (e.g. 1027 sensitive output) instead of a
    // generic "failed" string. base_resp is inspected for transport-level
    // errors even on non-Fail statuses.
    let error_message = if failed {
        Some(if resp.base_resp.status_code != 0 {
            format!("video failed [{}]: {}", resp.base_resp.status_code, resp.base_resp.status_msg)
        } else {
            "Video generation failed".to_string()
        })
    } else if resp.base_resp.status_code != 0 {
        Some(format!("[{}]: {}", resp.base_resp.status_code, resp.base_resp.status_msg))
    } else {
        None
    };

    Ok(VideoTask {
        task_id: resp.task_id,
        status: resp.status,
        asset_id: if succeeded { resp.file_id.clone() } else { None },
        error_message,
    })
}
