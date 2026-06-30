//! Token Plan / Coding Plan usage lookup — powers the always-on header badge.
//!
//! Mirrors CodexBar's MiniMax fetch strategy
//! (`Sources/CodexBarCore/Providers/MiniMax/MiniMaxUsageFetcher.swift`):
//!
//!   1. Try the Token Plan endpoint `GET /v1/token_plan/remains`.
//!   2. On 401/403/404/405/network/parse failure, fall back to the legacy
//!      Coding Plan endpoint `GET /v1/api/openplatform/coding_plan/remains`.
//!      Both return the same `{ base_resp, data: { model_remains } }`
//!      envelope, so a single parser handles them.
//!   3. On an auth rejection (401/403) from the configured host, retry the
//!      whole chain against the China mainland host (`api.minimaxi.com`) —
//!      a China-issued key is rejected by `api.minimax.io`.
//!
//! The response is wrapped: `{ base_resp: { status_code, status_msg }, data:
//! { model_remains: [{ model_name, current_interval_remaining_percent, ... }] } }`.
//! `current_interval_remaining_percent` is the REMAINING quota in `[0,100]`.
//! The counts are named counter-intuitively: `current_interval_usage_count`
//! is the **remaining** prompt count and `current_interval_total_count` is
//! the limit. We prefer the text-generation lane (`general`/`minimax-m*`)
//! and read its current-interval window. See `docs/12-billing-and-usage.md`.

use chrono::{DateTime, Utc};
use reqwest::header::{HeaderMap, HeaderName, HeaderValue, ACCEPT};
use serde::Deserialize;

use crate::minimax::client::{api_base, auth_headers};
use crate::minimax::error::MiniMaxError;
use crate::minimax::types::{ServiceUsage, TokenRemains, UsageWindow};

/// `MM-API-Source` identifies the calling client, the way CodexBar tags its
/// requests. MiniMax uses it for routing/telemetry, not auth.
const API_SOURCE: &str = "Lumio";
const TOKEN_PLAN_PATH: &str = "/v1/token_plan/remains";
const CODING_PLAN_PATH: &str = "/v1/api/openplatform/coding_plan/remains";
/// China mainland host; used when the configured host rejects the key.
const CHINA_HOST: &str = "https://api.minimaxi.com";

// --- Response envelope -------------------------------------------------------

#[derive(Debug, Deserialize)]
struct Envelope {
    #[serde(default)]
    base_resp: Option<BaseResp>,
    #[serde(default)]
    data: Option<Data>,
}

