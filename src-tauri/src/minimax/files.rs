//! File management — upload, retrieve, download.
//!
//! Endpoints:
//!   POST /v1/files/upload            (multipart; purpose + file)
//!   GET  /v1/files/retrieve          (file_id → download_url, valid ~9h)
//!   GET  /v1/files/retrieve_content  (file_id → raw bytes)
//!
//! `retrieve` resolves a generated `file_id` (video/speech) into a temporary
//! download URL that the asset pipeline fetches and persists locally.

use serde::Deserialize;

use crate::minimax::client::{api_base, auth_headers};
use crate::minimax::error::MiniMaxError;

#[derive(Debug, Deserialize)]
struct RetrieveResp {
    file: RetrieveFile,
    #[serde(default)]
    base_resp: crate::minimax::types::BaseResp,
}
#[derive(Debug, Deserialize)]
struct RetrieveFile {
    #[serde(default)]
    download_url: String,
}

/// Resolve a `file_id` to a temporary download URL.
pub async fn retrieve(
    http: &reqwest::Client,
    key: &str,
    file_id: &str,
) -> Result<String, MiniMaxError> {
    let url = format!("{}/v1/files/retrieve", api_base());
    let resp: RetrieveResp = http
        .get(&url)
        .headers(auth_headers(key)?)
        .query(&[("file_id", file_id)])
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    resp.base_resp.ok_or_error()?;
    Ok(resp.file.download_url)
}

/// Download the raw bytes for a `file_id` (e.g. generated video/speech).
pub async fn retrieve_content(
    http: &reqwest::Client,
    key: &str,
    file_id: &str,
) -> Result<Vec<u8>, MiniMaxError> {
    let url = format!("{}/v1/files/retrieve_content", api_base());
    let bytes = http
        .get(&url)
        .headers(auth_headers(key)?)
        .query(&[("file_id", file_id)])
        .send()
        .await?
        .error_for_status()
        .map_err(|e| MiniMaxError::Http(e.to_string()))?
        .bytes()
        .await?;
    Ok(bytes.to_vec())
}

/// Upload a local file. Returns the server `file_id`.
pub async fn upload(
    http: &reqwest::Client,
    key: &str,
    purpose: &str,
    file_path: &str,
) -> Result<i64, MiniMaxError> {
    use reqwest::header::{HeaderMap, HeaderValue, AUTHORIZATION};

    let mut headers = HeaderMap::new();
    let bearer = HeaderValue::from_str(&format!("Bearer {key}"))
        .map_err(|e| MiniMaxError::Other(format!("invalid key: {e}")))?;
    headers.insert(AUTHORIZATION, bearer);

    let bytes = tokio::fs::read(file_path)
        .await
        .map_err(|e| MiniMaxError::Other(format!("read file: {e}")))?;
    let filename = std::path::Path::new(file_path)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("file")
        .to_string();

    let part = reqwest::multipart::Part::bytes(bytes).file_name(filename);
    let form = reqwest::multipart::Form::new()
        .text("purpose", purpose.to_string())
        .part("file", part);

    let url = format!("{}/v1/files/upload", api_base());
    let resp: UploadResp = http
        .post(&url)
        .headers(headers)
        .multipart(form)
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    resp.base_resp.ok_or_error()?;
    Ok(resp.file.file_id)
}

#[derive(Debug, Deserialize)]
struct UploadResp {
    file: UploadFile,
    #[serde(default)]
    base_resp: crate::minimax::types::BaseResp,
}
#[derive(Debug, Deserialize)]
struct UploadFile {
    file_id: i64,
}
