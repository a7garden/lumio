# 03 — MiniMax API Reference

> Authoritative compendium of every MiniMax endpoint Lumio uses, with exact
> parameters, request/response shapes, and error handling. Grounded in the
> official MiniMax docs (`platform.minimax.io/docs`) and OpenAPI specs.

## Connection

| Item                | Value                                              |
| ------------------- | -------------------------------------------------- |
| Global host         | `https://api.minimax.io`                           |
| China host          | `https://api.minimaxi.com` (set `LUMIO_MINIMAX_HOST`) |
| WebSocket host      | `wss://api.minimax.io/ws/...`                      |
| Auth                | `Authorization: Bearer <API_KEY>` (all endpoints)  |
| Content-Type        | `application/json` (REST)                          |

All calls originate in the Rust backend (`src-tauri/src/minimax/`). The host is
overridable per environment via `LUMIO_MINIMAX_HOST` / `LUMIO_MINIMAX_WS_HOST`
(see `client.rs`).

---

## Text Generation (MiniMax-M3)

Prompt engineering, scenario expansion, shotlist/lyrics drafting.

- **Endpoint**: `POST /v1/chat/completions` (OpenAI-compatible) or
  `POST /anthropic/v1/messages` (Anthropic-compatible, supports thinking blocks).
- **Models**: `MiniMax-M3` (1M context, text+image+video input), `MiniMax-M2.7`,
  `MiniMax-M2.7-highspeed`, M2.5/M2.1/M2 (204,800 ctx).

### Request (OpenAI-compatible)

```jsonc
{
  "model": "MiniMax-M3",
  "messages": [ { "role": "user", "content": "..." } ],
  "max_tokens": 2048,
  "temperature": 1.0,
  "stream": true            // SSE: data: {choices:[{delta:{content}}]} … data: [DONE]
}
```

### Response

```jsonc
{ "choices": [ { "message": { "role": "assistant", "content": "..." } } ], "usage": { ... } }
```

Lumio parses the SSE stream server-side and emits `minimax://text-delta` events
(`src-tauri/src/minimax/text.rs`). Every response carries `usage`, which Lumio
sums locally as a usage corroboration ([12 — Billing](12-billing-and-usage.md)).

---

## Video Generation

Asynchronous, **3-step**: create → poll → retrieve file.

### Step 1 — Create task

`POST /v1/video_generation`

Common params:

| Param             | Type    | Notes                                                            |
| ----------------- | ------- | --------------------------------------------------------------- |
| `model`           | string  | `MiniMax-Hailuo-2.3`, `MiniMax-Hailuo-02`, `T2V-01-Director`, `T2V-01`, `S2V-01` |
| `prompt`          | string  | ≤ 2000 chars. Hailuo supports camera `[command]` syntax.        |
| `prompt_optimizer`| bool    | Auto-optimize prompt (default `true`). Set `false` for precision.|
| `fast_pretreatment`| bool   | Speeds up optimization (Hailuo only).                           |
| `duration`        | int     | `6` or `10` (model/resolution dependent).                       |
| `resolution`      | string  | `720P`, `768P`, `1080P`.                                        |
| `callback_url`    | string  | Optional webhook (echo `challenge`, then receive status).       |

Mode-specific fields:

| Mode  | Extra fields                                                       | Model           |
| ----- | ----------------------------------------------------------------- | --------------- |
| t2v   | — (model + prompt only)                                           | Hailuo-2.3      |
| i2v   | `first_frame_image` (URL)                                         | Hailuo-2.3/02   |
| fl2v  | `first_frame_image` + `last_frame_image` (URLs)                   | Hailuo-2.3/02   |
| s2v   | `subject_reference: [{ type:"character", image:[url] }]`          | **S2V-01** (forced) |

**Camera commands** (Hailuo): `[Truck left]`, `[Truck right]`, `[Pan left]`,
`[Pan right]`, `[Push in]`, `[Pull out]`, `[Pedestal up]`, `[Pedestal down]`,
`[Tilt up]`, `[Tilt down]`, `[Zoom in]`, `[Zoom out]`, `[Shake]`,
`[Tracking shot]`, `[Static shot]`. Combine inside one `[]` (max ~3) or sequence
with "then".