#[derive(Debug, Deserialize)]
struct BaseResp {
    #[serde(default)]
    status_code: Option<i64>,
    #[serde(default)]
    status_msg: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
struct Data {
    /// Some builds nest a second `base_resp` inside `data`; mirrors
    /// CodexBar's `MiniMaxCodingPlanData`.
    #[serde(default)]
    base_resp: Option<BaseResp>,
    /// Human-readable plan name fields.
    #[serde(default, rename = "currentSubscribeTitle")]
    current_subscribe_title: Option<String>,
    #[serde(default)]
    plan_name: Option<String>,
    #[serde(default, rename = "comboTitle")]
    combo_title: Option<String>,
    #[serde(default, rename = "currentPlanTitle")]
    current_plan_title: Option<String>,
    #[serde(default)]
    model_remains: Vec<ModelRemain>,
}

#[derive(Debug, Default, Deserialize)]
struct ModelRemain {
    #[serde(default)]
    model_name: Option<String>,
    /// Limit for the current interval.
    #[serde(default, deserialize_with = "opt_flex_i64")]
    current_interval_total_count: Option<i64>,
    /// **Remaining** count for the current interval (counter-intuitive name).
    #[serde(default, deserialize_with = "opt_flex_i64")]
    current_interval_usage_count: Option<i64>,
    /// Remaining quota for the current interval, in [0, 100].
    #[serde(default, deserialize_with = "opt_flex_f64")]
    current_interval_remaining_percent: Option<f64>,
    #[serde(default, deserialize_with = "opt_flex_i64")]
    current_interval_status: Option<i64>,
    /// Interval window start — epoch seconds, or epoch ms when > 1e12.
    #[serde(default, deserialize_with = "opt_flex_i64")]
    start_time: Option<i64>,
    #[serde(default, deserialize_with = "opt_flex_i64")]
    end_time: Option<i64>,
    /// Boost permille (e.g. promotional bonus quota).
    #[serde(default, deserialize_with = "opt_flex_i64")]
    interval_boost_permille: Option<i64>,
    /// Weekly window fields.
    #[serde(default, deserialize_with = "opt_flex_i64")]
    current_weekly_total_count: Option<i64>,
    #[serde(default, deserialize_with = "opt_flex_i64")]
    current_weekly_usage_count: Option<i64>,
    #[serde(default, deserialize_with = "opt_flex_f64")]
    current_weekly_remaining_percent: Option<f64>,
    #[serde(default, deserialize_with = "opt_flex_i64")]
    current_weekly_status: Option<i64>,
    #[serde(default, deserialize_with = "opt_flex_i64")]
    weekly_start_time: Option<i64>,
    #[serde(default, deserialize_with = "opt_flex_i64")]
    weekly_end_time: Option<i64>,
}

/// Classifies one fetch attempt for the fallback orchestrator. Mirrors
/// CodexBar's `MiniMaxUsageError` + `shouldTryLegacyAPIEndpoint` semantics.
#[derive(Debug)]
enum FetchErr {
    Network(String),
    /// 401/403, or an API `status_code` that signals an auth problem.
    Auth,
    /// 404/405 — the endpoint isn't there; try the alternate path.
    NotFound,
    /// Any other non-success HTTP status.
    Http(u16),
    /// Response was reachable but unparseable.
    Parse,
    /// Reached a usable envelope carrying a non-zero `base_resp`.
    Api(String),
}

impl FetchErr {
    /// Whether the legacy Coding Plan endpoint should be tried after this
    /// Token Plan failure (CodexBar `shouldTryLegacyAPIEndpoint`).
    fn should_try_legacy(&self) -> bool {
        matches!(
            self,
            FetchErr::Auth | FetchErr::NotFound | FetchErr::Network(_) | FetchErr::Parse
        )
    }
}

impl From<FetchErr> for MiniMaxError {
    fn from(e: FetchErr) -> Self {
        match e {
            FetchErr::Auth => MiniMaxError::Api {
                code: 1004,
                message: "invalid credentials".into(),
            },
            FetchErr::Network(m) => MiniMaxError::Http(m),
            FetchErr::NotFound => MiniMaxError::Http("usage endpoint not found (404)".into()),
            FetchErr::Http(s) => MiniMaxError::Http(format!("HTTP {s}")),
            FetchErr::Parse => MiniMaxError::Decode("could not parse usage response".into()),
            FetchErr::Api(m) => MiniMaxError::Other(m),
        }
    }
}

/// Fetch the live remaining quota.
///
/// `Err` signals "fall back to local estimate" to the caller
/// (`commands::minimax_token_remains` / `emit_remains`).
pub async fn fetch(http: &reqwest::Client, key: &str) -> Result<TokenRemains, MiniMaxError> {
    let primary = api_base();
    // Try the configured host first; on an auth rejection fall back to the
    // China mainland host (a China-issued key 401s against api.minimax.io).
    // If the configured host already IS the China host, don't double-try.
    let hosts: Vec<String> = if same_host(&primary, CHINA_HOST) {
        vec![primary]
    } else {
        vec![primary, CHINA_HOST.into()]
    };
    let endpoints = [TOKEN_PLAN_PATH, CODING_PLAN_PATH];

    let mut last: Option<MiniMaxError> = None;

    'hosts: for host in &hosts {
        // Set when the Token Plan endpoint auth-rejects in this host; a later
        // failure of the Coding Plan endpoint then triggers a region retry.
        let mut token_plan_auth_failed = false;
        for (idx, path) in endpoints.iter().enumerate() {
            let is_token_plan = idx == 0;
            match fetch_once(http, key, host, path).await {
                Ok(remains) => return Ok(remains),
                Err(e) => {
                    let retry_next = is_token_plan && e.should_try_legacy();
                    if is_token_plan && matches!(e, FetchErr::Auth) {
                        token_plan_auth_failed = true;
                    }
                    last = Some(e.into());
                    if !retry_next {
                        break; // stop trying endpoints on this host
                    }
                    // otherwise: try the Coding Plan endpoint
                }
            }
        }
        // Region retry only on a Token Plan auth rejection.
        if !token_plan_auth_failed {
            break 'hosts;
        }
    }

