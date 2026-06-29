# 08 — Video Generation

> How a Lumio `Shot` becomes a `clipAssetId` on disk. Three layers are
> described separately and not conflated: **(A)** the MiniMax async API
> contract, **(B)** the Lumio Rust primitives already wired today
> (`minimax::video::create` / `query`, `minimax::files::retrieve` /
> `retrieve_content`), and **(C)** the pipeline-level orchestration
> (polling loop, parallel fan-out, retry, the `minimax://video-task`
> event) that Phase 4 of the pipeline assumes but the backend has not
> shipped yet.

This doc deliberately distinguishes what *is* implemented in
`src-tauri/src/minimax/video.rs` and `files.rs` from what is *designed*
in Phase 4 of [05 — Movie Pipeline](05-movie-pipeline.md#phase-4--per-shot-video-hailuo).
For raw endpoint shapes and parameter tables the source of truth is
[03 — MiniMax API Reference](03-minimax-api-reference.md#video-generation).

## Layer (A) — MiniMax API contract

The video endpoint is asynchronous: `POST /v1/video_generation` returns a
`task_id`, not the bytes. Reading or polling for the result is a separate
step. Endpoint details are in
[03 § Video Generation](03-minimax-api-reference.md#video-generation);
the bullet-list below only summarises the parts that show up in Lumio's
request shapes.

- **Create:** `POST /v1/video_generation` (Bearer-auth).
- **Poll:** `GET /v1/query/video_generation?task_id=<id>` — ~10 s cadence
  recommended.
- **Retrieve:** `GET /v1/files/retrieve?file_id=<id>` →
  `{ file: { download_url } }`, URL valid ~9 h, then
  `GET /v1/files/retrieve_content?file_id=<id>` for raw bytes.
- **Statuses:** `Preparing` → `Queueing` → `Processing` → `Success` /
  `Fail`. `Success` carries `file_id`, `video_width`, `video_height`.
- **Error codes:** see the [API ref table](03-minimax-api-reference.md#error-codes)
  (e.g. `1027` sensitive output, `1026` sensitive input, `1002` rate limit,
  `1008` insufficient balance, `2056` 5-hour window exceeded).

### Common API params (all modes)

| Param               | Type   | Notes                                                              |
| ------------------- | ------ | ------------------------------------------------------------------ |
| `model`             | string | `MiniMax-Hailuo-2.3`, `MiniMax-Hailuo-02`, `T2V-01-Director`, `T2V-01`, `S2V-01`. |
| `prompt`            | string | ≤ 2000 chars. Hailuo accepts camera `[command]` syntax.            |
| `prompt_optimizer`  | bool   | Default `true`. Set `false` for precision-sensitive prompts.      |
| `fast_pretreatment` | bool   | Hailuo only — trades a sliver of quality for a faster optimisation. |
| `duration`          | int    | `6` or `10`. Admissible pairs are model/resolution-dependent.      |
| `resolution`        | string | `720P`, `768P`, or `1080P`. Admissible pairs are model-dependent.  |
| `callback_url`      | string | Optional webhook — see [Callback URL](#callback-url-api-only).    |

### Mode-specific API payloads

| Mode  | Extra fields                                                | Model           |
| ----- | ----------------------------------------------------------- | --------------- |
| `t2v` | — (model + prompt only)                                      | Hailuo-2.3      |
| `i2v` | `first_frame_image` (URL)                                   | Hailuo-2.3/02   |
| `fl2v`| `first_frame_image` + `last_frame_image` (URLs)             | Hailuo-2.3/02   |
| `s2v` | `subject_reference: [{ type: "character", image: [url] }]`  | **S2V-01** (the API requires it) |

### API resolution × duration matrix

This is the matrix as published in
[03 § Video Generation](03-minimax-api-reference.md#video-generation);
the upstream table treats `720P` only as an allowed resolution value
rather than a row, so the rows below are `768P` and `1080P`.

|              | 6s                                              | 10s          |
| ------------ | ----------------------------------------------- | ------------ |
| **768P**     | ✅ (default). Also at 1080P (see next row).      | ✅ (default) |
| **1080P**    | ✅                                              | — (not supported) |

Because the upstream table is awkward to read, the safe rule today is:

- **6 s clips:** `768P` (default) or `1080P`. Both rows have positive entries
  in the API matrix.
- **10 s clips:** `768P` (default). `1080P` is explicitly not supported.
- **`720P`** is listed by the API as a `resolution` value, but **is not
  enumerated in the matrix** — its 6 s / 10 s status is undocumented in the
  sources Lumio grounds against. Treat it as not validated by this doc; if
  the app needs it, verify against the live API docs before enabling.

The earlier sentence in the section that suggested `720P` may be usable
without naming the durations has been removed. Do **not** build a UI
validation table off `720P` based on this file.

### Camera `[command]` syntax (Hailuo)

Hailuo interprets bracketed verbs as camera moves. The model supports 15
commands (one per row of the table below).

| #   | Command           | Family         |
| --- | ----------------- | -------------- |
| 1   | `[Truck left]`    | Truck          |
| 2   | `[Truck right]`   | Truck          |
| 3   | `[Pan left]`      | Pan            |
| 4   | `[Pan right]`     | Pan            |
| 5   | `[Push in]`       | Dolly / push   |
| 6   | `[Pull out]`      | Dolly / pull   |
| 7   | `[Pedestal up]`   | Pedestal       |
| 8   | `[Pedestal down]` | Pedestal       |
| 9   | `[Tilt up]`       | Tilt           |
| 10  | `[Tilt down]`     | Tilt           |
| 11  | `[Zoom in]`       | Zoom           |
| 12  | `[Zoom out]`      | Zoom           |
| 13  | `[Shake]`         | Handheld       |
| 14  | `[Tracking shot]` | Tracking       |
| 15  | `[Static shot]`   | Static         |

#### Combining rules

- Combine up to ~3 commands **inside one pair of brackets** to describe a
  compound move, e.g. `[Push in, Tilt up]`. Beyond 3 the model starts
  dropping late commands.
- Sequence multiple beats with "then", e.g.
  `[Static shot] then [Push in] then [Pan right]`.
- `T2V-01-Director` and `T2V-01` do not support the bracket syntax; for
  those models, describe the camera in prose.

## Layer (B) — Lumio Rust primitives (implemented)

These are the backend functions that *already exist in code*. Anything not
listed here belongs to layer (C).

### `VideoRequest` / `VideoGenerateRequest` (the Lumio dispatch contract)

`src-tauri/src/minimax/video.rs` defines `VideoRequest` (Rust, camelCase
over the wire) and `src/lib/tauri.ts` mirrors it as `VideoGenerateRequest`:

```ts
export type VideoMode = "t2v" | "i2v" | "fl2v" | "s2v";

export interface VideoGenerateRequest {
  mode: VideoMode;
  model: string;
  prompt: string;
  duration?: 6 | 10;
  resolution?: "720P" | "768P" | "1080P";
  /** i2v first frame. */
  firstFrameAssetId?: string;
  /** fl2v last frame. */
  lastFrameAssetId?: string;
  /** s2v subject reference. */
  subjectReferenceAssetId?: string;
  promptOptimizer?: boolean;
}
```

`mode` itself is **not a wire field**. `minimax::video::build_payload`
([video.rs:60-99](../../src-tauri/src/minimax/video.rs)) never serialises
`mode` to JSON; the API distinguishes requests by model + which image
fields are present, and the Rust layer encodes `s2v` as
`subject_reference` + `model: "S2V-01"` (overriding whatever the caller
passed). In Lumio, `mode` is a **dispatch concept**: it picks which image
field goes onto the payload and, for `s2v`, which model wins.

#### What's *not* in the Lumio request type

- `fast_pretreatment` and `callback_url` exist on the MiniMax API spec
  but are **not** fields of `VideoGenerateRequest` yet. They are API
  layer (A) only; the current Rust request type does not forward them.
  If/when they are wired, they belong on `VideoRequest` /
  `VideoGenerateRequest`, not retroactively on this doc.

### `minimax::video::create` — `POST /v1/video_generation`

Tauri command: `minimax_generate_video`
(`src-tauri/src/commands.rs:80-87`). Returns the `task_id` string, which
the caller stores on `Shot.taskId`.

```mermaid
sequenceDiagram
    autonumber
    actor UX as Shot panel (webview)
    participant Cmd as commands::minimax_generate_video
    participant Vid as minimax::video::create / build_payload
    participant Net as api.minimax.io
    participant FS as Local assets/vid

    UX->>Cmd: invoke minimax_generate_video { req }
    Cmd->>Vid: build_payload(&VideoRequest)
    Note over Vid: mode is Lumio-only;<br/>wire payload uses model + image fields.<br/>s2v forces model = "S2V-01".
    Vid->>Net: POST /v1/video_generation (Bearer)
    Net-->>Vid: { task_id, base_resp }
    Vid-->>Cmd: task_id (on base_resp.status_code == 0)
    Cmd-->>UX: task_id

    Note over UX,FS: === Layers (C) below this line are NOT in code yet ===

    loop every ~10s (orchestration, design)
        UX->>Cmd: invoke minimax_video_task { taskId }
        Cmd->>Net: GET /v1/query/video_generation?task_id=...
        Net-->>Cmd: status: Preparing / Queueing / Processing
        Cmd-->>UX: VideoTask { status }
    end

    Net-->>Cmd: status: Success, file_id
    Cmd->>Net: GET /v1/files/retrieve?file_id=...
    Net-->>Cmd: { file: { download_url } } (~9h TTL)
    Cmd->>Net: GET <download_url> (bytes, via retrieve_content)
    Cmd->>FS: persist assets/vid/<assetId>.mp4 (immutable Asset)
    Cmd-->>UX: minimax://video-task { status: "Success", assetId }
    UX->>UX: Shot.clipAssetId = assetId, Shot.status = "ready"
```

### `minimax::video::query` — `GET /v1/query/video_generation`

Tauri command: `minimax_video_task`
(`src-tauri/src/commands.rs:89-96`). Today this is a **one-shot read**:
the webview calls it, gets the current `VideoTask`, repeat. There is no
sleep loop, no in-process background task, no event emission from this
function.

What `query()` actually returns to the webview ([video.rs:121-152](../../src-tauri/src/minimax/video.rs)):

```ts
export interface VideoTask {
  taskId: string;
  status: "Preparing" | "Queueing" | "Processing" | "Success" | "Fail";
  assetId?: string;       // populated only on Success, from file_id
  errorMessage?: string;  // populated only on Fail
}
```

A few things to be honest about in the current implementation:

- `base_resp` is read but **silently discarded** via `.ok_or_error().ok()`
  — non-zero API status codes from a poll do **not** surface as
  `MiniMaxError`. The frontend only sees `status: "Fail"` plus a literal
  `errorMessage: "Video generation failed"`. Codes like `1027` (sensitive
  output) exist at the API layer (A) but are not currently propagated
  through this status path.
- There is no `videoWidth` / `videoHeight` field on `VideoTask`; only the
  API response carries them, and the current `QueryResp` decode does not
  forward them to the webview.

### `minimax::files::retrieve` and `retrieve_content`

`POST /v1/files/retrieve?file_id=<id>` and
`GET /v1/files/retrieve_content?file_id=<id>`. They resolve the
`download_url` and download the raw video bytes respectively
(`src-tauri/src/minimax/files.rs`). Layer (C) below is what wires these
into a pipeline that listens for `Success`.

### Status → UX status mapping

The five API statuses map cleanly onto the four-state `Shot.status`
enum from the data model ([04 — Data Model](04-data-model.md#screenplay--scene--shot)):

| API status   | `Shot.status` |
| ------------ | ------------- |
| `Preparing`  | `generating`  |
| `Queueing`   | `queued`      |
| `Processing` | `generating`  |
| `Success`    | `ready`       |
| `Fail`       | `failed`      |

## Layer (C) — pipeline orchestration (designed, not yet wired)

This section describes what Phase 4 of [05 — Movie Pipeline](05-movie-pipeline.md#phase-4--per-shot-video-hailuo)
*assumes* happens. None of it is in `video.rs` or `commands.rs` today.
Treat it as the contract the orchestration layer will eventually
implement, not as a description of running code.

### Async 3-step choreography

1. **Create** — frontend `invoke("minimax_generate_video", { req })`
   returns a `task_id`. Frontend stores `Shot.taskId`, sets
   `Shot.status = "queued"`.
2. **Poll** — a backend background task polls
   `GET /v1/query/video_generation?task_id=<id>` approximately every
   `~10` seconds and re-emits the result as a `minimax://video-task`
   event on the webview. The webview subscribes once with
   `onVideoTaskChanged(cb)` (`src/lib/tauri.ts:153-155`).
3. **Retrieve** — on `Success`, the backend calls
   `minimax::files::retrieve` to get a `download_url`, then
   `minimax::files::retrieve_content` for bytes, writes
   `assets/vid/<assetId>.mp4` as an immutable `Asset`, then emits a final
   `minimax://video-task` with `assetId` set. The frontend updates
   `Shot.clipAssetId` and `Shot.status = "ready"`.

The `callback_url` pathway (see
[03 § Rate limits &amp; polling](03-minimax-api-reference.md#rate-limits--polling))
is a documented alternative to step 2 — MiniMax POSTs status updates to a
caller-supplied URL — but is *not* the implementation Lumio uses today.

### Parallel shot generation

The design is per-shot fan-out: each `Shot` issues its own
`POST /v1/video_generation`, and a fleet of background poll tasks runs in
parallel — one per active `task_id`. Concrete fan-out ceilings, retry
queues, and backoff values are not specified in code yet; the
orchestration layer has not landed. The API layer only constrains us to
the rate-limit error codes (`1002`, `2056`), which any future orchestrator
must handle.

### Progress via `minimax://video-task` events

The event channel name and payload type are declared in the frontend
type layer (`src/lib/tauri.ts:153-155`):

```ts
listen<VideoTask>("minimax://video-task", (e) => cb(e.payload));
```

The Rust side has **no `.emit("minimax://video-task", …)`** call today;
`grep -n emit src-tauri/src/minimax` returns nothing. Until the
orchestrator lands, the only way for the webview to see intermediate
statuses is to invoke `minimax_video_task(taskId)` on a frontend-driven
timer.

### Per-shot regenerate / retry (pipeline design)

This is the Phase 4 *iteration* story
([05 § Iteration model](05-movie-pipeline.md#iteration-model)):

- **Per-shot regenerate:** edit `Shot.prompt`, `Shot.cameraCommands`,
  or the reference image, re-issue `minimax_generate_video`, get a new
  `task_id`. The previous `clipAssetId` stays attached until the new
  `Asset` arrives so the timeline keeps playing; on `Success` the new
  asset replaces it; on `Fail` the previous asset is preserved.
- **Re-cast a character:** change `Character.subjectRefAssetId` once,
  fan out across every `s2v` shot that references it (Phase 3 → Phase 4
  re-run together).
- **API-level error handling design:** `1026` input sensitive, `1027`
  output sensitive → surface the message and suggest prompt revision;
  `1002` rate limit / `2056` 5-hour window → backoff and retry; `1008`
  insufficient balance → top-up banner without auto-retry; `2013`
  invalid params → re-validate duration × resolution matrix and image
  fields before re-issuing.

Whether all of those wire through *this* status path or a separate
orchestrator-level error sink is an open design choice; the current
`query()` implementation only distinguishes `Success` vs `Fail` and does
not surface the underlying `base_resp.status_code` to the webview.

### Callback URL (API only)

`callback_url` is part of the MiniMax API contract (layer A) but is not a
field on `VideoRequest` today. Its semantics, per the API ref, are:

- POSTed with `{ event, task_id, ... }` as the task progresses.
- The endpoint must echo a `challenge` field on first contact, then
  receive `task.start` / `task.success` / `task.fail` updates.

Lumio does not currently consume this pathway; in-process polling is the
only mechanism in code. If a future feature wants push-style updates
across app restarts, `callback_url` is the right tool, but the field
must first be added to the Rust request type and forwarded into the JSON
payload that `build_payload` constructs.

## S2V subject-reference image constraints

S2V is the strictest mode about its image. These constraints come from
the API ref (`03-minimax-api-reference.md`):

| Constraint       | Required                                  |
| ---------------- | ----------------------------------------- |
| Format           | `image/jpeg`, `image/png`, `image/webp`   |
| Max size         | **< 20 MB**                               |
| Min shorter side | **> 300 px**                              |
| Aspect ratio     | **between 2:5 and 5:2** (inclusive)       |
| Subjects         | **Exactly one** character in frame        |

The right place to enforce these is **before** issuing the `s2v`
request — i.e. during Phase 3 look-dev where `Character.subjectRefAssetId`
is generated. If a manually-uploaded face reference arrives later, the
same checks must run again, because the API itself rejects badly-formed
inputs with content-class errors (`1026`-family) rather than validating
the file shape.

## See also

- [03 — MiniMax API Reference](03-minimax-api-reference.md#video-generation) — full
  endpoint tables, the resolution/duration matrix, and the API error-code
  table
- [04 — Data Model](04-data-model.md#screenplay--scene--shot) — `Shot`,
  `Asset`, and the immutability invariants that make per-shot regen safe
- [05 — Movie Pipeline](05-movie-pipeline.md#phase-4--per-shot-video-hailuo) — the
  Phase 4 orchestration contract this doc layers on top of
- [02 — Integration Boundary](02-integration-boundary.md#the-command-surface) —
  the `minimax_generate_video` / `minimax_video_task` commands and the
  `minimax://video-task` event name
- [06 — Prompt Engineering](06-prompt-engineering.md) — how
  `Shot.description` + `cameraCommands` become `Shot.prompt`
- [07 — Image References](07-image-references.md) — `Character.subjectRefAssetId`
  and the look-dev pipeline that feeds S2V
