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
    /// i2v / fl2v first frame (LOCAL asset id; resolved to a URL by the
    /// command layer via `video_ref::upload_and_resolve` before the request
    /// is sent).
    #[serde(default)]
    pub first_frame_asset_id: Option<String>,
    /// fl2v last frame (local asset id).
    #[serde(default)]
    pub last_frame_asset_id: Option<String>,
    /// s2v subject reference face image (local asset id).
    #[serde(default)]
    pub subject_reference_asset_id: Option<String>,
    #[serde(default)]
    pub prompt_optimizer: Option<bool>,
    /// Enable fast pretreatment (Hailuo only). Trades a sliver of quality for
    /// faster prompt optimisation.
    #[serde(default)]
    pub fast_pretreatment: Option<bool>,
}

#[derive(Debug, Deserialize)]
struct CreateResp {
    #[serde(default)]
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

/// Resolved (uploaded) reference image URLs. `VideoRequest` carries LOCAL
/// asset ids; the command layer uploads each via `video_ref::upload_and_resolve`
/// and fills this struct, which `build_payload` serialises onto the wire.
#[derive(Debug, Default, Clone)]
pub struct ResolvedRefs {
    pub first_frame: Option<String>,
    pub last_frame: Option<String>,
    pub subject: Option<String>,
}

/// Build the mode-specific JSON payload. S2V forces the `S2V-01` model. Image
/// fields come from `refs` (resolved URLs), not the request's local asset ids.
fn build_payload(req: &VideoRequest, refs: &ResolvedRefs) -> serde_json::Value {
    let mut payload = serde_json::json!({
        "model": req.model,
        "prompt": req.prompt,
    });
    if let Some(b) = req.prompt_optimizer {
        payload["prompt_optimizer"] = serde_json::json!(b);
    }
    if let Some(b) = req.fast_pretreatment {
        payload["fast_pretreatment"] = serde_json::json!(b);
    }
    if let Some(d) = req.duration {
        payload["duration"] = serde_json::json!(d);
    }
    if let Some(r) = &req.resolution {
        payload["resolution"] = serde_json::json!(r);
    }

    match req.mode.as_str() {
        "i2v" => {
            if let Some(img) = &refs.first_frame {
                payload["first_frame_image"] = serde_json::json!(img);
            }
        }
        "fl2v" => {
            if let Some(img) = &refs.first_frame {
                payload["first_frame_image"] = serde_json::json!(img);
            }
            if let Some(img) = &refs.last_frame {
                payload["last_frame_image"] = serde_json::json!(img);
            }
        }
        "s2v" => {
            payload["model"] = serde_json::json!("S2V-01");
            if let Some(img) = &refs.subject {
                payload["subject_reference"] =
                    serde_json::json!([{ "type": "character", "image": [img] }]);
            }
        }
        _ => {} // text-to-video uses only model + prompt.
    }
    payload
}

/// Create a generation task; returns the `task_id`. Reference asset ids on
/// `req` must already be resolved to URLs in `refs` (uploaded upstream by the
/// command layer).
///
/// The response is parsed defensively: MiniMax returns HTTP 2xx with a
/// `base_resp` error envelope (and no `task_id`) on API-level failures — rate
/// limit, sensitive content, invalid resolution×duration, bad reference image.
/// Reading the body as text and trying `CreateResp` then a `base_resp`-only
/// fallback surfaces the real `status_msg` instead of an opaque reqwest
/// "error decoding response body".
pub async fn create(
    http: &reqwest::Client,
    key: &str,
    req: VideoRequest,
    refs: &ResolvedRefs,
) -> Result<String, MiniMaxError> {
    let url = format!("{}/v1/video_generation", api_base());
    let resp = http
        .post(&url)
        .headers(auth_headers(key)?)
        .json(&build_payload(&req, refs))
        .send()
        .await?;
    let status = resp.status();
    let body = resp.text().await?;
    let parsed = serde_json::from_str::<CreateResp>(&body).unwrap_or_else(|_| CreateResp {
        // Fall back to a base_resp-only extract so a non-standard error body
        // still surfaces a readable reason rather than a decode failure.
        task_id: String::new(),
        base_resp: serde_json::from_str::<BaseRespWrapper>(&body)
            .map(|w| w.base_resp)
            .unwrap_or_default(),
    });
    // An API-level error (non-zero status code) wins over a missing task_id:
    // it carries the human-readable rejection reason.
    parsed.base_resp.ok_or_error()?;
    if parsed.task_id.is_empty() {
        return Err(MiniMaxError::Decode(format!(
            "video_generation returned {} with no task_id; body: {}",
            status,
            truncate(&body, 500),
        )));
    }
    Ok(parsed.task_id)
}

/// Wrapper used only by the `base_resp`-only fallback parse in [`create`].
#[derive(Debug, Deserialize)]
struct BaseRespWrapper {
    #[serde(default)]
    base_resp: BaseResp,
}

fn truncate(s: &str, max: usize) -> String {
    s.chars().take(max).collect()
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

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn req(mode: &str) -> VideoRequest {
        VideoRequest {
            mode: mode.to_string(),
            model: "MiniMax-Hailuo-2.3".to_string(),
            prompt: "a shot".to_string(),
            duration: Some(6),
            resolution: Some("768P".to_string()),
            first_frame_asset_id: Some("ff".to_string()),
            last_frame_asset_id: Some("lf".to_string()),
            subject_reference_asset_id: Some("sf".to_string()),
            prompt_optimizer: Some(true),
            fast_pretreatment: None,
        }
    }

    #[test]
    fn t2v_omits_image_fields() {
        let p = build_payload(&req("t2v"), &ResolvedRefs::default());
        assert_eq!(p["model"], "MiniMax-Hailuo-2.3");
        assert_eq!(p["prompt"], "a shot");
        assert!(p.get("first_frame_image").is_none());
        assert!(p.get("last_frame_image").is_none());
        assert!(p.get("subject_reference").is_none());
    }

    #[test]
    fn i2v_sets_first_frame() {
        let refs = ResolvedRefs {
            first_frame: Some("https://ff".into()),
            ..Default::default()
        };
        let p = build_payload(&req("i2v"), &refs);
        assert_eq!(p["first_frame_image"], "https://ff");
        assert!(p.get("last_frame_image").is_none());
    }

    #[test]
    fn fl2v_sets_both_frames() {
        let refs = ResolvedRefs {
            first_frame: Some("https://ff".into()),
            last_frame: Some("https://lf".into()),
            ..Default::default()
        };
        let p = build_payload(&req("fl2v"), &refs);
        assert_eq!(p["first_frame_image"], "https://ff");
        assert_eq!(p["last_frame_image"], "https://lf");
    }

    #[test]
    fn s2v_forces_model_and_subject_array() {
        let refs = ResolvedRefs {
            subject: Some("https://sf".into()),
            ..Default::default()
        };
        let p = build_payload(&req("s2v"), &refs);
        // s2v forces S2V-01 regardless of the request model.
        assert_eq!(p["model"], "S2V-01");
        assert_eq!(
            p["subject_reference"],
            json!([{ "type": "character", "image": ["https://sf"] }])
        );
        assert!(p.get("first_frame_image").is_none());
    }

    #[test]
    fn missing_ref_url_omits_image_key() {
        // build_payload is defensive: a ref mode with no resolved URL simply
        // omits the image key rather than emitting an empty one.
        let p = build_payload(&req("i2v"), &ResolvedRefs::default());
        assert!(p.get("first_frame_image").is_none());
    }
    #[test]
    fn create_resp_decodes_success_envelope() {
        // Real success body carries task_id + a zeroed base_resp.
        let body = r#"{"task_id":"abc123","base_resp":{"status_code":0,"status_msg":""}}"#;
        let parsed: CreateResp = serde_json::from_str(body).unwrap();
        assert_eq!(parsed.task_id, "abc123");
        assert!(parsed.base_resp.ok_or_error().is_ok());
    }

    #[test]
    fn create_resp_decodes_error_envelope_without_task_id() {
        // MiniMax API-level failure: HTTP 200, no task_id, base_resp carries
        // the rejection (e.g. 1027 sensitive output). task_id is now
        // #[serde(default)] so this deserialises instead of failing.
        let body = r#"{"base_resp":{"status_code":1027,"status_msg":"sensitive output"}}"#;
        let parsed: CreateResp = serde_json::from_str(body).unwrap();
        assert_eq!(parsed.task_id, "");
        let err = parsed.base_resp.ok_or_error().unwrap_err();
        match err {
            MiniMaxError::Api { code, message } => {
                assert_eq!(code, 1027);
                assert_eq!(message, "sensitive output");
            }
            other => panic!("expected Api, got {other:?}"),
        }
    }

    #[test]
    fn base_resp_wrapper_fallback_extracts_reason() {
        // Non-standard body: still has a base_resp we can surface.
        let body = r#"{"unrelated":"x","base_resp":{"status_code":1008,"status_msg":"insufficient balance"}}"#;
        let w: BaseRespWrapper = serde_json::from_str(body).unwrap();
        assert_eq!(w.base_resp.status_code, 1008);
        assert_eq!(w.base_resp.status_msg, "insufficient balance");
    }
}