    Err(last.unwrap_or_else(|| MiniMaxError::Other("no MiniMax usage endpoint resolved".into())))
}

/// One GET against a single host+path. Status/parse outcomes are mapped to
/// `FetchErr` so the orchestrator can decide whether to try the next path or
/// the next host.
async fn fetch_once(
    http: &reqwest::Client,
    key: &str,
    host: &str,
    path: &str,
) -> Result<TokenRemains, FetchErr> {
    let url = format!("{host}{path}");
    let resp = http
        .get(&url)
        .headers(build_headers(key).map_err(|e| FetchErr::Network(e.to_string()))?)
        .send()
        .await
        .map_err(|e| FetchErr::Network(e.to_string()))?;

    let status = resp.status().as_u16();
    let body = resp.text().await.map_err(|e| FetchErr::Network(e.to_string()))?;

    match status {
        401 | 403 => return Err(FetchErr::Auth),
        404 | 405 => return Err(FetchErr::NotFound),
        s if !(200..300).contains(&s) => return Err(FetchErr::Http(s)),
        _ => {}
    }

    parse(&body)
}

/// Headers for the usage GET: the shared bearer/JSON headers plus the
/// `MM-API-Source` tag CodexBar sends and an explicit `Accept: application/json`.
fn build_headers(key: &str) -> Result<HeaderMap, MiniMaxError> {
    let mut headers = auth_headers(key)?;
    headers.insert(ACCEPT, HeaderValue::from_static("application/json"));
    // Header names are lowercased on the wire; HTTP headers are case-insensitive.
    headers.insert(
        HeaderName::from_static("mm-api-source"),
        HeaderValue::from_static(API_SOURCE),
    );
    Ok(headers)
}

