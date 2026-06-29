//! Text generation via the OpenAI-compatible Chat Completions endpoint.
//!
//! Used for prompt engineering, scenario→shotlist expansion, and lyrics
//! drafting (MiniMax-M3 by default). When `stream` is set, SSE deltas are
//! pushed over the `minimax://text-delta` event; the command returns a request
//! id. Otherwise the full text is returned directly.

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};

use crate::minimax::client::{api_base, auth_headers};
use crate::minimax::error::MiniMaxError;
use crate::minimax::types::TextDelta;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TextRequest {
    pub model: String,
    pub messages: Vec<ChatMessage>,
    #[serde(default)]
    pub max_tokens: Option<u32>,
    #[serde(default)]
    pub temperature: Option<f64>,
    #[serde(default)]
    pub stream: Option<bool>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct ChatMessage {
    pub role: String,
    pub content: String,
}

#[derive(Debug, Deserialize)]
struct ChatCompletion {
    #[serde(default)]
    choices: Vec<Choice>,
}
#[derive(Debug, Deserialize)]
struct Choice {
    #[serde(default)]
    delta: Option<Delta>,
    #[serde(default)]
    message: Option<Delta>,
}
#[derive(Debug, Deserialize)]
struct Delta {
    #[serde(default)]
    content: Option<String>,
}

/// Generate text. When `stream` is set, deltas are pushed over the
/// `minimax://text-delta` event and the returned string is a request id;
/// otherwise the full text is returned directly.
pub async fn generate(
    http: &reqwest::Client,
    key: &str,
    req: TextRequest,
    app: &AppHandle,
) -> Result<String, MiniMaxError> {
    let url = format!("{}/v1/chat/completions", api_base());
    let stream = req.stream.unwrap_or(false);

    let body = serde_json::json!({
        "model": req.model,
        "messages": req.messages,
        "max_tokens": req.max_tokens.unwrap_or(2048),
        "temperature": req.temperature.unwrap_or(1.0),
        "stream": stream,
    });

    let response = http
        .post(&url)
        .headers(auth_headers(key)?)
        .json(&body)
        .send()
        .await?
        .error_for_status()?;

    if !stream {
        let parsed: ChatCompletion = response.json().await?;
        return Ok(parsed
            .choices
            .into_iter()
            .next()
            .and_then(|c| c.message.and_then(|m| m.content))
            .unwrap_or_default());
    }

    // Streaming: parse SSE `data:` lines from the byte stream.
    let request_id = uuid::Uuid::new_v4().to_string();
    let emit = |delta: String, done: bool| {
        let _ = app.emit(
            "minimax://text-delta",
            TextDelta { request_id: request_id.clone(), delta, done },
        );
    };

    use futures_util::StreamExt;
    let mut byte_stream = response.bytes_stream();
    let mut carry = String::new();

    while let Some(chunk) = byte_stream.next().await {
        let chunk = chunk?;
        carry.push_str(&String::from_utf8_lossy(&chunk));

        while let Some(idx) = carry.find('\n') {
            let line = carry[..idx].trim_end_matches('\r').trim().to_string();
            carry = carry[idx + 1..].to_string();

            if !line.starts_with("data:") {
                continue;
            }
            let data = line["data:".len()..].trim();
            if data == "[DONE]" {
                emit(String::new(), true);
                return Ok(request_id);
            }
            if let Ok(parsed) = serde_json::from_str::<ChatCompletion>(data) {
                if let Some(content) = parsed
                    .choices
                    .into_iter()
                    .next()
                    .and_then(|c| c.delta)
                    .and_then(|d| d.content)
                {
                    if !content.is_empty() {
                        emit(content, false);
                    }
                }
            }
        }
    }

    // Stream ended without an explicit [DONE] marker.
    emit(String::new(), true);
    Ok(request_id)
}
