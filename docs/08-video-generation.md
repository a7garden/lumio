> How a Lumio `Shot` becomes a `clipAssetId` on disk. Three layers are
> described separately and not conflated: **(A)** the MiniMax async API
> contract, **(B)** the Lumio Rust primitives already in code
> (`minimax::video::create` / `query`, `minimax::files::retrieve` /
> `retrieve_content`), and **(C)** the pipeline orchestration
> (`spawn_video_poll`, fire-and-forget kickoff via
> `minimax_track_video_task`, the `minimax://video-task` event) — the
> polling loop, in-process persistence into `assets/vid/`, the local
> ledger debit, and event emission are all shipped today in
> `src-tauri/src/project/orchestrator.rs`.
>
> What is **not** yet shipped in layer (C) is everything around that
> core lifecycle: there is no in-orchestrator retry queue or backoff
> (a network error on `query` emits `Fail` and exits), no backend-side
> fan-out policy or per-shot concurrency ceiling, and no `callback_url`
> push pathway. Each shot's `trackVideoTask` simply spawns its own
> poller.

This doc deliberately distinguishes what *is* implemented in
`src-tauri/src/minimax/video.rs`, `src-tauri/src/project/orchestrator.rs`,
`src-tauri/src/project/video_ref.rs`, and `src-tauri/src/commands.rs`
from the API contract in
[03 — MiniMax API Reference](03-minimax-api-reference.md#video-generation).
For raw endpoint shapes and parameter tables the source of truth is that
reference; this doc only summarises the parts that show up in Lumio's
request shapes.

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
commands (one per row of the table below). The authoritative surface for
this vocabulary is [06 — Prompt Engineering](06-prompt-engineering.md),
which describes how `Shot.description` + `Shot.cameraCommands` are
composed into the prompt that `VideoRequest.prompt` carries on the wire.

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

These are the backend functions and types that exist in code today. The
frontend contract (`VideoGenerateRequest`, `VideoTask`,
`onVideoTaskChanged`) lives in `src/lib/tauri.ts` and is a thin mirror
of the Rust types below.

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
([video.rs](../../src-tauri/src/minimax/video.rs)) never serialises
`mode` to JSON; the API distinguishes requests by model + which image
fields are present, and the Rust layer encodes `s2v` as
`subject_reference` + `model: "S2V-01"` (overriding whatever the caller
passed). In Lumio, `mode` is a **dispatch concept**: it picks which image
field goes onto the payload and, for `s2v`, which model wins.

The image fields on the wire are **MiniMax-reachable URLs**, not local
asset ids. The command layer (`minimax_generate_video`) uploads each
LOCAL asset referenced by `firstFrameAssetId` / `lastFrameAssetId` /
`subjectReferenceAssetId` via `project::video_ref::upload_and_resolve`
(POST `/v1/files/upload` → resolve → URL) and packs the resolved URLs
into a `ResolvedRefs` struct that `build_payload` serialises onto the
### `minimax::video::create` — `POST /v1/video_generation`

Tauri command: `minimax_generate_video`
([commands.rs](../../src-tauri/src/commands.rs)). Returns the
`task_id` string. The command:

1. Loads the project via `project::store::store_open` so it can resolve
   LOCAL reference asset paths to their on-disk locations.
2. For each non-empty `*_asset_id` on the request, calls
   `resolve_video_ref` → `project::video_ref::upload_and_resolve`
   ([video_ref.rs](../../src-tauri/src/project/video_ref.rs)) to POST
   the asset to `/v1/files/upload` (purpose = `video_reference`) and
   resolve the returned `file_id` to a downloadable URL. `None`
   reference ids pass through unchanged — the mode-specific payload
   builder simply omits the field.
3. Builds the wire JSON via `minimax::video::build_payload(&req, &refs)`
   ([video.rs](../../src-tauri/src/minimax/video.rs)). S2V forces
   `model = "S2V-01"` here, overwriting whatever the caller passed;
   t2v/i2v/fl2v leave `model` at the caller's value. Image fields on
   the payload come from `refs` (resolved URLs), not the LOCAL asset
   ids on `req`.
4. POSTs `/v1/video_generation`. Returns `task_id` on
   `base_resp.status_code == 0`.
5. Emits a best-effort `minimax://token-remains` refresh (the header
   badge fires off this same hook).

The command does **not** poll. The full create → poll → retrieve →
persist → ledger → event choreography is split across two commands,
with the second one running fire-and-forget inside the backend
process — see
[Layer (C) — pipeline orchestration](#layer-c--pipeline-orchestration-implemented).

### `minimax::video::query` — `GET /v1/query/video_generation`

Tauri command: `minimax_video_task`
([commands.rs](../../src-tauri/src/commands.rs)). A one-shot read of
the current upstream status for a known `task_id`. It is **not**
used by the frontend during normal operation — the frontend's only
callsite for video lifecycle is the `onVideoTaskChanged`
subscription. The backend's `spawn_video_poll` is the sole caller;
it invokes `query` on each iteration of its 10 s loop.

What `query()` returns to its caller
([video.rs](../../src-tauri/src/minimax/video.rs)):

```ts
export interface VideoTask {
  taskId: string;
  projectId: string;
  status: "Preparing" | "Queueing" | "Processing" | "Success" | "Fail";
  /** Populated on `Success` upstream status with the upstream `file_id`. */
  assetId?: string;
  /** Populated on `Fail` upstream status. */
  errorMessage?: string;
}
```

A few things to be honest about in the current implementation:

- `base_resp` is read but **silently discarded** via `.ok_or_error().ok()`
  — non-zero API status codes from a poll do **not** surface as
  `MiniMaxError`. The frontend only sees `status: "Fail"` plus a literal
  `errorMessage: "Video generation failed"`. Codes like `1027` (sensitive
  output) exist at the API layer (A) but are not currently propagated
  through this status path.
- `VideoTask.assetId` is *not* the project's local asset id — it is
  the upstream `file_id`, and the orchestrator re-emits the terminal
  `Success` with the *local* `asset.id` from `save_from_url` after the
  bytes are persisted. The frontend uses `Shot.clipAssetId =
  task.assetId`, so by construction the local asset id is the one
  that ends up on `Shot`. See
  [Layer (C) — pipeline orchestration](#layer-c--pipeline-orchestration-implemented)
  for the event ordering that produces this guarantee.
- There is no `videoWidth` / `videoHeight` field on `VideoTask`; only the
  API response carries them, and the current `QueryResp` decode does not
  forward them to the webview.

### `minimax::files::retrieve` and `retrieve_content`

`POST /v1/files/retrieve?file_id=<id>` and
`GET /v1/files/retrieve_content?file_id=<id>`. They resolve the
`download_url` and download the raw video bytes respectively
([files.rs](../../src-tauri/src/minimax/files.rs)). Layer (C) below is
what wires these into a pipeline that listens for `Success` and persists
the bytes onto disk.

### Status → UX status mapping

The five API statuses map cleanly onto the four-state `Shot.status`
enum from the data model ([04 — Data Model](04-data-model.md#screenplay--scene--shot)).
The mapping lives in `src/routes/shots.tsx` (`map_video_status`):

| API status   | `Shot.status` |
| ------------ | ------------- |
| `Preparing`  | `queued`      |
| `Queueing`   | `queued`      |
| `Processing` | `generating`  |
| `Success`    | `ready`       |
| `Fail`       | `failed`      |

## Layer (C) — pipeline orchestration (implemented)

The backend owns the full task lifecycle for video generation. Each
in-flight task gets a `spawn_video_poll` background task that polls
the upstream, downloads the clip on `Success`, persists it into the
project's `assets/vid/` directory, debits the local ledger, and emits
`minimax://video-task` events at every status flip — including the
terminal event once the local asset id is known. The frontend
receives these events on a single subscription mounted when the
Shots view opens and maps them back to shot rows in its own store.

The choreography is split across two Tauri commands:

- `minimax_generate_video(project_id, req, …)` is synchronous from
  the caller's point of view. It creates the upstream task and returns
  the `task_id` once `/v1/video_generation` has succeeded. The
  `task_id` is what the frontend uses to correlate subsequent events
  back to its shot row.
- `minimax_track_video_task(project_id, task_id, prompt, model, …)`
  is the fire-and-forget kickoff. It resolves the API key, clones the
  shared `reqwest::Client`, and spawns
  `orchestrator::spawn_video_poll(app, http, key, project_id,
  task_id, prompt, model)` on Tauri's async runtime. It returns `Ok(())`
  immediately. The frontend invokes it as soon as it has a `task_id`,
  even though the actual work runs server-side.

### Per-shot poller — `spawn_video_poll`

`spawn_video_poll` is the in-process task that owns the rest of the
lifecycle. Its body, in order:

1. **First poll is immediate.** The loop runs `video::query(...)`
   without a leading sleep. Whichever upstream status the API
   reports first — `Preparing`, `Queueing`, `Processing`, `Success`,
   or `Fail` — is the very first `minimax://video-task` event the
   frontend sees.
2. **Emit-then-match.** On every iteration the loop first emits the
   upstream status as a `minimax://video-task` event (forwarding
   `task.status`, `task.asset_id`, and `task.error_message` verbatim),
   *then* matches on `task.status` to decide what to do next. This
   ordering matters: a `Success` upstream status is emitted once
   before persistence starts, and the final `Success` event (with
   the local `asset.id`) is emitted from `finish_video_success` after
   persistence and the ledger debit.
3. **Success branch.** On upstream `Success`, the loop awaits
   `finish_video_success(&app, &http, &key, &project_id, &task_id,
   &prompt, &model, task.asset_id.as_deref())` and returns. The
   finisher is **inline** on the same spawned task — there is no
   second `tauri::async_runtime::spawn` inside it.
4. **Fail branch.** On upstream `Fail`, the loop returns immediately.
   The `Fail` event has already been emitted at step 2.
5. **Timeout.** Before sleeping, the loop checks `start.elapsed()`
   against `VIDEO_POLL_TIMEOUT` (30 min). If exceeded, it emits a
   `Fail` event with `errorMessage: "video generation timed out"`
   and returns. Timeouts are checked *after* the upstream-status emit,
   so a task that finally reports `Success` past 30 min will still
   reach `finish_video_success` instead of being timed out.
6. **Sleep.** `tokio::time::sleep(VIDEO_POLL_INTERVAL)` — 10 s
   between iterations.

### Success path — `finish_video_success`

On upstream `Success`, the poller hands the upstream `file_id`
(already on `task.asset_id`) to `finish_video_success`. The finisher
itself is a straight-line state machine on the same spawned task:

1. **Missing-file-id guard.** If the upstream `Success` arrived
   without a `file_id`, emit `Fail` with `"video task succeeded but
   server returned no file_id"` and return.
2. **Retrieve URL.** `files::retrieve(http, key, file_id)` →
   `download_url` (valid ~9 h). On error, emit `Fail` with the
   prefixed `"file retrieve: <err>"` and return.
3. **Persist bytes.** `project::save_from_url(http, app,
   project_id, &url, AssetKind::Video, source)` returns an `Asset`
   whose `AssetSource` is `{ endpoint: "/v1/video_generation", model,
   file_id, prompt, task_id }`. On error, emit `Fail` with `"persist:
   <err>"` and return.
4. **Debit the ledger.** `ledger::record(app, project_id, AssetKind::Video,
   pricing::cost_for(...).usd, model, "video clip")`. The pricing
   module is treated as the authoritative pre-call cost; the call here
   is the *post-call* debit.
5. **Emit terminal `Success`.** `app.emit("minimax://video-task", …)`
   with `status: "Success"` and `asset_id: Some(asset.id)` —
   the project's local asset id, not the upstream `file_id`.

`app.emit` is invoked with `let _ = …`; the return is discarded. If
emit fails the bytes are still on disk and the ledger was debited —
just the frontend won't see the terminal event. This is a known soft
spot, not a `Fail` condition.

### Failure semantics — the 5 `Fail` shapes

There are exactly five ways the orchestrator emits `Fail` today:

| `errorMessage`                          | Origin                                                  |
| --------------------------------------- | ------------------------------------------------------- |
| `"poll failed: <MiniMaxError>"`         | `video::query` returned `Err` (network or auth).        |
| `"video task succeeded but server returned no file_id"` | Success arrived with `file_id = None`.       |
| `"file retrieve: <MiniMaxError>"`       | `files::retrieve` failed.                               |
| `"persist: <ProjectError>"`             | `save_from_url` failed (the asset is *not* on disk).    |
| `"video generation timed out"`          | `start.elapsed() > VIDEO_POLL_TIMEOUT` (30 min).        |
| upstream `"Video generation failed"`    | Upstream returned `status: "Fail"`.                     |

Important: **there is no retry counter anywhere in this path.** A
single network blip on `query` produces a terminal `Fail`, and the
frontend is on its own to re-issue `minimax_generate_video`.
Backoff, jitter, and retry-classification (e.g. "is this rate-limit
or transient?") are deliberately **not** implemented — they are
listed below in [Retry, backoff, and rate-limit handling](#retry-backoff-and-rate-limit-handling-not-implemented).

### Happy-path event ordering — what the frontend sees

For a single shot on a healthy upstream, the exact sequence of
`minimax://video-task` events is:

1. Optional intermediate statuses — `Preparing`, `Queueing`,
   `Processing`. Each is emitted on the iteration the upstream first
   reports it. There is no `Shot` mutation between successive
   `Preparing`-and-friends events; the Shots hook treats them as
   "no change beyond `shot.status`".
2. `Success` with `assetId: <upstream file_id>` (or the field
   absent, depending on the upstream response). This is the
   **first** `Success` event and is a side-effect of the
   emit-then-match ordering in `spawn_video_poll`. The frontend
   subscribes via `onVideoTaskChanged`, so it sees this.
3. `Success` with `assetId: <local asset.id>` — the terminal event
   from `finish_video_success`. This is the *authoritative* one; the
   frontend's `useVideoTaskSubscription` writes
   `Shot.clipAssetId = task.assetId` for every `Success` it sees,
   so the second event overwrites the first and the local asset id
   wins.

`Shot.status` is set to `"ready"` on the first `Success` (via
`map_video_status` in `src/routes/shots.tsx`); the second `Success`
only re-writes `clipAssetId`.

### `minimax_track_video_task` (fire-and-forget kickoff)

```rust
#[tauri::command]
pub async fn minimax_track_video_task(
    project_id: String,
    task_id: String,
    prompt: String,
    model: String,
    state: State<'_, AppState>,
    app: AppHandle,
) -> Result<(), MiniMaxError> {
    let key = state.require_key()?;
    let http = state.http.clone();
    crate::project::orchestrator::spawn_video_poll(
        app, http, key, project_id, task_id, prompt, model,
    );
    Ok(())
}
```

`prompt` and `model` are passed through unchanged into
`finish_video_success` so they can populate the persisted
`AssetSource` (see the `endpoint` / `model` / `prompt` / `task_id` /
`file_id` fields on the resulting asset record). The frontend is the
authoritative source for both values; the backend does not
re-resolve them.

The command is **fire-and-forget**: it returns as soon as the poller
is spawned, and `generateShotClip` in `src/lib/video.ts` calls it
with a trailing `void` and a `.catch()` so a poller-spawn failure
never blocks the shot UI. The frontend's event subscription is the
single source of truth for what actually happens to the task after
kickoff.

### Progress via `minimax://video-task` events

The event is declared on both sides of the bridge:

- **Frontend** (`src/lib/tauri.ts`): `onVideoTaskChanged(cb)` listens
  on `"minimax://video-task"` and forwards the typed `VideoTask`
  payload to the callback.
- **Backend** (`src-tauri/src/project/orchestrator.rs`):
  `app.emit("minimax://video-task", &VideoTaskEvent { ... })` is
  called from both `spawn_video_poll` (every iteration, plus the
  Fail-shapes above) and `finish_video_success` (terminal `Success`).

The wire shape, as serialised by Rust's
`#[serde(rename_all = "camelCase")]`:

```ts
interface VideoTaskEvent {
  taskId: string;
  projectId: string;
  /**
   * Upstream statuses: "Preparing" | "Queueing" | "Processing"
   *  | "Success" | "Fail".
   * Intermediate Fail shapes (poll / retrieve / persist / timeout)
   *  are emitted with status "Fail" + a descriptive errorMessage.
   */
  status: string;
  /**
   * assetId is set on Success. The first Success event of the happy
   * path carries the upstream `file_id`; the terminal Success event
   * carries the local asset.id from save_from_url. The frontend
   * writes both into Shot.clipAssetId; the terminal one wins.
   * On Fail, the field is absent.
   */
  assetId?: string;
  /**
   * Populated on Fail, including poller / retrieve / persist / timeout
   * errors. Absent on Success.
   */
  errorMessage?: string;
}
```

Notes on the payload:

- `projectId` is included so the frontend can route the event to
  the right project's store without inspecting `Shot` rows by id.
  There is intentionally **no `shotId`** — the caller already knew
  which shot this task belongs to and stores `taskId` on `Shot` at
  create time.
- `status` carries the upstream strings verbatim for the raw API
  statuses; intermediate `Fail` cases (timeout, missing `file_id`,
  retrieve / persist errors) are emitted with `status: "Fail"`
  and a descriptive `errorMessage`.
- `assetId` appears only on `Success`. The frontend uses the field
  to write `Shot.clipAssetId` directly, so the local asset id is
  the one that ends up persisted on `project.json`.

### Frontend wiring

`src/routes/shots.tsx` mounts `useVideoTaskSubscription()` once at
the top of `ShotsPage`. The hook calls `onVideoTaskChanged` once,
walks the project's screenplay to find the shot whose `taskId`
matches the event, updates `shot.status` via `map_video_status`, and
on `ready` also writes `shot.clipAssetId = task.assetId`. Persisting
is then handed off to `useProjects.persistCurrent` so the project's
write-through store keeps `project.json` in sync without races.

`src/lib/video.ts` (`generateShotClip`) is event-driven — it does
not poll. After `generateVideo` returns a `task_id`, it kicks off
`trackVideoTask` (with `void` + `.catch()`) and returns immediately.
There is no `pollTask` or `saveAssetFromUrl` for video on the
frontend; the backend owns the lifecycle end to end.

### Parallel shot generation

Each `Shot` issues its own `POST /v1/video_generation`, and a fleet of
background poll tasks runs in parallel — one per active `task_id`,
spawned from per-shot `trackVideoTask` calls. Concrete fan-out
ceilings, retry queues, and backoff values are not specified yet; the
API layer only constrains us to the rate-limit error codes (`1002`,
`2056`), which any future orchestrator must handle.

### Per-shot regenerate / retry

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
- **API-level error handling:** `1026` input sensitive, `1027` output
  sensitive → surface the message and suggest prompt revision;
  `1002` rate limit / `2056` 5-hour window → backoff and retry;
  `1008` insufficient balance → top-up banner without auto-retry;
  `2013` invalid params → re-validate duration × resolution matrix and
  image fields before re-issuing. The current status path only
  distinguishes `Success` vs `Fail` and does not surface the underlying
  `base_resp.status_code`; error-classification work has to read the
  `errorMessage` the poller / finisher emits today.

### Callback URL (API only)

`callback_url` is part of the MiniMax API contract (layer A) but is not a
field on `VideoRequest` today. Its semantics, per the API ref, are:

- POSTed with `{ event, task_id, ... }` as the task progresses.
- The endpoint must echo a `challenge` field on first contact, then
  receive `task.start` / `task.success` / `task.fail` updates.

Lumio does not currently consume this pathway; in-process polling via
`spawn_video_poll` is the only mechanism in code. If a future feature
wants push-style updates across app restarts, `callback_url` is the
right tool, but the field must first be added to the Rust request type
and forwarded into the JSON payload that `build_payload` constructs.

## S2V subject-reference image constraints

S2V is the strictest mode about its image. These constraints come from
the API ref ([03 — MiniMax API Reference](03-minimax-api-reference.md)):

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
  the `minimax_generate_video` / `minimax_track_video_task` commands and
  the `minimax://video-task` event name
- [06 — Prompt Engineering](06-prompt-engineering.md) — how
  `Shot.description` + `cameraCommands` become `Shot.prompt`
- [07 — Image References](07-image-references.md) — `Character.subjectRefAssetId`
  and the look-dev pipeline that feeds S2V
