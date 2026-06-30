//! Speech synthesis — dialogue/voiceover.
//!
//! Two pipelines:
//!   • WebSocket (`wss://…/ws/v1/t2a_v2`) — real-time, ≤ 10k chars per request.
//!     The webview CANNOT open this socket (it cannot set the `Authorization`
//!     header), so Rust owns the connection and streams audio to disk.
//!   • Async long-form (`POST /v1/t2a_v2` + poll) — ≤ 1M chars, returns a
//!     task id; used for entire screenplays / narration.
//!
//! Voice selection, cloning, and design are covered in docs/09-speech-and-dialogue.md.

use std::time::Duration;

use serde::Deserialize;
use serde_json::json;

use crate::minimax::client::{api_base, auth_headers, ws_base};
use crate::minimax::error::MiniMaxError;

/// Connect/task_start/task_continue ack timeout, and the hard cap on the audio
/// drain loop (guards against a server that never sends `is_final`).
const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(15);
const DRAIN_TIMEOUT: Duration = Duration::from_secs(120);

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeechRequest {
    pub text: String,
    pub voice_id: String,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub speed: Option<f64>,
    #[serde(default)]
    pub pitch: Option<i32>,
    #[serde(default)]
    pub vol: Option<f64>,
    #[serde(default)]
    pub english_normalization: Option<bool>,
    #[serde(default)]
    pub long_form: Option<bool>,
}

#[derive(Debug, Deserialize)]
struct AsyncCreateResp {
    #[serde(default)]
    task_id: String,
    #[serde(default)]
    base_resp: crate::minimax::types::BaseResp,
}

/// Synchronous TTS over WebSocket. Returns the path to the written MP3.
pub async fn synth_ws(
    _http: &reqwest::Client,
    key: &str,
    req: &SpeechRequest,
) -> Result<String, MiniMaxError> {
    use futures_util::{SinkExt, StreamExt};
    use tokio_tungstenite::{connect_async, tungstenite::Message};
    use tokio_tungstenite::tungstenite::client::IntoClientRequest;
    use tokio_tungstenite::tungstenite::http::HeaderValue;

    let model = req.model.clone().unwrap_or_else(|| "speech-2.8-hd".to_string());

    let mut rq = format!("{}/ws/v1/t2a_v2", ws_base()).into_client_request()?;
    rq.headers_mut().insert(
        tokio_tungstenite::tungstenite::http::header::AUTHORIZATION,
        HeaderValue::from_str(&format!("Bearer {key}"))
            .map_err(|e| MiniMaxError::Other(format!("invalid key: {e}")))?,
    );

    let (mut ws, _) = connect_async(rq).await?;

    // 1. Wait for the `connected_success` greeting — any other first frame,
    //    a closed socket, or a timeout is fatal (previously this proceeded on a
    //    missing greeting, sending task_start to a dead/erroring socket).
    let greeting = tokio::time::timeout(HANDSHAKE_TIMEOUT, ws.next())
        .await
        .map_err(|_| MiniMaxError::WebSocket("connected_success timeout".into()))?
        .ok_or_else(|| MiniMaxError::WebSocket("socket closed before greeting".into()))??;
    let gt = match greeting {
        Message::Text(t) => t,
        other => return Err(MiniMaxError::WebSocket(format!("unexpected greeting: {other:?}"))),
    };
    let gv: serde_json::Value = serde_json::from_str(&gt).unwrap_or_default();
    if gv.get("event").and_then(|e| e.as_str()) != Some("connected_success") {
        return Err(MiniMaxError::WebSocket(format!("handshake failed: {gt}")));
    }

    // 2. task_start — configure voice + audio settings.
    ws.send(Message::Text(json!({
        "event": "task_start",
        "model": model,
        "voice_setting": {
            "voice_id": req.voice_id,
            "speed": req.speed.unwrap_or(1.0),
            "vol": req.vol.unwrap_or(1.0),
            "pitch": req.pitch.unwrap_or(0),
            "english_normalization": req.english_normalization.unwrap_or(false)
        },
        "audio_setting": {
            "sample_rate": 32000,
            "bitrate": 128000,
            "format": "mp3",
            "channel": 1
        }
    }).to_string().into())).await?;

    // 2b. Await the `task_started` acknowledgement before sending text. The
    //     official flow gates task_continue on this; skipping it could send
    //     text before the task is ready.
    let ack = tokio::time::timeout(HANDSHAKE_TIMEOUT, ws.next())
        .await
        .map_err(|_| MiniMaxError::WebSocket("task_started ack timeout".into()))?
        .ok_or_else(|| MiniMaxError::WebSocket("socket closed before task_started".into()))??;
    if let Message::Text(t) = ack {
        let v: serde_json::Value = serde_json::from_str(&t).unwrap_or_default();
        if v.get("event").and_then(|e| e.as_str()) != Some("task_started") {
            return Err(MiniMaxError::WebSocket(format!("task not started: {t}")));
        }
    }

    // 3. task_continue — send the text to synthesize.
    ws.send(Message::Text(json!({
        "event": "task_continue",
        "text": req.text
    }).to_string().into())).await?;

    // 4. Drain audio frames until `is_final`, with a hard timeout and explicit
    //    detection of server `task_error` frames (previously swallowed silently).
    let mut audio: Vec<u8> = Vec::new();
    let drain = async {
        while let Some(msg) = ws.next().await {
            let Message::Text(t) = msg? else {
                continue;
            };
            let v: serde_json::Value = serde_json::from_str(&t).unwrap_or_default();
            if v.get("event").and_then(|e| e.as_str()) == Some("task_error") {
                return Err(MiniMaxError::WebSocket(format!("server task_error: {t}")));
            }
            if let Some(hex) = v.pointer("/data/audio").and_then(|a| a.as_str()) {
                audio.extend(hex_decode(hex));
            }
            if v.get("is_final").and_then(|f| f.as_bool()) == Some(true) {
                return Ok(());
            }
        }
        Err(MiniMaxError::WebSocket("stream ended without is_final".into()))
    };
    tokio::time::timeout(DRAIN_TIMEOUT, drain)
        .await
        .map_err(|_| MiniMaxError::WebSocket("audio drain timed out".into()))??;

    // 5. Finish + close.
    let _ = ws.send(Message::Text(json!({ "event": "task_finish" }).to_string().into())).await;
    let _ = ws.close(None).await;

    // Persist to the OS temp dir; the orchestration layer relocates it into the
    // project's asset store. The returned path is the "asset id".
    let id = uuid::Uuid::new_v4();
    let path = std::env::temp_dir().join(format!("lumio-speech-{id}.mp3"));
    tokio::fs::write(&path, &audio)
        .await
        .map_err(|e| MiniMaxError::Other(format!("write audio: {e}")))?;
    Ok(path.to_string_lossy().to_string())
}

