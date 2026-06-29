//! Image generation — synchronous, returns base64-encoded images.
//!
//! Endpoint: POST /v1/image_generation (model `image-01`).
//! Supports text-to-image and image-to-image via `subject_reference`
//! (character consistency — the backbone of the reference-first workflow).

use serde::Deserialize;

use crate::minimax::client::{api_base, auth_headers};
use crate::minimax::error::MiniMaxError;
use crate::minimax::types::GeneratedImage;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageRequest {
    pub prompt: String,
    #[serde(default)]
    pub aspect_ratio: Option<String>,
    #[serde(default)]
    pub subject_reference_url: Option<String>,
    #[serde(default)]
    pub count: Option<u32>,
}

#[derive(Debug, Deserialize)]
struct ImageResp {
    #[serde(default)]
    data: ImageData,
    #[serde(default)]
    base_resp: crate::minimax::types::BaseResp,
}
#[derive(Debug, Default, Deserialize)]
struct ImageData {
    #[serde(default, rename = "image_base64")]
    images: Vec<String>,
}

pub async fn generate(
    http: &reqwest::Client,
    key: &str,
    req: ImageRequest,
) -> Result<Vec<GeneratedImage>, MiniMaxError> {
    let url = format!("{}/v1/image_generation", api_base());

    let mut payload = serde_json::json!({
        "model": "image-01",
        "prompt": req.prompt,
        "response_format": "base64",
    });
    if let Some(ar) = &req.aspect_ratio {
        payload["aspect_ratio"] = serde_json::json!(ar);
    }
    if let Some(ref_url) = &req.subject_reference_url {
        payload["subject_reference"] = serde_json::json!([{
            "type": "character",
            "image_file": ref_url
        }]);
    }

    let resp: ImageResp = http
        .post(&url)
        .headers(auth_headers(key)?)
        .json(&payload)
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    resp.base_resp.ok_or_error()?;

    // Dimensions are not reported by the API; the orchestration layer derives
    // them from the decoded image (see docs/07-image-references.md).
    Ok(resp
        .data
        .images
        .into_iter()
        .map(|b64| GeneratedImage {
            asset_id: uuid::Uuid::new_v4().to_string(),
            preview: format!("data:image/jpeg;base64,{b64}"),
            width: 0,
            height: 0,
        })
        .collect())
}