**Resolution/duration matrix** (Hailuo-2.3 / 02):

|         | 6s                 | 10s              |
| ------- | ------------------ | ---------------- |
| 768P    | ✅ (default) + 1080P | ✅ (default)     |
| 1080P   | ✅                 | —                |

Response: `{ "task_id": "...", "base_resp": { "status_code": 0, ... } }`.

### Step 2 — Poll status

`GET /v1/query/video_generation?task_id=<id>`

```jsonc
{
  "task_id": "...",
  "status": "Preparing|Queueing|Processing|Success|Fail",
  "file_id": "...",        // on Success
  "video_width": 1920, "video_height": 1080,
  "base_resp": { "status_code": 0 }
}
```

Poll interval **~10s** (recommended). On `Fail`, check `base_resp.status_code`
(1027 = sensitive output, etc.).

### Step 3 — Retrieve file

`GET /v1/files/retrieve?file_id=<id>` → `{ "file": { "download_url": "..." } }`
(valid ~9h). Download bytes via `GET /v1/files/retrieve_content?file_id=<id>`.

> S2V subject reference constraints: one image; JPG/JPEG/PNG/WebP; < 20MB;
> shorter side > 300px; aspect ratio 2:5–5:2.

---

## Image Generation

Synchronous. `POST /v1/image_generation` (model `image-01`).

| Param              | Type   | Notes                                            |
| ------------------ | ------ | ------------------------------------------------ |
| `model`            | string | `image-01`                                       |
| `prompt`           | string | Detailed description.                            |
| `aspect_ratio`     | string | `1:1`,`16:9`,`4:3`,`3:2`,`2:3`,`3:4`,`9:16`,`21:9` |
| `subject_reference`| array  | `[{ type:"character", image_file: <url> }]` (i2i, 1 image) |
| `response_format`  | string | `base64` (Lumio default)                         |

Response: `{ "data": { "image_base64": ["...","..."] } }`. Lumio decodes, derives
dimensions, persists assets, returns `GeneratedImage[]`. Subject reference locks
a character's appearance across generations — the core of look-dev
([07 — Image References](07-image-references.md)).

---

## Speech (TTS)

40 languages (incl. Korean). Two pipelines.

### Synchronous — WebSocket (`wss://…/ws/v1/t2a_v2`), ≤ 10k chars

Event flow (Rust owns the socket, injecting the `Authorization` header):

1. Connect → recv `{ "event": "connected_success" }`.
2. Send `task_start`:
   ```jsonc
   { "event": "task_start", "model": "speech-2.8-hd",
     "voice_setting": { "voice_id": "English_expressive_narrator",
       "speed": 1, "vol": 1, "pitch": 0, "english_normalization": false },
     "audio_setting": { "sample_rate": 32000, "bitrate": 128000,
       "format": "mp3", "channel": 1 } }
   ```
3. Send `task_continue`: `{ "event": "task_continue", "text": "..." }`.
4. Recv frames: `{ "data": { "audio": "<hex>" } }` … accumulate until `is_final`.
5. Send `task_finish`, close.

Models: `speech-2.8-hd`, `speech-2.8-turbo`, `speech-2.6-hd/turbo`, `speech-02-hd/turbo`.

### Async long-form — HTTP, ≤ 1M chars

- Create: `POST /v1/t2a_async_v2` → `{ task_id }`. Supports `text` or
  `text_file_id` (upload via `/v1/files/upload`, purpose `t2a_async_input`),
  `language_boost: "auto"`, `voice_modify` (pitch/intensity/timbre/sound_effects),
  pronunciation dict, and **sentence-level timestamps** (subtitles).
- Query: `GET /v1/query/t2a_async_query_v2?task_id=<id>`.
- Retrieve: `GET /v1/files/retrieve_content?file_id=<id>` (valid ~9h).