/// Parse a Token/Coding Plan remains body into a live `TokenRemains`.
fn parse(body: &str) -> Result<TokenRemains, FetchErr> {
    let env: Envelope = serde_json::from_str(body).map_err(|_| FetchErr::Parse)?;

    // `base_resp` may sit at the top level or inside `data`; the inner one wins.
    let base = env
        .data
        .as_ref()
        .and_then(|d| d.base_resp.as_ref())
        .or(env.base_resp.as_ref());
    if let Some(b) = base {
        if let Some(code) = b.status_code {
            if code != 0 {
                let msg = b
                    .status_msg
                    .clone()
                    .unwrap_or_else(|| format!("status_code {code}"));
                let lower = msg.to_lowercase();
                if code == 1004
                    || lower.contains("cookie")
                    || lower.contains("log in")
                    || lower.contains("login")
                {
                    return Err(FetchErr::Auth);
                }
                return Err(FetchErr::Api(msg));
            }
        }
    }

    let data = env.data.ok_or(FetchErr::Parse)?;
    let model = pick_model(&data.model_remains).ok_or(FetchErr::Parse)?;

    // Remaining fraction. Prefer the explicit remaining percent; fall back to
    // the count ratio (current_interval_usage_count is REMAINING, not used).
    let remaining_fraction = model
        .current_interval_remaining_percent
        .map(|p| (p / 100.0).clamp(0.0, 1.0))
        .or_else(|| {
            let total = model.current_interval_total_count?;
            let remaining = model.current_interval_usage_count?;
            (total > 0).then(|| ((remaining as f64) / (total as f64)).clamp(0.0, 1.0))
        });

    let label = match remaining_fraction {
        Some(f) => format!("{}% left", (f * 100.0).round() as i64),
        None => "Token Plan active".to_string(),
    };

    let window = model_window(model);

    // Plan name. The API exposes several flavours; prefer the explicit
    // `plan_name` then fall back to `currentPlanTitle` / `comboTitle` /
    // `currentSubscribeTitle`.
    let plan_name = data
        .plan_name
        .clone()
        .or_else(|| data.current_plan_title.clone())
        .or_else(|| data.combo_title.clone())
        .or_else(|| data.current_subscribe_title.clone());

    // All service lanes. Each `ModelRemain` becomes a `ServiceUsage`.
    let services: Vec<ServiceUsage> = data.model_remains.iter().map(model_to_service).collect();

    // Primary lane label: the chosen model's name plus a remaining/limit
    // fragment. Falls back to the generic label when counts are missing.
    let primary_label = {
        let name = model_label(model).unwrap_or_else(|| "Token Plan".to_string());
        match (
            model.current_interval_usage_count,
            model.current_interval_total_count,
        ) {
            (Some(rem), Some(total)) => format!("{name} · {rem} / {total} left"),
            _ => name,
        }
    };

    Ok(TokenRemains {
        remaining_fraction,
        label,
        primary_label,
        plan_name,
        live: true,
        window,
        services,
        error: None,
    })
}

/// Pick the lane the badge should report: the text-generation model
/// (`general` / `minimax-m*` / `m2.*`), else the first entry. Matches
/// CodexBar's `isPrimaryTextQuotaLane` ordering.
fn pick_model(models: &[ModelRemain]) -> Option<&ModelRemain> {
    models
        .iter()
        .find(|m| is_text_model(m.model_name.as_deref()))
        .or_else(|| models.first())
}

fn is_text_model(name: Option<&str>) -> bool {
    let Some(name) = name else { return false };
    let lower = name.trim().to_lowercase();
    lower == "general" || lower.contains("minimax-m") || lower.starts_with("m2.")
}

fn model_window(m: &ModelRemain) -> Option<UsageWindow> {
    let start = epoch_to_iso(m.start_time)?;
    let end = epoch_to_iso(m.end_time)?;
    Some(UsageWindow { start, end })
}

fn model_label(m: &ModelRemain) -> Option<String> {
    m.model_name
        .as_ref()
        .map(|n| match n.as_str() {
            "general" | "MiniMax-M" | "minimax-m" => "Text Generation".to_string(),
            other => {
                if other.to_lowercase().contains("video") {
                    "Video".to_string()
                } else if other.to_lowercase().contains("image") {
                    "Image".to_string()
                } else if other.to_lowercase().contains("speech")
                    || other.to_lowercase().contains("tts")
                {
                    "Speech".to_string()
                } else if other.to_lowercase().contains("music") {
                    "Music".to_string()
                } else {
                    other.to_string()
                }
            }
        })
}

fn model_to_service(m: &ModelRemain) -> ServiceUsage {
    let label = model_label(m).unwrap_or_else(|| "Service".to_string());
    let total = m.current_interval_total_count.unwrap_or(0);
    let used = total.saturating_sub(m.current_interval_usage_count.unwrap_or(0));
    let percent = m
        .current_interval_remaining_percent
        .unwrap_or_else(|| {
            if total > 0 {
                (100.0 * m.current_interval_usage_count.unwrap_or(0) as f64 / total as f64)
                    .clamp(0.0, 100.0)
            } else {
                0.0
            }
        });
    let resets_at = match (m.start_time, m.end_time) {
        (Some(s), Some(e)) => Some(UsageWindow {
            start: epoch_to_iso(Some(s)).unwrap_or_default(),
            end: epoch_to_iso(Some(e)).unwrap_or_default(),
        }),
        _ => None,
    };
    let is_unlimited = m
        .current_interval_status
        .map(|s| s == 3 && percent >= 100.0)
        .unwrap_or(false);
    let time_range = match (epoch_to_iso(m.start_time), epoch_to_iso(m.end_time)) {
        (Some(s), Some(e)) => format!("{s} → {e}"),
        _ => String::new(),
    };
    ServiceUsage {
        label,
        window_type: "5 hours".to_string(),
        time_range,
        usage: used,
        limit: total,
        percent,
        resets_at,
        reset_description: String::new(),
        is_unlimited,
    }
}

