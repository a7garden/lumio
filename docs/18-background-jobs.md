# 18 — Background Jobs & Notification Center

> Why a screenplay expansion aborts when you switch tabs, how long-running
> work is tracked across navigation and app restarts, and how the director
> sees it all from one place.

## Problem

Lumio runs long MiniMax work in the Rust backend as fire-and-forget
`tokio` tasks: screenplay expansion streams M3 deltas over
`minimax://text-delta`; video generation is created, then a background
poller (`project::orchestrator::spawn_video_poll`) walks the upstream until
`Success`/`Fail`; speech long-form and music cover do the same. The webview
already subscribes to terminal events per view (`useVideoTaskSubscription`
on `/shots`, `onSpeechProgress` on long-form callers, `onTextDelta` inside
`screenplay.tsx`).

What breaks:

1. **Component-local progress disappears on unmount.** The screenplay page
   holds `setExpanding`/`setLiveDraft` in `useState` plus an
   `inFlightRef`. Leaving the route unmounts the page; the in-flight
   `expandScreenplay` call is still running in Rust, but the UI no longer
   renders the spinner or the streaming draft. Returning shows a stale
   page with no awareness of the in-flight request.
2. **Webview listeners are scoped to the active route.** When the
   `useVideoTaskSubscription` hook unmounts (e.g. user is on
   `/screenplay`), any `minimax://video-task` events emitted in between
   are dropped. A `Processing → Success` flip that lands while the user
   is elsewhere leaves the shot stuck in `queued`/`generating` until
   reload, even though the clip is already on disk.
3. **No catalog of in-flight work.** A video task id is correlated back to
   a shot by walking the project tree on every event. The backend has
   no record of "which project has which task running", so on restart
   the webview cannot ask "what's pending?".
4. **No global progress surface.** The only place a generation status
   appears is the page that triggered it. There is no "things are
   happening" indicator in the header, no way to cancel from anywhere,
   and no place to read the last few completions/failures.

The fix is a single source of truth on the Rust side (a job catalog) plus
a global, always-mounted notification center in the webview.

## Goals

- A generation kicked off in any route survives navigation: status, partial
  output, and a way to cancel are visible from the header.
- The webview can re-sync at any time: on app boot, on project switch, on
  route mount — the catalog answers "what's running for this project?"
  authoritatively.
- Completed and failed jobs produce a persistent history the user can
  reopen (jump back to the shot, retry, copy the error).
