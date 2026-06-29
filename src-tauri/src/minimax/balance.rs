//! Token Plan usage lookup — powers the always-on header badge.
//!
//! Endpoint: `GET /v1/token_plan/remains` (Token Plan / Coding Plan key).
//!
//! IMPORTANT: This endpoint is corroborated by third-party integrations
//! (e.g. OpenClaw) but is NOT listed in MiniMax's official `llms.txt` docs
//! index, so its response schema is treated defensively. When the call fails
//! (pay-as-you-go key, offline, schema drift), the caller falls back to a
//! locally-estimated figure derived from cumulative response `usage`.
//! See `docs/12-billing-and-usage.md`.

use serde::Deserialize;

use crate::minimax::client::{api_base, auth_headers};
use crate::minimax::error::MiniMaxError;
use crate::minimax::types::{TokenRemains, UsageWindow};

/// Defensive deserialization: the field appears as `usage_percent` or
/// `usagePercent` depending on the build, and represents REMAINING quota.
#[derive(Debug, Deserialize)]
struct RemainsResp {
    #[serde(default, alias = "usagePercent")]
    usage_percent: Option<f64>,
    #[serde(default)]
    start_time: Option<String>,
    #[serde(default)]
    end_time: Option<String>,
    /// Per-model breakdown; the first entry typically covers the chat window.
    #[serde(default)]
    model_remains: Vec<ModelRemain>,
}

#[derive(Debug, Deserialize)]
struct ModelRemain {
    #[serde(default, alias = "usagePercent")]
    usage_percent: Option<f64>,
    #[serde(default)]
    start_time: Option<String>,
    #[serde(default)]
    end_time: Option<String>,
}

/// Fetch the live remaining quota. `Err` signals "fall back to local estimate".
pub async fn fetch(http: &reqwest::Client, key: &str) -> Result<TokenRemains, MiniMaxError> {
    let url = format!("{}/v1/token_plan/remains", api_base());
    let resp = http
        .get(&url)
        .headers(auth_headers(key)?)
        .send()
        .await?
        .error_for_status()?;

    let parsed: RemainsResp = resp.json().await?;

    // Prefer the chat-model entry when present, else the top-level figure.
    let model = parsed.model_remains.first();
    let percent = model
        .and_then(|m| m.usage_percent)
        .or(parsed.usage_percent);

    let window = model
        .and_then(|m| m.start_time.clone().zip(m.end_time.clone()))
        .or_else(|| parsed.start_time.clone().zip(parsed.end_time.clone()))
        .map(|(start, end)| UsageWindow { start, end });

    let remaining_fraction = percent.map(|p| (p / 100.0).clamp(0.0, 1.0));
    let label = match remaining_fraction {
        Some(f) => format!("{}% left", (f * 100.0).round() as i64),
        None => "Token Plan active".to_string(),
    };

    Ok(TokenRemains {
        remaining_fraction,
        label,
        live: true,
        window,
    })
}
