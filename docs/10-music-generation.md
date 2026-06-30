# 10 — Music Generation

> How Lumio produces music: the MiniMax `music-2.6` endpoint, lyrics drafting,
> cover re-styling, and how the score lands on the timeline alongside dialogue.

Phase 6 of the movie pipeline ([05 — Movie Pipeline](05-movie-pipeline.md#phase-6--score--sfx-music-26))
reads as: project mood + per-scene tempo → optional auto-lyrics → `music-2.6` →
audio asset → placed on the music track with ducking under dialogue. This doc
makes that concrete and grounds every field in the actual request shape sent
from `src-tauri/src/minimax/music.rs`, the cover flow in
`src-tauri/src/project/music_cover.rs`, and the frontend orchestrator in
`src/lib/audio.ts` that turns immediate URLs into local assets.

## Endpoint summary

| Endpoint                          | Method | What it does                                          |
| --------------------------------- | ------ | ----------------------------------------------------- |
| `/v1/music_generation`            | POST   | Generate (`music-2.6`) or cover (`music-cover`).      |
| `/v1/lyrics_generation`           | POST   | Draft structured lyrics from a theme.                 |
| `/v1/music_cover_preprocess`      | POST   | (Cover) extract `cover_feature_id` + structure (free).|
| `/v1/query/music_generation`      | GET    | (Unverified — see [§ Async task-id branch](#async-task-id-branch).) |

Authorization, content-type, and host overrides follow the standard rules in
[03 — MiniMax API Reference — Connection](03-minimax-api-reference.md#connection)
and [02 — Integration Boundary](02-integration-boundary.md). Lumio never calls
these endpoints from the webview; the typed request shapes in `src/lib/tauri.ts`
are forwarded to Tauri commands in `src-tauri/src/commands.rs`, which call
into `src-tauri/src/minimax/music.rs` and `src-tauri/src/project/music_cover.rs`.

## What is wired today

Three top-level Tauri commands cover the surface:

- `minimax_generate_music(req: MusicRequest) -> String` — standard generation
  via `music::generate`, fixed model `music-2.6`, hardcoded audio settings.
  Returns an immediate `audio_url` from upstream today, or a `task_id` (see
  [§ Async task-id branch](#async-task-id-branch)).
- `minimax_generate_lyrics(theme) -> String` — wraps `POST /v1/lyrics_generation`
  with `mode: "write_full_song"`.
- `music_cover(project_id, reference_audio_path, prompt, lyrics?) -> Asset` —
  the two-step cover re-style flow packaged end-to-end into a persisted
  `audio-music` asset via the immediate-URL branch.

There is **no backend music poller** today. The only background pollers in
the codebase are `spawn_video_poll` and the speech long-form path in
`src-tauri/src/project/orchestrator.rs`. `poll_music_task` exists as a
library function in `src-tauri/src/project/music_cover.rs` but has **zero
call sites** in the repo, and `run_cover` explicitly errors when MiniMax
returns a `task_id` instead of an `audio_url`.

### Standard generation — `minimax_generate_music`

The frontend's `MusicRequest` is the minimal trio a director can set:

```ts
// src/lib/tauri.ts
export interface MusicRequest {
  prompt: string;
  lyrics?: string;
  instrumental?: boolean;
}
```

`generateMusic(req)` invokes `minimax_generate_music`, which is a thin
pass-through to `music::generate` (`src-tauri/src/minimax/music.rs`):

```rust
#[tauri::command]
pub async fn minimax_generate_music(
    req: music::MusicRequest,
    state: State<'_, AppState>,
    app: AppHandle,
) -> Result<String, MiniMaxError> {
    let key = state.require_key()?;
    let out = music::generate(&state.http, &key, req).await?;
    emit_remains(&state, &app).await;
    Ok(out)
}
```

The body POSTed to `/v1/music_generation` is hardcoded:

```rust
let mut payload = json!({
    "model": "music-2.6",
    "prompt": req.prompt,
    "output_format": "url",
    "audio_setting": { "sample_rate": 44100, "bitrate": 256000, "format": "mp3" }
});
if let Some(lyrics) = &req.lyrics { payload["lyrics"] = json!(lyrics); }
if let Some(inst)  = req.instrumental { payload["is_instrumental"] = json!(inst); }
```

Four things to note about the implemented path:

1. **Model is fixed to `music-2.6`.** The 2.5 / 2.0 variants are upstream-
   available but not selectable.
2. **`lyrics_optimizer` is not sent.** Lyrics must be supplied in `req.lyrics`
   (with `is_instrumental` left `false`), or be drafted first via
   `generateLyrics()`.
3. **`audio_setting` and `output_format` are hardcoded.** 44.1 kHz / 256 kbps
   / `mp3` / `url` are the only container and return shape Lumio persists.
   No user toggle.
4. **No backend spawn, no event emission.** The command is a synchronous
   pass-through — it returns the API's string and forgets it. Any state
   that needs to live beyond the response is the frontend's responsibility.

### Dual response and what each branch does today

`music_generation` is asynchronous: MiniMax returns one of two shapes in the
same envelope:

```jsonc
{
  "data":        { "audio_url": "https://…" },   // immediate-return case
  "task_id":     "…",                             // async case
  "base_resp":   { "status_code": 0, "status_msg": "success" }
}
```

`music::generate` collapses them into a single `Result<String, _>` via:

```rust
resp.data.and_then(|d| d.audio_url).or(resp.task_id).unwrap_or_default()
```

— so the command always returns *some* string. The frontend orchestrator in
`src/lib/audio.ts` handles the immediate-URL branch end to end:

```ts
// src/lib/audio.ts
export async function generateMusicAsset(
  projectId: string,
  prompt: string,
  opts: MusicGenOptions = {},
): Promise<Asset> {
  const url = await generateMusic({
    prompt,
    lyrics: opts.lyrics,
    instrumental: opts.instrumental,
  });
  return saveAssetFromUrl({
    projectId,
    url,
    kind: "audio-music",
    source: { endpoint: "/v1/music_generation", model: "music-2.6", prompt },
  });
}
```

`saveAssetFromUrl` expects a hosted `http`/`https` URL. It downloads the
bytes and writes them under `$APPDATA/lumio/<project>/assets/`. The track
lands as a real `audio-music` Asset whose `path` is a stable local file path
the timeline can read.

If MiniMax returns a `task_id` instead, `music::generate` hands that string
back unchanged and `saveAssetFromUrl` receives it as a bogus URL. There is
no orchestrator spawn and no event stream for music today — that branch is
an acknowledged open gap. See
[§ Async task-id branch](#async-task-id-branch) for the honest picture.

### Lyrics — `minimax_generate_lyrics`

A fixed-mode wrapper around `POST /v1/lyrics_generation`:

```rust
#[tauri::command]
pub async fn minimax_generate_lyrics(
    theme: String,
    state: State<'_, AppState>,
) -> Result<String, MiniMaxError> {
    let key = state.require_key()?;
    music::lyrics(&state.http, &key, theme).await
}
```

The body sent upstream is:

```rust
let payload = json!({ "mode": "write_full_song", "prompt": theme });
```

It returns the raw lyrics body as text. Upstream usually answers with
`[Verse] … [Chorus] … [Bridge] …` markers; the frontend passes the text
verbatim into `generateMusic({ prompt, lyrics })`. The `editing` mode is
available upstream but not surfaced.

The user-facing flow (`src/routes/music.tsx`) wires `generateLyrics` to the
generate form:

```ts
async function draftLyrics() {
  const theme = prompt.trim() || current!.scenario.slice(0, 200) || "a film";
  const text = await invokeGenerateLyrics(theme);   // /v1/lyrics_generation
  setLyrics(text);                                 // fills the lyrics textarea
  setUseLyrics(true);                              // toggles the "use" checkbox
}
```

The director's theme defaults to whatever is in the prompt textarea, falling
back to the first 200 chars of the project scenario, and finally a literal
`"a film"`.

## Cover re-style — `music_cover`

Cover mode re-renders an existing track in a new style, using the same
melody/structure/lyrics as a starting point. Lumio wraps it as a single
`music_cover(project_id, reference_audio_path, prompt, lyrics?)` command
(`src-tauri/src/commands.rs`) that lands as a persisted `audio-music` Asset:

```rust
#[tauri::command]
pub async fn music_cover(
    project_id: String,
    reference_audio_path: String,
    prompt: String,
    lyrics: Option<String>,
    state: State<'_, AppState>,
    app: AppHandle,
) -> Result<Asset, ProjectError> {
    let key = state.require_key().map_err(|e| ProjectError::Other(format!("{e}")))?;
    let path = std::path::PathBuf::from(&reference_audio_path);
    let url = crate::project::music_cover::upload_reference(&state.http, &key, &path)
        .await
        .map_err(|e| ProjectError::Other(format!("music cover reference upload: {e}")))?;
    crate::project::music_cover::run_cover(
        &app, &state.http, &key, &project_id, &url, &prompt, lyrics.as_deref(),
    ).await
}
```

The reference audio is a **local file path** of an already-existing music
asset. `upload_reference` POSTs it via `files::upload` (purpose
`music_cover_reference`) and calls `files::retrieve` to obtain a public URL
before any `/v1/music_*` traffic.

### Two-step flow (default)

The billable cover call is the second step of a two-step API:

1. **`POST /v1/music_cover_preprocess`** — free of quota cost.
   `music_cover::preprocess` POSTs `{ "reference_music": "<public url>" }`
   and returns a bag of structured features:

   ```jsonc
   {
     "cover_feature_id":   "…",                 // required for step 2
     "lyrics":             "…",                 // structured Verse/Chorus/Bridge
     "structure_result":   ["intro","verse","chorus","bridge","outro"],
     "audio_duration":     187.42,              // seconds
     "base_resp":          { "status_code": 0 }
   }
   ```

   The returned `cover_feature_id` is valid for **24 hours**, so the
   director can preview lyrics/structure for free and re-render cheaply
   before committing. `preprocess` rejects an empty `cover_feature_id`
   explicitly.

2. **`POST /v1/music_generation`** with `model: "music-cover"` — billable.
   `music_cover::generate_cover` issues:

   ```jsonc
   {
     "model":            "music-cover",
     "cover_feature_id": "…",
     "prompt":           "<new style>",
     "output_format":    "url",
     "audio_setting":    { "sample_rate": 44100, "bitrate": 256000, "format": "mp3" }
   }
   ```

   Optional `lyrics` are appended when supplied. The body is the same endpoint
   and the same hardcoded audio settings as standard generation — only the
   model id flips.

The convenience wrapper `run_cover` chains preprocess → cover → asset
persistence (`save_from_url` with `AssetKind::AudioMusic`,
`AssetSource { endpoint: "/v1/music_generation", model: "music-cover",
file_id: <cover_feature_id>, prompt, task_id: None }`).

### One-step flow

A second cover mode exists upstream that skips preprocess by sending
`reference_music` directly in the billable body:

```jsonc
{
  "model":          "music-cover",
  "reference_music": "<public audio url>",
  "prompt":         "…",
  "output_format":  "url",
  "audio_setting":  { "sample_rate": 44100, "bitrate": 256000, format: "mp3" }
}
```

`run_cover` does not currently exercise this branch — Lumio exposes the
two-step flow because preprocess + 24h feature lifetime is essentially free
and lets the director inspect structure before paying.

### Cover response handling

`generate_cover` deserialises into the same `CoverGenResp` envelope
(`{ data: { audio_url }? , task_id?, base_resp }`). `run_cover` keeps only
the immediate-URL branch: it forwards the URL to `save_from_url`, downloads
the bytes, writes them under `$APPDATA/lumio/<project>/assets/`, and returns
the persisted Asset.

The `task_id` branch errors out today. Specifically `run_cover` (line ~164
of `music_cover.rs`) does:

```rust
let url = gen.data.as_ref().and_then(|d| d.audio_url.clone())
    .or(gen.task_id)
    .ok_or_else(|| ProjectError::Other("music cover returned no url or task id".into()))?;
if url.starts_with("http") {
    save_from_url(...).await
} else {
    Err(ProjectError::Other(format!(
        "music cover returned task_id `{url}`; async poller not yet wired"
    )))
}
```

— so any cover call whose second response carries only a `task_id` surfaces
as a `ProjectError` rather than persisting. There is no automatic recovery;
the user sees the failure string.

### UI shape (`src/routes/music.tsx`)

The Music page renders two cards plus a track list:

```mermaid
flowchart LR
  subgraph Generate card
    P[prompt textarea] --> D[Draft Lyrics button]
    D -->|invokeGenerateLyrics| L[lyrics textarea<br/>+ 'use lyrics' checkbox]
    L --> INV[instrumental checkbox]
    P --> G[Generate button]
    L --> G
    INV --> G
    G --> A1[audio-music asset<br/>via generateMusicAsset]
  end
  subgraph Cover card
    REF[reference selector<br/>(existing audio-music assets)] --> C[Cover button]
    CP[cover prompt textarea] --> C
    L --> C
    C --> A2[audio-music asset<br/>via musicCover]
  end
  A1 --> LIST[track list]
  A2 --> LIST
```

The Draft Lyrics action calls `invokeGenerateLyrics(theme)`, fills the
lyrics textarea with the result, and auto-toggles the "use these lyrics"
checkbox. The Generate action invokes `generateMusicAsset` (which
fans out to `minimax_generate_music` and `saveAssetFromUrl`). The Cover
form's reference selector lists every existing `audio-music` asset (their
creation timestamp is rendered, since tracks have no display label);
the `cover-prompt` textarea takes the new style hint; submit hands
`{ reference path, prompt, lyrics? }` to `musicCover`, which uploads the
local reference, runs the two-step flow, and returns a new persisted Asset.

The track list at the bottom renders one Card per `audio-music` asset in
the project, with `<audio controls>` sourced from `convertFileSrc(path)` so
it reads the persisted local file.

## Async task-id branch

MiniMax's docs that Lumio consumes do not include a dedicated
`/v1/query/music_generation` route. The repo nonetheless carries a poller
as a free function:

```rust
// src-tauri/src/project/music_cover.rs
// Long-form / task-id music poller. By analogy with the video flow we
// long-poll GET /v1/query/music_generation?task_id=<id> every ~10s for up
// to timeout_ms; the resolved payload, when present, is expected to be the
// same shape as the immediate-response envelope ({ data: { audio_url } }).
pub async fn poll_music_task(
    http: &Client,
    key: &str,
    task_id: &str,
    timeout_ms: u64,
) -> Result<String, MiniMaxError>
```

This function has **zero call sites** in the project (verified repo-wide
under `src-tauri/` and `src/`). It is dead code: present, compiles, but
nothing invokes it. The orchestrator (`src-tauri/src/project/orchestrator.rs`)
only spawns video and speech pollers; there is no music spawn.

The honest, current behaviour for the `task_id` branch:

- **`minimax_generate_music`** returns the `task_id` string through
  `generateMusicAsset → saveAssetFromUrl`, which treats it as a bad URL and
  fails to persist. The frontend surfaces the resulting download error.
- **`music_cover`** errors explicitly with `"music cover returned task_id
  …; async poller not yet wired"`. No asset is written.

The recommended integration path forward — analogous to
`minimax_track_video_task` and the `minimax://video-task` event stream
emitted by `orchestrator::spawn_video_poll` — is:

1. Confirm `/v1/query/music_generation` (or equivalent) against the MiniMax
   reference docs — including response envelope shape.
2. Spawn a music poller from `minimax_generate_music` when the response is
   a `task_id`, modelled on `spawn_video_poll`, emitting
   `minimax://music-task` events.
3. On terminal success, download the resolved URL via `save_from_url` (same
   pattern `run_cover` already uses for the immediate-URL branch).

That integration is not present today and `poll_music_task` should not be
described as if it were.

## Endpoint reference (in-shape)

### `POST /v1/music_generation`

Body fields accepted upstream (only the ones marked **wired** flow through
`music::generate` or `music_cover::generate_cover` today):

| Field              | Type   | Wired | Notes                                                                |
| ------------------ | ------ | :---: | -------------------------------------------------------------------- |
| `model`            | string | yes   | `music-2.6` for generation; `music-cover` for cover.                  |
| `prompt`           | string | yes   | Free-text style/mood/scenario.                                       |
| `lyrics`           | string | yes   | Optional. Plain text or `[Verse] [Chorus]`-structured text.          |
| `is_instrumental`  | bool   | yes   | Mapped from FE `instrumental`. Omitted if `None`.                    |
| `audio_setting`    | object | yes   | Hardcoded `{ sample_rate:44100, bitrate:256000, format:"mp3" }`.     |
| `output_format`    | string | yes   | Hardcoded `"url"`. `hex` and `base64` are upstream-available.        |
| `reference_music`  | string | cover | One-step cover mode. Public URL of the reference clip.               |
| `cover_feature_id` | string | cover | Two-step cover mode. Output of `music_cover_preprocess`.            |
| `lyrics_optimizer` | bool   |  —    | Asks MiniMax to draft lyrics when `lyrics` is omitted. Not sent.    |

Response shape (`MusicResp` / `CoverGenResp`):

```jsonc
{
  "data":   { "audio_url": "https://…" },   // immediate-return case
  "task_id":"…",                            // async case — same envelope
  "base_resp": { "status_code": 0, "status_msg": "success" }
}
```

### `POST /v1/lyrics_generation`

| Field   | Type   | Wired | Notes                                                                              |
| ------- | ------ | :---: | ---------------------------------------------------------------------------------- |
| `mode`  | string | yes   | Always `write_full_song` today. `editing` is upstream-available.                   |
| `prompt`| string | yes   | Theme description. Optional `lyrics` field for `editing` mode is not surfaced.    |

The response is a plain lyrics body (no structured `data` wrapper in MiniMax
docs), usually `[Verse] … [Chorus] … [Bridge] …`. The frontend passes it
verbatim to `generateMusic`.

### `POST /v1/music_cover_preprocess`

Returns a structured-features bag (full shape in
[§ Cover re-style](#cover-re-style--music_cover)). Calling this endpoint is
**free of quota cost**, and the returned `cover_feature_id` is valid for
**24 hours**.

### `GET /v1/query/music_generation` (assumed shape)

Used only by `poll_music_task`, which has no current callers. By analogy
with the video flow, the poller would `GET /v1/query/music_generation?
task_id=<id>` every ~10 s, expecting a `{ data: { audio_url } }`-shaped
envelope. Both the route and the response shape need confirmation against
the MiniMax reference before this becomes a real path.

## Scoring workflow (production design)

The shipped `MusicRequest` is intentionally a triangle — `prompt`, `lyrics`,
`instrumental` — but a director thinks in terms of a workflow:

1. **Derive the mood prompt from the screenplay.**
   The screenplay already encodes per-scene mood (location, time-of-day, shot
   description in `Scene`/`Shot`). The Phase 2 expansion prompt
   ([06 — Prompt Engineering](06-prompt-engineering.md)) can be instructed to
   emit a `musicHint` per scene (e.g. "noir 1960s pizzicato, minor key, ~92
   BPM"). The score UI chains that hint into `MusicRequest.prompt`.
2. **Decide vocal vs. instrumental, per-clip.**
   Theme songs, opening/closing credits, and any scene that contains sung
   lyrics use a vocal generation. Underscores under dialogue are always
   instrumental — see placement / ducking below.
3. **Optionally auto-draft lyrics.**
   First call `generateLyrics(theme)` to produce structured
   `Verse / Chorus / Bridge` text, then feed it to
   `generateMusic({ prompt, lyrics: <structured>, instrumental: false })`.
4. **Tempo as a soft signal.**
   `music-2.6` has no dedicated `bpm` / `tempo` field; encode BPM inside the
   `prompt` ("~92 BPM", "andante 76 BPM") plus style hints ("pizzicato
   strings", "4-on-the-floor kick"). The screenplay's per-shot pacing drives
   this — quiet contemplative scenes bias slower; chase scenes bias faster
   with percussion.
5. **Per-scene covers for re-style.**
   When the director wants the same theme song to feel different across two
   scenes (an upbeat montage vs. a reflective reprise), use **cover mode**
   against the first generated track. Two-step is preferred: preprocess once
   (free, 24 h feature lifetime), then re-render with the desired `prompt`
   style and edited `lyrics`. The Cover card in `src/routes/music.tsx` is
   the entry point — pick the reference track from the dropdown, type the
   new style, submit. (Cover only succeeds today if MiniMax returns the
   immediate `audio_url`; see [§ Async task-id branch](#async-task-id-branch).)

```mermaid
flowchart LR
  subgraph Per-scene recipe
    SP[Screenplay Scene<br/>mood + tempo] --> MP[mood prompt]
    MP --> DECIDE{Instrumental?}
    DECIDE -->|yes| GEN_INS[generateMusic prompt, instrumental=true]
    DECIDE -->|no| LYRICS_OPT[Editor types lyrics]
    SP --> LYRICS_AUTO[auto-lyrics<br/>generateLyrics theme]
    LYRICS_AUTO --> GEN_VOC[generateMusic prompt, lyrics]
    LYRICS_OPT --> GEN_VOC
    GEN_INS --> A1[Audio asset]
    GEN_VOC  --> A2[Audio asset]
  end
  subgraph Cover re-style
    A2 --> UP[files::upload + retrieve<br/>→ public URL]
    UP --> PP[music_cover_preprocess]
    PP --> CFID[cover_feature_id<br/>+ structure + lyrics]
    CFID --> CC[music-cover<br/>with new prompt / lyrics]
    CC --> AUDIO[audio_url<br/>or task_id → error]
    AUDIO --> S[save_from_url]
    S --> A3[Covered audio asset]
  end
```

## Placement on the timeline + ducking

Music lives on the dedicated **music track** of the multi-track timeline;
dialogue lives on the **dialogue track**. Render-time ducking under dialogue
is documented in [11 — Timeline & Rendering](11-timeline-and-rendering.md);
the rule of thumb is:

- Instrumental underscores on the music track are ducked (typically −12 to
  −18 dB) by the FFmpeg `sidechaincompress` filter whenever a line on the
  dialogue track is active, so spoken words remain intelligible.
- Vocal theme songs, opening/closing credits, and any non-dialogue scene are
  placed at full level. They do not need ducking because there is nothing
  competing with them on the dialogue track.
- The director can disable ducking per-segment in the timeline (see doc 11).

The render pipeline (Phase 8 in [05 — Movie Pipeline](05-movie-pipeline.md))
runs the bundled FFmpeg sidecar through `tauri-plugin-shell`; the music mix
and sidechain compression are part of the same filtergraph that concatenates
clips, applies transitions, and burns subtitles from speech timestamps.

## Error handling and quota

`music::generate`, `music::lyrics`, and `music_cover::*` propagate whatever
`MiniMaxError` shape the call raises:

- `NoApiKey` → no key configured in secrets.toml (UI surfaces "Set API key").
- `Http(_)` → network failure (timeout, DNS, TLS).
- `Api { code, message }` → non-zero `base_resp.status_code`. Common codes:
  - 1002 rate limit → back off and retry (see [03 — API Reference —
    Error Codes](03-minimax-api-reference.md#error-codes)).
  - 1008 insufficient balance → prompt top-up.
  - 1026 / 1027 sensitive content → revise prompt.
  - 2056 usage limit → wait for the 5 h / weekly window.

The cover preprocess path surfaces an explicit `MiniMaxError::Other`
when MiniMax returns an empty `cover_feature_id`. `run_cover` returns a
`ProjectError` for the `task_id` branch saying the async poller is not yet
wired (see [§ Async task-id branch](#async-task-id-branch)).

There is currently **no dedicated quota metric for music on the
Token-Plan header badge**. Music usage is folded into the local-usage
estimator (see [12 — Billing & Usage](12-billing-and-usage.md)) once the
`usage` block can be extracted per call.

## Open gaps

1. **Music task-id branch (standard generation).** Wire a backend poller
   for `task_id` returned by `music::generate`, modelling on
   `spawn_video_poll` / `minimax_track_video_task` and the
   `minimax://video-task` event stream. Confirm `/v1/query/music_generation`
   against the MiniMax reference first; `poll_music_task` is the obvious
   skeleton to reuse but should not be marked done until verification.
2. **Music task-id branch (cover).** Replace the explicit `"async poller
   not yet wired"` error in `run_cover` with the same backend poll/asset
   persistence path. Until then, cover succeeds only when MiniMax returns
   the immediate `audio_url`.
3. **Lyrics editing mode and `lyrics_optimizer`.** Upstream supports both;
   Lumio only sends `mode: "write_full_song"` and never asks MiniMax to
   draft lyrics when `lyrics` is omitted.
4. **Model selection.** Director cannot pick `music-2.5` / `music-2.0`;
   `music-2.6` is hardcoded. Worth exposing once a price/style delta is
   documented.
5. **Output format toggle.** Body hardcodes `output_format: "url"`; `hex`
   / `base64` would be useful for offline generation and tests.

## See also

- [02 — Integration Boundary](02-integration-boundary.md) — why music (and
  every MiniMax call) lives in Rust, not the webview.
- [03 — MiniMax API Reference — Music Generation](03-minimax-api-reference.md#music-generation)
  — upstream parameter table this doc elaborates on.
- [05 — Movie Pipeline — Phase 6](05-movie-pipeline.md#phase-6--score--sfx-music-26)
  — what phase 6 expects from this module.
- [06 — Prompt Engineering](06-prompt-engineering.md) — where the mood prompt
  string is actually produced from screenplay intent.
- [11 — Timeline & Rendering](11-timeline-and-rendering.md) — music-track
  placement, ducking under dialogue, FFmpeg filtergraph.
- [12 — Billing & Usage](12-billing-and-usage.md) — how music generation is
  counted toward the Token Plan header badge.