- The existing per-page UX (e.g. the screenplay page's `liveDraft` card,
  the shot video card's "Queued / Generating" badge) keeps working —
  the catalog is a backing store, not a replacement.

## Non-goals

- Cross-process / cross-device job sync. Jobs live on this machine.
- Server-side job control: the catalog is a tracker, not a scheduler.
  Cancellation stops polling and downstream work; it does not abort an
  in-flight HTTP request to MiniMax (see [Cancellation semantics](#cancellation-semantics)).
- Rewriting the existing `minimax://*` event payloads. They keep their
  shapes; the catalog adds a new channel.

## Conceptual model

A **Job** is a unit of work the webview can observe. Every
long-running generation — video poll, image generation, music cover, long
speech, the final render, **and the streaming screenplay expansion** —
spawns a Job. A Job is uniquely identified by `id` (UUID v4) and lives
in the backend's in-memory catalog with a disk-backed shadow file. The
webview mirrors the catalog in a Zustand store.

```mermaid
flowchart LR
  subgraph WebView
    UI[Route component] -->|invoke| TC[lib/tauri.ts]
    TC -->|+ JobId in result| NS[jobs store]
    NC[NotificationCenter] -->|read| NS
  end
  subgraph Rust
    CMD[commands.rs] -->|create_job| JC[jobs::Catalog]
    JC -->|persist| JF[$APPDATA/lumio/jobs.json]
    JC -->|emit| EV[minimax://job]
    CMD -->|poll loop| ORC[orchestrator]
    ORC -->|update progress| JC
  end
  EV -->|listen| NS
```

A Job has:

| Field             | Type     | Notes                                                                 |
| ----------------- | -------- | --------------------------------------------------------------------- |
| `id`              | `Uuid`   | Returned from the create command; correlates to the project.          |
| `kind`            | enum     | `video`, `image`, `speech`, `music`, `lyrics`, `screenplay`, `render`.|
| `projectId`       | string   | Nullable for project-agnostic jobs (none today; reserved).            |
| `title`           | string   | Human label, i18n via `jobs.kind.*` + per-call args (e.g. "Act 1").   |
| `status`          | enum     | `queued`, `running`, `succeeded`, `failed`, `cancelled`.             |
| `progress`        | float?   | 0.0–1.0 when known. Image/video/music poll loops set it.              |
| `startedAt`       | RFC3339  | Immutable.                                                              |
| `finishedAt`      | RFC3339? | Set on terminal status.                                                |
| `errorMessage`    | string?  | Set on `failed`.                                                       |
| `refs`            | object?  | Caller-supplied: `shotId`, `actId`, `sceneId`, `requestId`, etc.       |
| `result`          | object?  | Success payload: `taskId` (video), `assetId` (image), etc.            |
| `cancel`          | flag     | Set by the webview; the worker honors it on the next poll cycle.      |

The Job is a tracker. The work itself still happens in the same
orchestrators it happens in today (`spawn_video_poll`,
`speech_synthesize_async`, `music_cover`, `render_run`, the screenplay
stream). The catalog just wraps them.

## Backend design

### New module: `src-tauri/src/jobs/`

```
jobs/
├─ mod.rs        # pub types + Catalog handle
├─ model.rs      # Job, JobKind, JobStatus, JobRefs (serde camelCase)
├─ catalog.rs    # in-memory DashMap<Uuid, Job> + persist loop
├─ persist.rs    # load/save $APPDATA/lumio/jobs.json (append-only audit)
├─ worker.rs     # JobRunner trait + a small registry of kind → runner
└─ cancel.rs     # CancellationToken per job, signaled by the API
```

`Catalog` is a `tauri::State<Arc<Catalog>>`. Every command that produces
work calls `catalog.create(kind, title, refs)` and gets back a
`JobHandle { id, cancel_token }`. The handle is passed to the orchestrator
or owned locally. On every status flip the orchestrator reports
`catalog.update(id, |j| …)`. The catalog serializes the updated job and
emits `minimax://job` to the webview with the **full** job payload (the
webview is a thin mirror; sending the whole object keeps the contract
simple and avoids diff logic).

### Commands (added to `commands.rs`)

| Command                       | Returns       | Effect                                                  |
| ----------------------------- | ------------- | ------------------------------------------------------- |
| `jobs_list`                   | `Job[]`       | All jobs, newest first.                                 |
| `jobs_active`                 | `Job[]`       | Subset: `queued`/`running` only. Used by the bell badge.|
| `jobs_clear_history`          | `()`          | Trims terminal jobs older than N (default 7 days).      |
| `jobs_cancel`                 | `Job`         | Signals the cancel token; returns the new job state.   |
| `jobs_dismiss`                | `()`          | Hides a succeeded/failed job from the bell badge (kept in history). |

`job_create` is **not** a public command. Jobs are created by the existing
generation commands (`minimax_generate_video`, `screenplay` expansion,
etc.) as a side effect.

### Persistence

`$APPDATA/lumio/jobs.json` is the audit log. Writes are debounced
(500 ms after last change) and atomic (`*.tmp` → `rename`). The catalog
loads on `setup`; on reload it re-emits the current state of any
`queued`/`running` jobs so the webview syncs.

**Recovery on app start.** When the catalog loads `running` jobs it
walks them and asks: is there an upstream we can re-poll? For video
tasks, the answer is "yes — call `minimax_video_task` once for each
running job, classify the result, and update the job." For speech and
music, same idea (poll the upstream `task_id`). For the screenplay
stream, the upstream is a single in-flight M3 SSE connection that no
longer exists — that job is **marked `cancelled`** with
`errorMessage: "app restarted"` and surfaced in the history so the user
can re-trigger. This matches the rule "the working tree is the source of
truth; transient network state is not."

### Cancellation semantics

`tokio_util::sync::CancellationToken` per job. Workers check the token
at the same points they already poll:

- `spawn_video_poll`: after the current `query()` resolves, before
  sleeping; on cancel, drop the loop and emit `cancelled`.
- `speech_synthesize_async`: after the initial `submit()`; on cancel,
  fire-and-forget an upstream cancel call if MiniMax supports it (TBD per
  endpoint), otherwise mark the job `cancelled` and let the upstream
  finish in the background — the persisted result is **discarded** by
  the webview (it never writes the asset).
- `music_cover` / `render_run`: same pattern, between FFmpeg passes.

In-flight HTTP requests are not aborted. This is intentional: aborting
mid-request leaves MiniMax in an indeterminate state and burns the
quota. The cost of "wait a few more seconds, then drop the result" is
acceptable.

### New event

```
minimax://job     { job: Job }     // full job payload, every status flip
```

The existing `minimax://video-task`, `minimax://text-delta`,
`minimax://speech-progress`, and `minimax://usage-recorded` events stay.
The catalog subscribes to them internally to drive its state machine —
the webview only needs the new `minimax://job` channel.

## Frontend design

### New store: `src/stores/jobs.ts`

A Zustand store mirroring the backend catalog:

```ts
interface Job {
  id: string;
  kind: "video" | "image" | "speech" | "music" | "lyrics"
      | "screenplay" | "render";
  projectId: string | null;
  titleKey: string;          // i18n key, e.g. "jobs.kind.screenplay"
  titleArgs?: Record<string, string | number>;
  status: "queued" | "running" | "succeeded" | "failed" | "cancelled";
  progress: number | null;   // 0..1
  startedAt: string;
  finishedAt: string | null;
  errorMessage?: string;
  refs?: {
    shotId?: string; actId?: string; sceneId?: string;
    requestId?: string; taskId?: string;
  };
  result?: { taskId?: string; assetId?: string };
  dismissed?: boolean;       // user hid the bell notification
}

interface JobsState {
  byId: Record<string, Job>;
  order: string[];           // newest first
  ready: boolean;            // initial sync from backend done?
  hydrate: () => Promise<void>;
  upsert: (job: Job) => void;
  cancel: (id: string) => Promise<void>;
  dismiss: (id: string) => Promise<void>;
  clearHistory: () => Promise<void>;
}
```

The store is bootstrapped once in `App.tsx`: `await hydrate()` before
the first paint (or with a spinner — the bell is a stable element
either way). It subscribes to `minimax://job` at module load, identical
to the `usage` store's pattern.

### New components

| Component                                | Where           | Responsibility                                              |
| ---------------------------------------- | --------------- | ----------------------------------------------------------- |
| `<NotificationBell />`                   | header (left of `<TokenBadge />`) | Pill with active count; click opens the panel. |
| `<NotificationCenter />`                 | popover anchored to the bell      | Two tabs: **Active** (queued/running + cancel) and **History** (last 7 days). |
| `<JobListItem job={j} />`                | inside the popover               | Title (localized), status badge, progress bar, contextual action buttons. |
| `<JobToast />`                           | bottom-right stack               | Auto-appearing toast for terminal events (success/fail). Disappears after 6s, or on click "View". |

The bell badge's count is the size of
`Object.values(byId).filter(j => !j.dismissed && (j.status === 'queued' || j.status === 'running'))`.
On every job status flip → upsert → badge re-renders. The bell is
always mounted (it lives in `<AppShell />`); it never goes away during
navigation, which is the point.

### Per-job actions (from the popover)

| Status         | Action buttons                                                        |
| -------------- | --------------------------------------------------------------------- |
| `queued`       | Cancel                                                               |
| `running`      | Cancel · View (jumps to the source: e.g. the shot, the screenplay)    |
| `succeeded`    | View · Dismiss                                                        |
| `failed`       | Retry · View error · Dismiss                                          |
| `cancelled`    | Retry · Dismiss                                                       |

**Retry** is a thin wrapper: it re-invokes the same command the page
used originally, with the same `refs`. For video, that means
`generateVideo` + `trackVideoTask`. For screenplay, `expandScreenplay`.
The "Retry" button knows the command by `job.kind`.

**View** does a `useNavigate` to the route that owns the artifact
(`/screenplay`, `/shots`, `/music`, etc.). It also expands the row in
the destination page if needed (e.g. expand the matching act in the
screenplay view). Implementation: a small mapping
`viewTargetFor(job) → { path, focusId }`.

### Per-page integration

The point of the catalog is to **centralize** the state, not duplicate
it. Per-page UI keeps reading from the existing sources:

- `screenplay.tsx`'s "Expand" button: instead of `useState` /
  `inFlightRef`, it calls `expandScreenplay(...)` (unchanged) but also
  listens to `useJobs` for the latest job whose
  `refs.requestId === <the new requestId>` to render the streaming draft.
  The page's own `setLiveDraft` is replaced with a `useJobs` selector
  filtered by requestId. If the user navigates away, the bell shows
  progress; coming back, the same selector still works.
- `shots.tsx`'s `useVideoTaskSubscription`: kept (event-driven Shot
  status). Additionally, the page's render uses `useJobs` to surface a
  per-shot spinner, and falls back to the job catalog if the event
  hasn't arrived yet (e.g. on a hard reload mid-generation).
- Long-form speech callers (`routes/music.tsx`, etc.): same pattern —
  the page finds its job via `refs.requestId` / `refs.taskId` and shows
  progress from the catalog.
- `render.tsx`'s render button: now produces a `render` job whose
  progress comes from the FFmpeg stderr stream (already partially
  surfaced). The bell shows it; the page also reads it locally for
  detail.

### Failure recovery (cold start)

On `hydrate`, the webview receives the full job list. Jobs that the
backend marked `cancelled` because the app restarted are surfaced in
**History** with `errorMessage: "app restarted"`. Jobs that the backend
**recovered** (re-polled upstream on startup) keep their existing
status. The user sees:

- A pill showing active count.
- A "Recovered" toast on the first session after a restart, listing
  each recovered job with View/Cancel.

## File-by-file impact

### New files

| Path                                          | Purpose                                  |
| --------------------------------------------- | ---------------------------------------- |
| `src-tauri/src/jobs/mod.rs`                   | Module root                              |
| `src-tauri/src/jobs/model.rs`                 | `Job`, `JobKind`, `JobStatus`, `JobRefs` |
| `src-tauri/src/jobs/catalog.rs`               | In-memory state + emit + persist loop    |
| `src-tauri/src/jobs/persist.rs`               | `jobs.json` read/write                   |
| `src-tauri/src/jobs/worker.rs`                | Worker trait + registry                  |
| `src-tauri/src/jobs/cancel.rs`                | `CancellationToken` helpers              |
| `src/stores/jobs.ts`                          | Zustand mirror                           |
| `src/components/header/notification-bell.tsx` | Header pill                              |
| `src/components/notification-center.tsx`     | Popover + tabs                           |
| `src/components/notification/job-list-item.tsx` | Row component                          |
| `src/components/notification/job-toast.tsx`   | Auto-toast on terminal events            |
| `src/lib/jobs.ts`                             | Typed `invoke` wrappers + view-target map |

### Modified files

| Path                                       | Change                                                                                  |
| ------------------------------------------ | --------------------------------------------------------------------------------------- |
| `src-tauri/src/lib.rs`                     | Register the new `commands::jobs_*` in `generate_handler!`.                              |
| `src-tauri/src/commands.rs`                | Wrap existing generation commands with `catalog.create(...)`; route progress through the catalog. Add `jobs_list`, `jobs_active`, `jobs_cancel`, `jobs_dismiss`, `jobs_clear_history`. |
| `src-tauri/src/project/orchestrator.rs`    | `spawn_video_poll` receives a `JobHandle`; honors the cancel token between polls; updates the job on every status flip; on terminal status calls `catalog.complete`. |
| `src-tauri/src/minimax/text.rs`            | `generate(..., stream=true)` returns the `requestId`; the screenplay wrapper creates a `screenplay` job and forwards deltas to `catalog.update(id, …)` so the bell shows streaming progress. |
| `src-tauri/src/project/speech_long.rs`     | Same wrapping pattern: `JobHandle` arg, cancel-aware, status-flip updates.             |
| `src-tauri/src/project/music_cover.rs`     | Same.                                                                                   |
| `src-tauri/src/render.rs`                  | `render_run` accepts a `JobHandle`; reports per-pass progress; honors cancel.           |
| `src/components/app-shell.tsx`             | Mount `<NotificationBell />` and the `<NotificationCenter />` popover in the header.    |
| `src/App.tsx`                              | `await useJobs.getState().hydrate()` during boot, alongside the project bootstrap.    |
| `src/routes/screenplay.tsx`                | Drop `inFlightRef` / `setExpanding` / `setLiveDraft`. Use `useJobs` selectors keyed by `requestId`. |
| `src/routes/shots.tsx`                     | Keep `useVideoTaskSubscription`; supplement with `useJobs` for per-shot fallback and a "Reattach" hint if a job exists without a matching `Shot.taskId`. |
| `src/routes/music.tsx`, `voices.tsx`       | Read progress + status from `useJobs` instead of component-local state.                |
| `src/routes/render.tsx`                    | Read render progress from the `render` job in the catalog.                              |
| `src/lib/tauri.ts`                         | Add the `Job` type and `onJobChanged` listener (the catalog event).                     |
| `src/lib/project.ts`                       | Re-export `Job`/`JobStatus` from the new `lib/jobs.ts` for callers that already import from `project.ts`. |
| `src/i18n/locales/en.json`, `ko.json`      | New `jobs.*` and `notification.*` namespaces.                                          |
| `docs/02-integration-boundary.md`          | Add the `minimax://job` event row.                                                       |
| `docs/01-architecture.md`                  | Add the jobs catalog to the layered diagram.                                            |

### Removed

None. Existing per-page progress UI is replaced by selectors over
`useJobs`, not by deleting the source of truth.

## i18n surface

`jobs.*` is the new namespace. All keys are added in both `en.json` and
`ko.json`.

```
jobs.kind.video          "Generate shot {{label}}"
jobs.kind.image          "Generate reference image"
jobs.kind.speech         "Synthesize speech"
jobs.kind.music          "Generate music"
jobs.kind.lyrics         "Draft lyrics"
jobs.kind.screenplay     "Expand screenplay"
jobs.kind.render         "Render film"
jobs.status.queued       "Queued"
jobs.status.running      "Running"
jobs.status.succeeded    "Done"
jobs.status.failed       "Failed"
jobs.status.cancelled    "Cancelled"
jobs.action.cancel       "Cancel"
jobs.action.retry        "Retry"
jobs.action.view         "View"
jobs.action.dismiss      "Dismiss"
jobs.action.clearHistory "Clear history"
jobs.empty.active        "Nothing running."
jobs.empty.history       "No history yet."
jobs.toast.recovered     "Recovered {{count}} job(s) after restart"
notification.title       "Activity"
notification.tabs.active "Active"
notification.tabs.history "History"
```

`titleKey` + `titleArgs` in the `Job` payload lets the bell render
"Generate shot 1.2 WIDE" or "Expand screenplay" without the backend
needing to know the user's language.

## Edge cases and decisions

- **Two jobs for the same shot.** Allowed. The page resolves "which job
  is current" by `startedAt` desc. The previous one is left in history.
- **Project switch mid-job.** The job's `projectId` doesn't change; the
  bell shows it regardless. The destination page picks it up because
  `useJobs` is global. If the user closes the project without
  finishing, the job continues — the result is persisted to the right
  directory by the orchestrator.
- **App crash mid-render.** `render_run` writes progress to a sentinel
  file (`render.tmp.log`) in the project directory; on next start the
  catalog finds the job in `running` and the page shows a "Recover
  render?" affordance rather than auto-resuming FFmpeg.
- **Cancellation race with terminal success.** If the orchestrator
  finishes between the cancel signal and the worker's check, the job
  lands in `succeeded` and the cancel is a no-op. The webview shows
  the success.
- **No API key.** Job creation succeeds (`queued`); the worker
  discovers "no key" on the first poll and marks the job `failed`
  with a `kind: "NoApiKey"` error message. Same UX as the
  page-triggered failure today, but visible in the bell.
- **Backpressure.** With many parallel generations the bell could be
  busy. The popover caps visible active rows at 5 with a "View all"
  link to a dedicated `/activity` route that lists the full job list
  with filters.

## Verification plan

1. **Unit tests** in `src-tauri/src/jobs/`:
   - Catalog creates, updates, persists, and reloads jobs.
   - Cancel token transitions a job to `cancelled` only at poll boundaries.
   - Recovery: a `running` job whose upstream no longer exists is
     marked `cancelled` with `errorMessage: "app restarted"`.
2. **Integration test** (Tauri dev): start a screenplay expansion,
   navigate to `/shots` mid-stream, confirm the bell shows progress
   and the screenplay page renders the same draft on return.
3. **E2E test** (Playwright/manual): trigger a video generation, kill
   the app, relaunch, confirm the job is in history with the right
   state and the clip is on disk.
4. **i18n parity check**: every `jobs.*` and `notification.*` key
   exists in `en.json` and `ko.json`; the lint script (already in
   `scripts/`) flags new mismatches.

## Out of scope (deliberate)

- Server-side cancel of in-flight HTTP. Costs quota; user-visible
  latency is the same as letting it finish.
- Job priority / queue ordering. Workers are still independent.
- A dedicated `/activity` route. The popover is enough for v1; a full
  page is a follow-up.
- Per-project notification settings. The bell is always on.

## Open questions

1. **Should `jobs.json` be rotated?** A heavy session could write
   thousands of entries. Default trim is 7 days / 500 entries. OK to
   make this configurable later, hardcoded for v1.
2. **Toast vs. silent on `succeeded`.** Auto-toast on success is
   chatty for users running batches. v1: toast only on `failed`;
   success is reflected in the badge delta and the bell panel.
3. **Naming.** "Job" is overloaded (cron job, background job, render
   job). The `RenderJob` type already exists in the data model. Use
   `Job` in the new code and `RenderJob` in the existing model — the
   contexts are different (process-level vs. project-level).