### Voices

- System voices: 100+ across languages (see `faq/system-voice-id.md`; e.g.
  `English_expressive_narrator`, `Korean_DecisiveQueen`). Fetch live via
  `GET /v1/get_voice` (voice management).
- **Voice clone**: `POST /v1/voice_clone` (rapid clone; deleted if unused 7 days).
  Upload sample via `purpose: voice_clone`; optional `prompt_audio`
  (`purpose: prompt_audio`, < 8s) boosts similarity.
- **Voice design**: `POST /v1/voice_design` — generate a custom voice from text.

---

## Music Generation

- `POST /v1/music_generation` (model `music-2.6`, `music-2.5`, `music-2.0`).
  Params: `prompt` (style/mood/scenario), `lyrics` (optional), `is_instrumental`,
  `lyrics_optimizer` (generate lyrics if absent), `audio_setting`
  (`{sample_rate:44100, bitrate:256000, format:"mp3"}`), `output_format: "url"`.
  **Cover** mode uses model `music-cover` with `audio_url` (one-step) or
  `cover_feature_id` + `lyrics` (two-step, after preprocess).
- `POST /v1/lyrics_generation` — `{ mode: "write_full_song"|"editing", prompt }`
  → structured lyrics (Verse/Chorus/Bridge).
- `POST /v1/music_cover_preprocess` — extract `cover_feature_id` + structured
  lyrics + `structure_result` + `audio_duration` (**free**; feature valid 24h).

---

## File Management

| Endpoint                          | Method | Purpose                              |
| --------------------------------- | ------ | ------------------------------------ |
| `/v1/files/upload`                | POST   | multipart; `purpose` + `file`        |
| `/v1/files/retrieve?file_id=`     | GET    | → `{ file: { download_url } }`       |
| `/v1/files/retrieve_content?file_id=` | GET | raw bytes                         |
| `/v1/files/list`                  | GET    | list files                           |
| `/v1/files/delete?file_id=`       | POST   | delete                               |

Upload `purpose` values: `voice_clone`, `prompt_audio`, `t2a_async_input`,
`video_understanding` (MP4/AVI/MOV/MKV; referenced as `mm_file://<file_id>`,
kept 7 days).

---

## Account & Usage

- **Token Plan / Coding Plan**: `GET /v1/token_plan/remains` (requires a
  subscription key). Returns remaining quota as a percent
  (`usage_percent` / `usagePercent` — these are **remaining**, not consumed),
  plus `model_remains[]` with `start_time`/`end_time` for the 5-hour rolling +
  weekly windows. **Not in the official `llms.txt` index** — schema treated
  defensively; Lumio corroborates with local `usage` summation.
- **Pay-as-you-go balance**: no public balance-query API; balance is shown only
  in the web console. Lumio falls back to local usage estimation for these keys.

---

## Error Codes

| Code | Meaning                              | Action                          |
| ---- | ------------------------------------ | ------------------------------- |
| 0    | success                              | —                               |
| 1002 | rate limit                           | retry with backoff              |
| 1004 | not authorized                       | check API key                   |
| 1008 | insufficient balance                 | prompt top-up                   |
| 1026 | input sensitive                      | revise prompt                   |
| 1027 | output sensitive                     | regenerate / revise             |
| 1039 | token limit                          | reduce input, retry             |
| 1042 | invisible-character ratio            | sanitize input                  |
| 2013 | invalid params                       | check request                   |
| 2049 | invalid API key                      | re-enter key                    |
| 2056 | usage limit exceeded (5h window)     | wait for window reset / upgrade |

Mapped to `MiniMaxError::Api { code, message }` in `error.rs`.

## Rate limits & polling

- Video: poll every **~10s**; tasks take minutes. Prefer `callback_url` when a
  public endpoint is available, else long-poll from Rust.
- Rate limits are per-account/window; 1002/2056 are recoverable by waiting.
- Downloads (file retrieve) expire in ~9h — Lumio persists locally immediately.
