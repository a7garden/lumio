# 09 — Speech & Dialogue

> Phase 5 of the pipeline: turn every `DialogueLine` into a spoken MP3, plus the
> narration and voiceover tracks that frame a film. Lumio uses **two** MiniMax TTS
> pipelines from the Rust backend — a real-time WebSocket for per-line dialogue
> and an async long-form HTTP endpoint for full monologues — and pins each
> `Character` to a single voice that survives every regeneration of the film.

The full endpoint, parameter, and error-code catalog lives in
[03 — API Reference §Speech](03-minimax-api-reference.md#speech-tts); this doc
elaborates the Lumio-specific wiring: the two pipelines as Lumio uses them, the
data-model invariant that links character to voice, the iteration model for
re-voicing, and the timing data that drives subtitle burn-in at render time.

## Why this lives in Rust, not the webview

The synchronous TTS pipeline authenticates over WebSocket with an
`Authorization: Bearer <API_KEY>` header on `wss://api.minimax.io/ws/v1/t2a_v2`.
The browser/webview `WebSocket` constructor takes **only a URL and an optional
list of subprotocols** — there is no way to set custom headers. A direct
frontend connection fails authentication before the first frame.

This is the third of the three independent reasons Lumio centralizes every
MiniMax call in the Rust backend (the other two — API-key isolation and CORS —
are in [02 — Integration Boundary](02-integration-boundary.md#3-the-tts-websocket-requires-a-header-the-webview-cannot-set)).
`tokio-tungstenite` opens the socket, injects the bearer header, runs the
event flow, accumulates the audio frames, writes the MP3 to disk, and returns
a local asset id to the webview. The webview never sees the key and never
opens a socket.

> Subprotocol or query-string tricks (passing the key in the URL) are rejected:
> they leak the key into URLs/logs and are not how MiniMax authenticates.

The async long-form path lives in Rust for the same reasons: API-key
isolation, and to keep the 30-minute poll loop, progress events, file
download, and asset persistence on one side of the boundary.

## Two pipelines

Lumio chooses between the two pipelines with a single boolean on
`SpeechRequest`:

```rust
pub struct SpeechRequest {
    pub text: String,
    pub voice_id: String,
    pub model: Option<String>,   // default "speech-2.8-hd"
    pub speed: Option<f64>,     // default 1.0
    pub pitch: Option<i32>,     // default 0
    pub long_form: Option<bool>,
}
```

| Pipeline   | Endpoint                                                                       | Limit          | Use case in Lumio                                       |
| ---------- | ------------------------------------------------------------------------------ | -------------- | ------------------------------------------------------- |
| WebSocket  | `wss://api.minimax.io/ws/v1/t2a_v2`                                            | ≤ 10k chars    | Per-line `DialogueLine` (synchronous, real-time)        |
| Async long | `POST /v1/t2a_async_v2` + `GET /v1/query/t2a_async_v2?task_id=`                | ≤ 1M chars     | Full narration, voiceover, monologues                   |

`generate()` in `src-tauri/src/minimax/speech.rs` dispatches on `long_form`:
`true` → `create_async`; `false` (default) → `synth_ws`. The webview selects the
pipeline by which kind of speech it is asking for: a dialogue line is always
sync; a scene narration or full-screen voiceover is async.

The two pipelines are exposed as separate Tauri commands:

| Pipeline | Rust entry point                                                  | Tauri command                  | Returns           |
| -------- | ----------------------------------------------------------------- | ------------------------------ | ----------------- |
| Sync WS  | `minimax::speech::synth_ws` → temp MP3 on disk                    | `minimax_generate_speech`      | local MP3 path    |
| Async    | `project::speech_long::run` (submit → poll → retrieve → persist)  | `speech_synthesize_async`      | persisted `Asset` |

Both fire entirely from Rust with full event emission; only the sync path
surfaces a temp MP3 that the webview persists via `saveLocalAsset`. The
async path persists the result inside Rust and returns the new `Asset`
directly.

## WebSocket pipeline — per-line dialogue

The synchronous path is the hot loop of Phase 5. `synth_ws` in
`src-tauri/src/minimax/speech.rs` runs five steps, all on one persistent
socket:

```mermaid
sequenceDiagram
  participant R as Rust (speech::synth_ws)
  participant M as MiniMax wss://api.minimax.io/ws/v1/t2a_v2
  participant FS as Asset store (temp)
  participant W as Webview (saveLocalAsset)

  R->>M: connect (Authorization: Bearer injected by Rust)
  M-->>R: { "event": "connected_success" }
  R->>M: task_start { model, voice_setting, audio_setting }
  M-->>R: { "event": "task_started" }
  R->>M: task_continue { text }
  loop until is_final
    M-->>R: { data: { audio: "<hex>" } }
    R->>R: hex_decode → append to audio buffer
  end
  R->>M: task_finish
  R->>FS: write lumio-speech-<uuid>.mp3
  R-->>W: temp MP3 path
  W->>W: saveLocalAsset → assets/aud/<assetId>.mp3
  W->>W: bind DialogueLine.audioAssetId
```

### Step 1 — Connect and verify the greeting

Rust opens the socket with `tokio_tungstenite::connect_async` after building a
request and inserting the bearer header — exactly the path that is impossible
from `window.WebSocket`:

```rust
let mut rq = format!("{}/ws/v1/t2a_v2", ws_base()).into_client_request()?;
rq.headers_mut().insert(
    header::AUTHORIZATION,
    HeaderValue::from_str(&format!("Bearer {key}"))?,
);
let (mut ws, _) = connect_async(rq).await?;
```

The first inbound message MUST be a JSON `{"event":"connected_success"}` and
Rust must additionally wait for the `{"event":"task_started"}` acknowledgement
after `task_start` before sending text — a `HANDSHAKE_TIMEOUT` of 15s guards
each wait. Anything else returns `MiniMaxError::WebSocket(...)` and the
webview surfaces it through the standard error channel. `task_error` frames
on the drain loop are detected explicitly and turned into the same error
type rather than swallowed silently.

### Step 2 — `task_start`: configure the take

One `task_start` per socket. The Rust body hard-codes the audio settings that
match Lumio's 32 kHz / 128 kbps MP3 dialogue output; `model`, `voice_id`,
`speed`, and `pitch` come from the request. The voice id is whatever
the request resolves to via `Character.voiceId` (a system voice, a clone
id from `POST /v1/voices/clone`, or a design id from
`POST /v1/voices/design`):

```jsonc
{
  "event": "task_start",
  "model": "speech-2.8-hd",
  "voice_setting": {
    "voice_id": "<from SpeechRequest>",
    "speed": 1.0, "vol": 1.0, "pitch": 0,
    "english_normalization": false
  },
  "audio_setting": {
    "sample_rate": 32000, "bitrate": 128000,
    "format": "mp3", "channel": 1
  }
}
```

`vol` is fixed at 1.0 in the WS path; per-line volume is applied downstream by
the timeline mixer so the webview can duck dialogue under music without
re-synthesizing.

### Step 3 — `task_continue`: send the text

The text of one `DialogueLine` is sent as a single `task_continue` event. A
line well under 10k characters leaves headroom for direction-prefixed text
(e.g. `"[whispering] Don't turn around."`); `Direction` from the screenplay
is prepended to `text` before the request is made.

### Step 4 — Drain audio frames

Every text frame received during synthesis contains a `data.audio` field —
**lowercase hex** of a chunk of MP3 bytes. Rust accumulates a `Vec<u8>` and
breaks on the first frame with `is_final: true`. The decoder
(`hex_decode` / `nibble` in `speech.rs`) is permissive: invalid nibbles map
to `0` rather than failing the whole take. A hard `DRAIN_TIMEOUT` of 120s
guards against a server that never sends `is_final`.

```rust
if v.get("event").and_then(|e| e.as_str()) == Some("task_error") {
    return Err(MiniMaxError::WebSocket(format!("server task_error: {t}")));
}
if let Some(hex) = v.pointer("/data/audio").and_then(|a| a.as_str()) {
    audio.extend(hex_decode(hex));
}
if v.get("is_final").and_then(|f| f.as_bool()) == Some(true) {
    return Ok(());
}
```

### Step 5 — Hand back to the webview for persistence

Rust writes the buffer to `temp_dir()/lumio-speech-<uuid>.mp3` and returns
the path as a string from `synth_ws` (and therefore from
`minimax_generate_speech`). The webview then takes that path and calls
the `asset_save_local` Tauri command (registered in
`src-tauri/src/lib.rs`, implemented at `src-tauri/src/commands.rs:298`,
delegating to `project::save_local`) to copy the file into the project's
`assets/aud/<assetId>.mp3`. The frontend helper that wires this together
is `synthesizeLine` in `src/lib/audio.ts`, which invokes
`generateSpeech({ text, voiceId })` — a thin wrapper around
`minimax_generate_speech` — and then `saveLocalAsset({ projectId,
sourcePath, kind: "audio-speech", source })`. The webview binds the
resulting asset id to `DialogueLine.audioAssetId`. The webview only
ever sees the local asset id; the temp file is treated as ephemeral
transport and the source `AssetSource` records `endpoint: "/v1/t2a_v2"`.
`minimax_generate_speech` also fires `emit_remains(...)` after
synthesis so the header usage badge updates without an extra
round-trip from the frontend.

The split — Rust synthesizes to a temp path, the webview takes that path
and calls `asset_save_local` — is intentional: it keeps the WS command
side-effect-free of project state so a future caller (e.g. batch
pre-rolls) can suppress persistence; only the helper decides whether
to ingest.

## Async long-form pipeline — narration & monologues

For lines or scripts that exceed the 10k WS cap (full-screen narration,
voiceover that runs across a whole act, or any single text the director hands
the speech tool directly), `speech_synthesize_async` invokes
`project::speech_long::run`, which performs the full submit → poll →
retrieve → persist flow in Rust. The caller never has to touch a polling
loop directly.

### Flow

```mermaid
sequenceDiagram
  participant U as User / webview
  participant R as Rust (speech_long::run)
  participant M as MiniMax HTTP
  participant FS as Asset store
  participant W as Webview (minimax://speech-progress)

  U->>R: invoke("speech_synthesize_async", { projectId, text, voiceId })
  R->>M: POST /v1/t2a_async_v2 → { task_id }
  R->>W: emit { status: "queued", taskId, projectId }
  loop every 8s, until success or timeout (30 min)
    R->>M: GET /v1/query/t2a_async_v2?task_id=…
    R->>W: emit { status: <raw>, taskId, projectId }
  end
  R->>M: GET /v1/files/retrieve?file_id=… → download_url
  R->>FS: GET download_url → assets/aud/<assetId>.mp3
  R-->>U: Asset (audio-speech)
```

### Submit

`speech::create_async` POSTs to `/v1/t2a_async_v2` with the same `model`,
`voice_setting`, and `audio_setting` shape as the WS `task_start`, with three
differences:

- `language_boost: "auto"` is added so the model auto-detects the script's
  language (Lumio's screenplay `locale` is `en` or `ko`).
- The async audio settings use `channel: 2` (stereo) instead of mono.
- For very long scripts the body can be submitted as `text_file_id` instead
  of inline `text` by uploading the file first via
  `POST /v1/files/upload` with `purpose: "t2a_async_input"`.

The endpoint returns a `task_id`.

### Poll

`speech_long::poll_until_done` loops on `GET /v1/query/t2a_async_v2?task_id=…`
every `POLL_INTERVAL` (8s) for up to `DEFAULT_TIMEOUT` (30 minutes).
On every successful cycle it parses the `status` field of the response body
(`AsyncTaskResp`), lowercases it, and emits a `minimax://speech-progress`
event before deciding whether to keep polling. On `success`/`done` it
returns the `file_id`. On `fail`/`failed` it returns a `ProjectError` with
the upstream status; on timeout it returns a `ProjectError` with the task
id.

The poll loop emits an event **on every cycle**, not only at terminal
states — that's what makes the webview indicator animate through
`queued` / `processing` / `success`.

### Progress event

The event is published on `minimax://speech-progress` with the wire shape
defined in `project/orchestrator.rs`:

```rust
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeechProgressEvent {
    pub task_id: String,
    pub project_id: String,
    pub status: String,
}
```

The webview subscribes in `src/lib/tauri.ts` via `onSpeechProgress(cb)`,
which wraps `listen("minimax://speech-progress", …)` and forwards the
payload as-is. Both emitters below publish this same shape on this same
channel — the webview correlates a payload to a task by `task_id`,
not by who emitted it.

There are exactly **two** emitters of this event in the codebase, with
different responsibilities:

1. **`speech_long::poll_until_done` — blocking, persists the result.**
   Owned by `speech_synthesize_async` / `project::speech_long::run`.
   Polls every 8s for up to 30 minutes, and on terminal status either
   continues into the retrieve-and-persist tail or returns a
   `ProjectError`. Status values it emits:

   - `"queued"` — emitted by `run()` immediately after `submit` returns
     the `task_id`, before the first poll.
   - The raw `status` string returned by `/v1/query/t2a_async_v2` on
     every poll cycle (typically `"processing"` while the upstream is
     working).
   - `"success"` or `"done"` — terminal; emitted on the cycle that
     returns `file_id`. After this cycle, `run()` continues into
     retrieve+persist.
   - `"fail"` or `"failed"` — terminal failure; `run()` then returns a
     `ProjectError`.
   - **Never** `"error: <msg>"` — poll loop errors propagate up as a
     `ProjectError`, not as a status payload.

2. **`project::orchestrator::spawn_speech_progress` — fire-and-forget,
   no persistence.** Spawned on `tauri::async_runtime` for callers that
   launch a long-form task via `speech_long::submit(...)` directly
   (rather than through `run`) and want streaming UI progress without
   blocking on a download. The polling cadence is the same 8s interval;
   terminal handling is by status string and the task returns. It does
   **not** retrieve the file, **not** persist an asset, and **not**
   write to the ledger. Status values it emits:

   - The raw `status` string on each successful poll cycle.
   - `"success"`, `"done"`, `"fail"`, `"failed"` — terminal; the spawn
     returns on any of these.
   - `"error: <msg>"` — emitted when a single round-trip itself fails
     (transport, non-2xx status, parse). This is the **only** emitter
     that uses this shape.

The standard long-form user path is emitter #1. Emitter #2 only fires
for batch-fire-and-forget flows (e.g. pre-rendering cover pre-rolls)
that explicitly opt out of blocking on the full result. The webview
should treat `"error: <msg>"` as a transient poll-failure signal — keep
showing the indicator, don't roll back the task row — and any `fail` /
`failed` status coming from either emitter as terminal.

### Retrieve and persist

On success, `run()` calls `files::retrieve(http, key, &file_id)` to obtain a
download URL valid for roughly nine hours, then `save_from_url` streams the
bytes into the project's `assets/aud/<assetId>.mp3` and records the
`AssetSource` with `endpoint: "/v1/t2a_async_v2"`, the model name, the
`file_id`, the original `text` as `prompt`, and the `task_id`. The returned
`Asset` is what `speech_synthesize_async` gives back to the webview; no
further webview-side persistence is needed.

### Background-only path

For the rare case where a caller wants to submit a long-form task
(`speech_long::submit(...)`) and stream only UI progress — without
blocking on a download or persisting the asset through `run()` — see
emitter #2 in **Progress event** above. `run()` is the only path that
returns a persisted `Asset`.

## Models, languages, audio formats

| Param       | Values                                                                   | Lumio default |
| ----------- | ------------------------------------------------------------------------ | ------------- |
| `model`     | `speech-2.8-hd`, `speech-2.8-turbo`, `speech-2.6-hd`, `speech-2.6-turbo`, `speech-02-hd`, `speech-02-turbo` | `speech-2.8-hd` |
| `language_boost` | `auto` (and per-language tags)                                       | `auto`        |
| `format`    | `mp3` (Lumio hard-coded; the API also supports `pcm`/`wav`/`flac`)       | `mp3`         |
| `sample_rate` | 8000 / 16000 / 22050 / 24000 / 32000 / 44100                           | `32000`       |
| `bitrate`   | 32000 / 64000 / 128000 / 256000                                          | `128000`      |
| `channel`   | 1 (mono, WS) / 2 (stereo, async)                                         | 1 / 2         |

40 languages are supported, including Korean (`Korean_DecisiveQueen`,
`Korean_CalmWoman`, etc.). The screenplay `locale` does not need to match the
TTS language — a director can author a Korean screenplay but voice a
character with an English system voice. When a per-line language is needed,
the `language_boost` parameter on the async endpoint is the right knob; the
WS pipeline relies on the model's own detection.

The async long-form endpoint also returns **sentence-level timestamps** for
the synthesized audio. Lumio uses these to seed subtitle timing that the
render pipeline later burns into the final MP4 (Phase 8) and to align
dialogue clips on the timeline without measuring them by ear. When
timestamps are absent the timeline falls back to the MP3's measured
`durationMs` on the `Asset`.

## Voices

### System catalog (100+)

`GET /v1/get_voice` returns the live list. The data-model `Voice` record
holds the `id` and a human label, plus provenance:

```ts
interface Voice {
  id: string;          // MiniMax voice_id (system) or local id (clone/design)
  label: string;
  language: string;
  origin: "system" | "cloned" | "designed";
  fileId?: string;     // clone sample
  designPrompt?: string;
  sampleAssetId?: string; // clone: source asset id
  characterId?: string;
}
```

The webview renders the catalog as a voice-picker grouped by language; the
director assigns a voice to a `Character` (see invariant below), and every
dialogue line for that character uses that `voiceId` from then on.

### Voice clone — `POST /v1/voices/clone`

Exposed as the `voice_clone` Tauri command
(`src-tauri/src/commands.rs`). The Rust implementation lives in
`project::voice::clone` and `project::voice::build_cloned`.

Flow, end-to-end:

1. The webview picks an existing project asset as the reference sample and
   invokes `voice_clone({ projectId, sampleAssetId, label, language })`.
2. The command resolves the asset id to a path on disk via
   `voice::resolve_sample_path` (the asset must be present in
   `assets/aud/`).
3. `voice::clone` first uploads the sample via
   `POST /v1/files/upload` with `purpose: "voice_clone"` and gets back a
   numeric `file_id`, then POSTs to `/v1/voices/clone` with body
   `{ "files": [<file_id>], "noise_reduction": true }` and reads the
   returned `voice_id`.
4. `voice::build_cloned` wraps the new server `voice_id` in a `Voice` row
   with `origin: "cloned"`, the local label, the source `sampleAssetId`,
   and the chosen `language`. The frontend persists that row onto the
   project and binds it to a `Character` exactly like a system voice.

The clone path uses one multipart upload (`purpose: "voice_clone"`).
The API also defines a second purpose, `purpose: "prompt_audio"` — an
optional short sample (< 8s) that lifts similarity to the source. This
second purpose is **not currently sent** by `voice::clone`; the present
implementation only uploads the primary sample. The endpoint field
shape is the documented multipart file body; only one `files[]` entry
is sent today.

Cloned voices are **deleted by the upstream if unused for 7 days**; the
data-model `Voice` record keeps a local label so a clone can be re-uploaded
and re-linked, but the webview warns before submission if the project is
being archived and the clone was last used more than a day ago.

### Voice design — `POST /v1/voices/design`

Exposed as the `voice_design` Tauri command
(`src-tauri/src/commands.rs`). The Rust implementation lives in
`project::voice::design` and `project::voice::build_designed`. Generate a
custom voice from a text description ("middle-aged news anchor, measured
pace, slight rasp"):

1. The webview invokes `voice_design({ label, designPrompt, previewText,
   language })`.
2. `voice::design` POSTs to `/v1/voices/design` with body
   `{ "prompt": designPrompt, "preview_text": previewText }`. There is no
   file upload on this path.
3. The endpoint returns a `voice_id`; `voice::build_designed` wraps it in a
   `Voice` row with `origin: "designed"` and the `designPrompt` recorded
   for re-runs.

The director listens to the upstream-supplied preview, accepts or
regenerates, and assigns the result to a `Character` exactly like a system
or cloned voice. The `designPrompt` is the durable input — re-running it
yields the same description.

## Character → voice invariant

The voice attached to a `Character` is the voice used for **every** line that
character speaks in the screenplay:

```ts
interface Character {
  id: string;
  name: string;
  description: string;
  subjectRefAssetId?: string;
  voiceId?: string;       // <-- the link
  altImages: string[];
}

interface DialogueLine {
  id: string;
  characterId: string;    // resolves to Character.voiceId
  text: string;
  direction?: string;
  voiceId?: string;       // per-line override (rare)
  audioAssetId?: string;
}
```

The normal resolution is `Character.voiceId`; a `DialogueLine.voiceId` is a
per-line override for moments where a character deliberately uses a
different voice (whisper, phone filter, demonic possession). Both paths
plumb through `SpeechRequest.voice_id` on the way to Rust, and either may
hold a system id, a clone id, or a design id — the backend does not care
about origin.

### Re-voicing a character

Because the character is the unit of casting, swapping a voice is a single
edit and a single regeneration pass:

1. Director opens the character in the look-dev panel and picks a new
   `voiceId` (system, clone, or design).
2. The orchestration layer iterates `Scene.dialogue` for every scene, finds
   lines with that `characterId`, and re-invokes `minimax_generate_speech`
   (sync WS) for each. The new MP3s are written as **new** assets; the
   old ones are retained on disk (assets are immutable per the data-model
   invariant).
3. The director reviews the new audio in the timeline — audibly
   re-voice — and commits by rebinding `DialogueLine.audioAssetId` to the
   new asset ids. The old assets can be GC'd in a later cleanup pass.

This mirrors the same pattern used for re-casting a character's face
(`Character.subjectRefAssetId` → regenerate every s2v shot) and re-prompting
a single shot: **edit one thing, regenerate that subtree only**, and the
timeline never references MiniMax-hosted URLs.

## Subtitles, timing, and the timeline

The render layer (Phase 8) burns subtitles into the final MP4. There are
three timing sources, in order of preference:

1. **Async long-form timestamps** — sentence-level offsets from the async
   endpoint. Best fidelity, used for full narration tracks.
2. **MP3 `durationMs`** measured on the persisted asset — used for WS-synthesized
   dialogue lines. The clip is placed from `startMs` to `startMs + durationMs`
   on the dialogue track, and the subtitle is a single line spanning the clip.
3. **Manual override** — the director can nudge `inMs`/`outMs` on a dialogue
   `Clip` in the timeline, which shifts the subtitle window without
   re-synthesizing audio.

In all three cases the subtitle text comes from `DialogueLine.text` (with
`direction` rendered as a parenthetical above it when present), and the
language comes from the screenplay `locale`. See
[11 — Timeline & Rendering](11-timeline-and-rendering.md) for the
filtergraph that mixes dialogue, music, and SFX with ducking.

## Re-runnability, errors, and quotas

- **Per-line regeneration.** Edit a line's text → re-synthesize just that
  line. The character/voice stays.
- **Per-character regeneration.** Re-voice → re-synthesize every line of
  that character.
- **Per-scene regeneration.** Regenerate the dialogue track for a scene
  after a screenplay edit; the timeline relinks the new assets.
- **Errors.** `MiniMaxError` (sync) and `ProjectError` (async) are forwarded
  to the webview. Common codes: `1008` (insufficient balance — prompt
  top-up), `1039` (token limit — split the line), `2049` (invalid API key —
  re-enter in Settings). WS errors surface `handshake failed`,
  `connected_success timeout`, `task_started ack timeout`, `server
  task_error`, and `audio drain timed out` distinctively so the UI can
  pinpoint which step failed.
- **Quota.** Each TTS call's `usage` is summed into the local usage
  estimate that backs the header badge
  ([12 — Billing & Usage](12-billing-and-usage.md)). There is no per-call
  audio-quota endpoint; the Token Plan balance shown in the header is
  corroborative, not authoritative.

## See also

- [02 — Integration Boundary](02-integration-boundary.md) — why the WS path is in Rust.
- [03 — MiniMax API Reference](03-minimax-api-reference.md) — endpoint, parameter, and error catalog.
- [04 — Data Model](04-data-model.md) — `DialogueLine`, `Character.voiceId`, `Voice`, `Asset`.
- [05 — Movie Pipeline §Phase 5](05-movie-pipeline.md#phase-5--dialogue--narration-speech) — where speech fits.
- [11 — Timeline & Rendering](11-timeline-and-rendering.md) — subtitle burn-in and audio mixing.
- [12 — Billing & Usage](12-billing-and-usage.md) — how TTS contributes to the local usage estimate.