/// Create an async long-form TTS task; returns the `task_id` (caller polls).
pub async fn create_async(
    http: &reqwest::Client,
    key: &str,
    req: &SpeechRequest,
) -> Result<String, MiniMaxError> {
    let url = format!("{}/v1/t2a_async_v2", api_base());
    let model = req.model.clone().unwrap_or_else(|| "speech-2.8-hd".to_string());
    let body = json!({
        "model": model,
        "text": req.text,
        "language_boost": "auto",
        "voice_setting": {
            "voice_id": req.voice_id,
            "speed": req.speed.unwrap_or(1.0),
            "vol": 1.0,
            "pitch": req.pitch.unwrap_or(0)
        },
        "audio_setting": {
            "audio_sample_rate": 32000,
            "bitrate": 128000,
            "format": "mp3",
            "channel": 2
        }
    });
    let resp: AsyncCreateResp = http
        .post(&url)
        .headers(auth_headers(key)?)
        .json(&body)
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    resp.base_resp.ok_or_error()?;
    Ok(resp.task_id)
}

/// Dispatch based on the `long_form` flag.
pub async fn generate(
    http: &reqwest::Client,
    key: &str,
    req: SpeechRequest,
) -> Result<String, MiniMaxError> {
    if req.long_form.unwrap_or(false) {
        create_async(http, key, &req).await
    } else {
        synth_ws(http, key, &req).await
    }
}

/// Decode a lowercase-hex audio frame to bytes. Invalid nibbles become 0.
fn hex_decode(s: &str) -> Vec<u8> {
    let bytes = s.as_bytes();
    (0..bytes.len() / 2)
        .map(|i| {
            let hi = nibble(bytes[2 * i]);
            let lo = nibble(bytes[2 * i + 1]);
            (hi << 4) | lo
        })
        .collect()
}

fn nibble(c: u8) -> u8 {
    match c {
        b'0'..=b'9' => c - b'0',
        b'a'..=b'f' => c - b'a' + 10,
        b'A'..=b'F' => c - b'A' + 10,
        _ => 0,
    }
}
