//! Music generation + lyrics.
//!
//! Endpoints:
//!   POST /v1/music_generation   (model `music-2.6`; lyrics optional)
//!   POST /v1/lyrics_generation  (mode `write_full_song` | editing)
//!
//! Music generation is asynchronous: the response carries either a final
//! `audio_url` or a task to poll. The orchestration layer polls and relocates
//! the result into the asset store (docs/10-music-generation.md).

use serde::Deserialize;
use serde_json::json;

use crate::minimax::client::{api_base, auth_headers};
use crate::minimax::error::MiniMaxError;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MusicRequest {
    pub prompt: String,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub lyrics: Option<String>,
    #[serde(default)]
    pub instrumental: Option<bool>,
}

#[derive(Debug, Deserialize)]
struct MusicResp {
    #[serde(default)]
    data: Option<MusicData>,
    #[serde(default)]
    task_id: Option<String>,
    #[serde(default)]
    base_resp: crate::minimax::types::BaseResp,
}
#[derive(Debug, Default, Deserialize)]
struct MusicData {
    #[serde(default)]
    audio_url: Option<String>,
}

/// Generate music. Returns the audio URL when ready, otherwise the task id.
pub async fn generate(
    http: &reqwest::Client,
    key: &str,
    req: MusicRequest,
) -> Result<String, MiniMaxError> {
    let url = format!("{}/v1/music_generation", api_base());
    let model = req.model.as_deref().unwrap_or("music-2.6");
    let mut payload = json!({
        "model": model,
        "prompt": req.prompt,
        "output_format": "url",
        "audio_setting": { "sample_rate": 44100, "bitrate": 256000, "format": "mp3" }
    });
    if let Some(lyrics) = &req.lyrics {
        payload["lyrics"] = json!(lyrics);
    }
    if let Some(inst) = req.instrumental {
        payload["is_instrumental"] = json!(inst);
    }

    let resp: MusicResp = http
        .post(&url)
        .headers(auth_headers(key)?)
        .json(&payload)
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    resp.base_resp.ok_or_error()?;

    Ok(resp
        .data
        .and_then(|d| d.audio_url)
        .or(resp.task_id)
        .unwrap_or_default())
}

/// Generate lyrics. `mode` is `write_full_song` when `seed` is None
/// and `editing` when `seed` is Some — MiniMax uses the seed as the
/// base text to refine rather than drafting from scratch. Wired up
/// to surface the `editing` mode per docs/10 §lyrics-generation
/// (open gap #3, now closed).
pub async fn lyrics(
    http: &reqwest::Client,
    key: &str,
    theme: String,
    seed: Option<&str>,
) -> Result<String, MiniMaxError> {
    let url = format!("{}/v1/lyrics_generation", api_base());
    let mut payload = json!({
        "mode":  if seed.is_some() { "editing" } else { "write_full_song" },
        "prompt": theme,
    });
    if let Some(seed) = seed {
        payload["lyrics"] = json!(seed);
    }
    let text = http
        .post(&url)
        .headers(auth_headers(key)?)
        .json(&payload)
        .send()
        .await?
        .error_for_status()?
        .text()
        .await?;
    Ok(text)
}