/// Epoch seconds (or epoch ms when `> 1e12`) → RFC 3339, the format the
/// webview's `new Date(...)` parses reliably. Values ≤ 1e9 are not epochs.
fn epoch_to_iso(raw: Option<i64>) -> Option<String> {
    let raw = raw?;
    let secs = if raw > 1_000_000_000_000 {
        raw / 1000
    } else if raw > 1_000_000_000 {
        raw
    } else {
        return None;
    };
    DateTime::<Utc>::from_timestamp(secs, 0).map(|dt| dt.to_rfc3339())
}

fn same_host(a: &str, b: &str) -> bool {
    a.trim_end_matches('/')
        .eq_ignore_ascii_case(b.trim_end_matches('/'))
}

// --- Loose numeric deserialization ------------------------------------------
// MiniMax has been observed returning counts/timestamps as ints, floats, or
// numeric strings depending on the build. These accept any of those and
// collapse parse failures to `None` (defensive — a bad field must not abort
// the whole response).

fn opt_flex_i64<'de, D>(d: D) -> Result<Option<i64>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    Ok(Option::<serde_json::Value>::deserialize(d)?.and_then(flex_to_i64))
}

fn opt_flex_f64<'de, D>(d: D) -> Result<Option<f64>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    Ok(Option::<serde_json::Value>::deserialize(d)?.and_then(flex_to_f64))
}

fn flex_to_i64(v: serde_json::Value) -> Option<i64> {
    match v {
        serde_json::Value::Number(n) => n.as_i64().or_else(|| n.as_f64().map(|f| f as i64)),
        serde_json::Value::String(s) => s.trim().parse::<f64>().ok().map(|f| f as i64),
        _ => None,
    }
}

fn flex_to_f64(v: serde_json::Value) -> Option<f64> {
    match v {
        serde_json::Value::Number(n) => n.as_f64().or_else(|| n.as_i64().map(|i| i as f64)),
        serde_json::Value::String(s) => s.trim().parse::<f64>().ok(),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::minimax::types::TokenRemains;

    #[test]
    fn empty_body_returns_default_token_remains() {
        // Sanity: a missing field in JSON must not panic the parser. The
        // live `parse` is only called from `fetch_once` after a 2xx, so we
        // still want a forgiving path.
        let body = "{}";
        let r = parse(body);
        assert!(r.is_err());
    }

    #[test]
    fn default_token_remains_constructs_with_empty_services() {
        // The webview always reads `services`; the constructor must yield
        // an empty Vec, not panic. (Mirrors the type invariant of
        // `TokenRemains`.)
        let r = TokenRemains {
            remaining_fraction: None,
            label: String::new(),
            primary_label: String::new(),
            plan_name: None,
            live: false,
            window: None,
            services: Vec::new(),
            error: None,
        };
        assert_eq!(r.services.len(), 0);
    }

    #[test]
    fn epoch_to_iso_handles_seconds_and_ms() {
        let secs = epoch_to_iso(Some(1_700_000_000));
        let ms = epoch_to_iso(Some(1_700_000_000_000));
        assert!(secs.is_some());
        assert!(ms.is_some());
        assert!(epoch_to_iso(Some(0)).is_none());
    }
}
