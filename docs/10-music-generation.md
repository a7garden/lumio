# 10 — Music Generation

> How Lumio produces music: the MiniMax `music-2.6` endpoint, lyrics drafting,
> cover re-styling, and how the score lands on the timeline alongside dialogue.
> The page distinguishes **what Lumio wires up today** from **upstream features
> that exist on MiniMax but are not yet exposed in the app**.

Phase 6 of the movie pipeline ([05 — Movie Pipeline](05-movie-pipeline.md#phase-6--score--sfx-music-26))
reads as: project mood + per-scene tempo → optional auto-lyrics → `music-2.6` →
audio asset → placed on the music track with ducking under dialogue. This doc
makes that concrete and grounds every field in the actual request shape sent
from `src-tauri/src/minimax/music.rs`.

## Endpoint summary

| Endpoint                              | Method | What it does                                          |
| ------------------------------------- | ------ | ----------------------------------------------------- |
| `/v1/music_generation`                | POST   | Generate (or cover-style) a piece.                    |
| `/v1/lyrics_generation`               | POST   | Draft structured lyrics from a theme.                 |
| `/v1/music_cover_preprocess`          | POST   | (Cover) extract `cover_feature_id` + structure (free).|

Authorization, content-type, and host overrides follow the standard rules in
[03 — MiniMax API Reference — Connection](03-minimax-api-reference.md#connection)
and [02 — Integration Boundary](02-integration-boundary.md). Lumio never calls
these endpoints from the webview; the `MusicRequest` in `src/lib/tauri.ts` is
forwarded to `minimax_generate_music` in the Rust backend.

## What Lumio wires up today

The shipped path is `minimax_generate_music(req: MusicRequest) -> String`,
where `MusicRequest` is the minimal trio a director can actually set:

```ts
// src/lib/tauri.ts
export interface MusicRequest {
  prompt: string;
  lyrics?: string;
  instrumental?: boolean;
}

export async function generateMusic(req: MusicRequest): Promise<string> {
  /** Returns the local audio asset id. */
  return invoke("minimax_generate_music", { req });
}
```

The Rust command (`src-tauri/src/commands.rs`) is a thin pass-through to
`music::generate` (`src-tauri/src/minimax/music.rs`):

```rust
// hardcoded body sent to POST /v1/music_generation
let mut payload = json!({
    "model": "music-2.6",
    "prompt": req.prompt,
    "output_format": "url",
    "audio_setting": { "sample_rate": 44100, "bitrate": 256000, "format": "mp3" }
});
if let Some(lyrics) = &req.lyrics { payload["lyrics"] = json!(lyrics); }
if let Some(inst)  = req.instrumental { payload["is_instrumental"] = json!(inst); }
```

Three things to note about the implemented path:

1. **Model is fixed to `music-2.6`.** The 2.5 / 2.0 variants are not selectable.
2. **`lyrics_optimizer` is not sent.** Lyrics must be supplied in `req.lyrics`
   (then `is_instrumental` should be left `false`); if `req.lyrics` is `null`
   the only way to get lyrics back is to ask for an instrumental-then-vocal
   cover later, or to call `generateLyrics()` first.
3. **`audio_setting` and `output_format` are hardcoded.** 44.1 kHz / 256 kbps
   / `mp3` is the only container Lumio persists. There is no user toggle.

### What `generate()` actually returns

`music::generate` returns `Result<String, MiniMaxError>`, where the string is
populated by:

```rust
resp.data.and_then(|d| d.audio_url).or(resp.task_id).unwrap_or_default()
```

That is, the function **does not poll, does not download, and does not relocate
into the asset store.** It hands the webview either the upstream `audio_url`
(the immediate-return case) or the `task_id` (the async case). The current
`generateMusic(...)` docstring in `tauri.ts` ("Returns the local audio asset
id.") is aspirational — the orchestration layer that turns either form into a
stable local path is **planned but not implemented** (see
[02 — Integration Boundary](02-integration-boundary.md#asset-resolution)).
For now the webview gets whichever identifier comes back first.

> Status note: a real `mm://audio-asset/<id>` resolution path will require
> either polling the async query endpoint for `task_id` (path to confirm
> against MiniMax docs — by analogy with video it would resemble
> `/v1/query/music_generation?task_id=<id>`, but the exact route and response
> shape are **not** in docs/03 or the current source) or following an
> immediate `audio_url` through `files::retrieve_content` and writing the
> bytes under `$APPDATA/lumio/<project>/assets/`. Neither step exists yet
> for music.

### Lyrics via `generateLyrics`

The companion path `minimax_generate_lyrics(theme)` returns raw text from
`/v1/lyrics_generation` with a fixed `mode: "write_full_song"` payload:

```rust
let payload = json!({ "mode": "write_full_song", "prompt": theme });
```

The frontend (`generateLyrics(theme: string): Promise<string>` in `tauri.ts`)
treats the result as an opaque string and is expected to feed it back into
`generateMusic({ prompt, lyrics })`. The `editing` mode is not exposed.

## Endpoint reference (in-shape)

### `POST /v1/music_generation`

Body fields accepted upstream (only the ones marked **wired** flow through
`music::generate` today):

| Field               | Type     | Wired | Notes                                                                |
| ------------------- | -------- | :---: | -------------------------------------------------------------------- |
| `model`             | string   | yes   | Always `music-2.6`. 2.5 / 2.0 are upstream-available, not selectable.|
| `prompt`            | string   | yes   | Free-text style/mood/scenario. Length limit to confirm against MiniMax docs (the 2000-char figure in docs/03 is for the *video* `prompt`, not music). |
| `lyrics`            | string   | yes   | Optional. Plain text or `[Verse] [Chorus]`-structured text.          |
| `is_instrumental`   | bool     | yes   | Mapped from FE `instrumental`. Defaults to absent if not supplied.   |
| `lyrics_optimizer`  | bool     |  —    | Asks MiniMax to draft lyrics when `lyrics` is omitted. Not sent yet. |
| `audio_setting`     | object   | yes   | Hardcoded `{ sample_rate:44100, bitrate:256000, format:"mp3" }`.     |
| `output_format`     | string   | yes   | Hardcoded `"url"`. `hex` and `base64` are upstream-available.        |
| `reference_music`   | string   |  —    | URL of a clip for one-step cover mode. Not wired.                    |
| `cover_feature_id`  | string   |  —    | From preprocess output; used for two-step cover. Not wired.          |

Response shape (`MusicResp` in `music.rs`):

```jsonc
{
  "data":   { "audio_url": "https://..." },   // immediate-return case
  "task_id": "...",                            // async case — same call, different payload
  "base_resp": { "status_code": 0, "status_msg": "success" }
}
```

Both cases share one envelope. The current code collapses them into a single
optional string; the planner must decide which to trust when building the
asset-resolution stage (download the URL vs. start a poll loop).

### `POST /v1/lyrics_generation`

| Field   | Type   | Wired | Notes                                                                              |
| ------- | ------ | :---: | ---------------------------------------------------------------------------------- |
| `mode`  | string | yes   | Always `write_full_song` today. `editing` is upstream-available.                   |
| `prompt`| string | yes   | Theme description. Optional `lyrics` field for `editing` mode is not surfaced.    |

Response is a plain lyrics body (no structured `data` wrapper in MiniMax docs).
Upstream usually returns `[Verse] … [Chorus] … [Bridge] …` markers; the
frontend passes the text verbatim to `generateMusic`.

### `POST /v1/music_cover_preprocess`

Returns a bag of structured features extracted from a reference clip:

```jsonc
{
  "cover_feature_id": "...",     // required to issue a two-step cover
  "lyrics":          "...",      // structured Verse/Chorus/Bridge text
  "structure_result":["intro","verse","chorus","bridge","outro"],
  "audio_duration":  187.42,     // seconds
  "base_resp":       { "status_code": 0 }
}
```

Calling this endpoint is **free of quota cost**, and the returned
`cover_feature_id` is valid for **24 hours**. Use it to inspect structure +
lyrics before committing the billable `music_generation` cover call.

### `POST /v1/music_generation` — cover modes

| Mode        | Model           | Required fields                                  | Cost      |
| ----------- | --------------- | ------------------------------------------------ | --------- |
| One-step    | `music-cover`   | `reference_music: "<public audio url>"`          | Billable  |
| Two-step    | `music-cover`   | `cover_feature_id` (from preprocess) + `lyrics`  | Billable  |

Cover mode **does not exist in `music::generate`** today — only the `2.6`
family of generation is wired. Surfacing cover requires adding a separate
codepath (likely a new `cover` field on `MusicRequest` that switches the
model and shapes a different body).

## Async nature and asset resolution (today)

Music generation is asynchronous in concept but **synchronous in Lumio's
current code path**. Two points bear repeating because they bite:

```mermaid
flowchart TD
  A[FE: generateMusic req] --> B[invoke minimax_generate_music]
  B --> C[music::generate]
  C --> D{POST /v1/music_generation}
  D -->|data.audio_url present| E[return audio_url as String]
  D -->|task_id only| F[return task_id as String]
  D -->|base_resp non-zero| G[MiniMaxError::Api]
  E -.planned.-> H[download bytes via files::retrieve_content]
  E -.planned.-> I[persist under lumio assets/]
  F -.planned.-> J[Poll async task<br/>(route TBD vs MiniMax docs)]
  J -->|Success| K[resolve to download URL<br/>(shape TBD)]
  J -->|Fail| L[MiniMaxError::Api]
  K -.TBD.-> I
```

Dotted edges are not yet implemented. Until the asset-resolution stage lands,
the string returned to the React layer is opaque: it may be a hosted URL that
expires in ~9 hours, or a task id that is meaningless to the webview. The
correct UX is to plan, build, and verify that stage before exposing
`generateMusic()` in any UI flow beyond "click to generate, listen from
MiniMax" diagnostics.

> Recommended polling pattern once implemented: mirror the planned video flow
> — long-poll every **~10 s** (cf. [03 — API Reference — Rate limits &
> polling](03-minimax-api-reference.md#rate-limits--polling)) and surface
> state over a `minimax://music-task` Tauri event. The exact `task_id` query
> route, response shape (whether it carries `file_id`, `download_url`, or
> another field), and the subsequent retrieval URL are **not** documented in
> docs/03 or the current code — they must be confirmed against the MiniMax
> docs before the resolver is implemented.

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
   This is the only path today that yields a vocal track without the user
   typing the lyrics themselves.
4. **Tempo as a soft signal.**
   `music-2.6` has no dedicated `bpm` / `tempo` field; encode BPM inside the
   `prompt` ("~92 BPM", "andante 76 BPM") plus style hints ("pizzicato
   strings", "4-on-the-floor kick"). The screenplay's per-shot pacing drives
   this — quiet contemplative scenes bias slower; chase scenes bias faster with
   percussion.
5. **Per-scene covers for re-style.**
   When the director wants the same theme song to feel different across two
   scenes (an upbeat montage vs. a reflective reprise), use **cover mode**
   against the first generated track. Two-step is preferred: preprocess once
   (free, 24 h feature lifetime), then re-render with the desired `prompt`
   style and edited `lyrics`.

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
    A2 --> PP[music_cover_preprocess]
    PP --> CFID[cover_feature_id<br/>+ structure + lyrics]
    CFID --> CC[music-cover<br/>with new prompt / lyrics]
    CC --> A3[Covered audio asset]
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

`music::generate` propagates whatever `MiniMaxError` shape the call raises:

- `NoApiKey` → keychain is empty (UI surfaces "Set API key").
- `Http(_)` → network failure (timeout, DNS, TLS).
- `Api { code, message }` → non-zero `base_resp.status_code`. Common codes:
  - 1002 rate limit → back off and retry (see [03 — API Reference —
    Error Codes](03-minimax-api-reference.md#error-codes)).
  - 1008 insufficient balance → prompt top-up.
  - 1026 / 1027 sensitive content → revise prompt; `lyrics_optimizer` could
    trigger this too once it is surfaced.
  - 2056 usage limit → wait for the 5 h / weekly window.

There is currently **no dedicated quota metric for music on the
Token-Plan header badge**. Music usage is folded into the local-usage
estimator (see [12 — Billing & Usage](12-billing-and-usage.md)) once the
asset-resolution stage is in place and the per-call `usage` block can be
extracted.

## Implementation gaps to close (in dependency order)

1. **Async resolution.** Add a poll command (`minimax_poll_music`) or
   auto-poll in `music::generate`, distinguish `audio_url` from `task_id`,
   download via `files::retrieve_content`, and persist under the project
   asset directory. Until this lands, `generateMusic()` returning a String is
   useful for diagnostics only.
2. **Cover mode.** Add a discriminated field on `MusicRequest` (`{ kind:
   "generate" | "cover" }`), wire `reference_music` (one-step) and
   `cover_feature_id` + structured `lyrics` (two-step), and surface a button
   to call `/v1/music_cover_preprocess` first so the director sees structure
   before paying.
3. **Lyrics optimizer + editing mode.** Add a `lyrics_optimizer: bool` and a
   `lyrics_mode: "write_full_song" | "editing"` toggle; once shipped, the UI
   can swap between "let MiniMax draft" and "edit my draft".
4. **Model selection.** Let the director choose `music-2.6` / `music-2.5` /
   `music-2.0`; the latter two are cheaper / different style palettes and
   worth exposing once a price delta is documented.
5. **Output format.** Today the body hardcodes `output_format: "url"`. Allow
   `hex` / `base64` for offline generation, or to avoid the URL expiry window
   in tests.
6. **Per-scene `musicHint` plumbing.** Lifting the screenplay-expansion prompt
   to emit a structured `musicHint` per scene ([06 — Prompt
   Engineering](06-prompt-engineering.md)) will close the gap between
   "director types a free-form mood prompt once" and "every scene auto-scores
   itself".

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
