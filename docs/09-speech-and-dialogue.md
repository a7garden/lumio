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

| Pipeline   | Endpoint                                 | Limit          | Use case in Lumio                              |
| ---------- | ---------------------------------------- | -------------- | ---------------------------------------------- |
| WebSocket  | `wss://api.minimax.io/ws/v1/t2a_v2`      | ≤ 10k chars    | Per-line `DialogueLine` (synchronous, real-time)|
| Async long | `POST /v1/t2a_async_v2` + `GET /v1/query/t2a_async_query_v2?task_id=` | ≤ 1M chars | Full narration, voiceover, monologues; returns sentence timestamps for subtitles |

`generate()` in `src-tauri/src/minimax/speech.rs` dispatches on `long_form`:
`true` → `create_async`; `false` (default) → `synth_ws`. The webview selects the
pipeline by which kind of speech it is asking for: a dialogue line is always
sync; a scene narration or full-screen voiceover is async.

## WebSocket pipeline — per-line dialogue

The synchronous path is the hot loop of Phase 5. The Rust implementation in
`synth_ws` (`src-tauri/src/minimax/speech.rs:42-121`) runs five steps, all on
one persistent socket:

```mermaid
sequenceDiagram
  participant R as Rust (speech::synth_ws)
  participant M as MiniMax wss://api.minimax.io/ws/v1/t2a_v2
  participant FS as Asset store (temp)

  R->>M: connect (Authorization: Bearer injected by Rust)
  M-->>R: { "event": "connected_success" }
  R->>M: task_start { model, voice_setting, audio_setting }
  R->>M: task_continue { text }
  loop until is_final
    M-->>R: { data: { audio: "<hex>" } }
    R->>R: hex_decode → append to audio buffer
  end
  R->>M: task_finish
  R->>FS: write lumio-speech-<uuid>.mp3
  R-->>Webview: asset path (local)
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

The first inbound message MUST be a JSON `{"event":"connected_success"}`. If
it is not, `synth_ws` returns `MiniMaxError::WebSocket("handshake failed")`
and the webview surfaces it through the standard `MiniMaxError` channel.

### Step 2 — `task_start`: configure the take

One `task_start` per socket. The Rust body hard-codes the audio settings that
match Lumio's 32 kHz / 128 kbps MP3 dialogue output; only `voice_id`, `speed`,
`pitch` come from the request:

```jsonc
{
  "event": "task_start",
  "model": "speech-2.8-hd",
  "voice_setting": {
    "voice_id": "English_expressive_narrator",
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
(`hex_decode` / `nibble` at `speech.rs:174-193`) is permissive: invalid nibbles
map to `0` rather than failing the whole take.

```rust
if let Some(hex) = v.pointer("/data/audio").and_then(|a| a.as_str()) {
    audio.extend(hex_decode(hex));
}
if v.get("is_final").and_then(|f| f.as_bool()) == Some(true) {
    break;
}
```

### Step 5 — Persist, close, return asset id

Rust writes the buffer to `temp_dir()/lumio-speech-<uuid>.mp3` and returns
the path. The orchestration layer (planned) relocates the file into the
project's `assets/aud/<assetId>.mp3` and updates `DialogueLine.audioAssetId`.
The webview only ever sees the local asset id; the MiniMax-hosted file (when
any) is treated as ephemeral transport.

## Async long-form pipeline — narration & monologues

For lines or scripts that exceed the 10k WS cap (full-screen narration,
voiceover that runs across a whole act, or any single text the director hands
the speech tool directly), `create_async` posts to
`POST /v1/t2a_async_v2`, gets a `task_id`, and returns it. The orchestration
layer then polls `GET /v1/query/t2a_async_query_v2?task_id=<id>` and, on
success, retrieves the file via `GET /v1/files/retrieve_content?file_id=<id>`
(a download URL valid for ~9h, persisted locally immediately on receipt).

The async body in `speech.rs:124-159` is the same shape as `task_start`
(`model`, `voice_setting`, `audio_setting`) with three differences worth
noting:

- `language_boost: "auto"` is added so the model auto-detects the script's
  language (Lumio's screenplay `locale` is `en` or `ko`).
- The async audio settings use `channel: 2` (stereo) and `vol: 10` — the async
  endpoint's `vol` scale differs from the WS endpoint's; the timeline mixer
  treats them as nominal.
- For very long scripts the body can be submitted as `text_file_id` instead
  of inline `text` by uploading the file first via
  `POST /v1/files/upload` with `purpose: "t2a_async_input"`.

The long-form endpoint also returns **sentence-level timestamps** for the
synthesized audio. Lumio uses these to seed subtitle timing that the render
pipeline later burns into the final MP4 (Phase 8) and to align dialogue clips
on the timeline without measuring them by ear. When timestamps are absent
the timeline falls back to the MP3's measured `durationMs` on the `Asset`.

> Planned: the `minimax://speech-progress` event will stream the poll loop
> back to the webview so the long-form indicator can show `Preparing` →
> `Processing` → `Success`, mirroring the video polling UX.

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
  characterId?: string;
}
```

The webview renders the catalog as a voice-picker grouped by language; the
director assigns a voice to a `Character` (see invariant below), and every
dialogue line for that character uses that `voiceId` from then on.

### Voice clone (`POST /v1/voice_clone`)

Rapid-clone the director's own voice, or a voice for which the director has
the rights. Two uploads happen via `POST /v1/files/upload` with explicit
`purpose` values:

- `purpose: "voice_clone"` — the primary sample, used to build the cloned
  voice.
- `purpose: "prompt_audio"` — an optional short sample (< 8s) that lifts
  similarity to the source. Distinct from the clone sample itself.

Cloned voices are **deleted if unused for 7 days**; the data-model `Voice`
record keeps a local label so a clone can be re-uploaded and re-linked, but
the webview warns before submission if the project is being archived and the
clone was last used more than a day ago.

### Voice design (`POST /v1/voice_design`)

Generate a custom voice from a text description ("middle-aged news anchor,
measured pace, slight rasp"). The endpoint returns a `voice_id` plus an
audio preview; the director listens, accepts or regenerates, and assigns
the result to a `Character` exactly like a system or cloned voice.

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
plumb through `SpeechRequest.voice_id` on the way to Rust.

### Re-voicing a character

Because the character is the unit of casting, swapping a voice is a single
edit and a single regeneration pass:

1. Director opens the character in the look-dev panel and picks a new
   `voiceId` (system, clone, or design).
2. The orchestration layer iterates `Scene.dialogue` for every scene, finds
   lines with that `characterId`, and re-invokes `minimax_generate_speech`
   for each. The new MP3s are written as **new** assets; the old ones are
   retained on disk (assets are immutable per the data-model invariant).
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
- **Errors.** `MiniMaxError` is forwarded to the webview as
  `{ kind, message }`. Common codes: `1008` (insufficient balance — prompt
  top-up), `1039` (token limit — split the line), `2049` (invalid API key —
  re-enter in Settings). See
  [03 — API Reference §Error Codes](03-minimax-api-reference.md#error-codes).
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
