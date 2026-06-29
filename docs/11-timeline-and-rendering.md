# 11 — Timeline & Rendering

> The multi-track timeline that composes a film's shots, dialogue, music, and
> SFX, and the bundled-FFmpeg sidecar that renders it to a final MP4 — both
> kept entirely on the Rust side per the integration boundary.

This is the **final mile** of the Lumio pipeline (Phase 7 + Phase 8 of
[05 — Movie Pipeline](05-movie-pipeline.md)). It is the only stage that does not
touch a MiniMax endpoint: it consumes local assets that earlier stages produced,
arranges them on a timeline, and emits a single MP4 the director can ship.

> **Status.** The timeline data model and the FFmpeg sidecar design are
> authoritative. The timeline UI (drag-to-arrange, trim handles, split tool,
> transitions panel) and the Rust render orchestration (filtergraph builder,
> progress streaming, `RenderJob` persistence) are **planned / to be
> implemented**. Today's routes at `/timeline` and `/render` are
> `PlaceholderPage` shells wired only to the nav. This document describes the
> design those implementations must satisfy.

## 1. Timeline model

The on-disk schema lives in [04 — Data Model](04-data-model.md#timeline); this
section elaborates the contracts the UI and the renderer depend on.

```ts
interface Timeline {
  tracks: Track[];
  durationMs: number;         // computed = max(track endMs) across tracks
  fps: number;                // render fps (24, 30, 60)
}

interface Track {
  id: string;
  kind: "video" | "dialogue" | "music" | "sfx";
  clips: Clip[];
  locked?: boolean;           // UI: no edits accepted on this track
  muted?: boolean;            // render: skip this track's audio output
  volume?: number;            // 0..1 — only meaningful on audio tracks
}

interface Clip {
  id: string;
  assetId: string;            // -> Asset.id  (NEVER a MiniMax URL)
  trackId: string;
  startMs: number;            // timeline position; clip begins here
  inMs: number;               // source in-point (where in the asset we start)
  outMs: number;              // source out-point (where in the asset we stop)
  // planned fields (see §2):
  // transitionIn?:  { kind: "fade" | "dip-to-black" | "crossfade"; durationMs: number }
  // transitionOut?: { kind: "fade" | "dip-to-black" | "crossfade"; durationMs: number }
  // speed?: number;            // 0.25..4 — source-rate multiplier
  // filters?: Filter[];        // per-clip filter graph (grayscale, LUT, …)
  // transform?: { scale: number; x: number; y: number; rotation: number };
}
```

### What the numbers mean

- **Timeline position (`startMs`)** — where the clip is placed on the timeline.
  Two clips on the same track may overlap only if one of them is on a
  lower-priority track; the renderer resolves overlap deterministically (see
  §3.1).
- **Source in/out (`inMs` / `outMs`)** — pointers into the underlying
  `Asset.durationMs`. `outMs - inMs` is the clip's *source duration*; on the
  timeline, the clip occupies `(startMs, startMs + (outMs - inMs))` (adjusted
  further by `speed` once that field lands).
- **Track end** — `max(clip.startMs + (clip.outMs - clip.inMs))` over the
  track's clips. `Timeline.durationMs` is the maximum track end across all
  tracks. Both are recomputed reactively when a clip moves or a track is
  resized.

### Per-track state

- **`locked`** is a UI guard — the timeline refuses drag/trim/split on locked
  tracks. The renderer does not consult it (locking does not change output).
- **`muted`** is consulted by the renderer: a muted audio track is excluded
  from the audio mix entirely. Muting a video track is not meaningful
  (silencing a video track would blank the frame); the UI hides the toggle on
  `kind: "video"` tracks.
- **`volume`** is a linear 0..1 multiplier applied at the audio-mix stage.
  Per-clip volume overrides (planned) layer on top of the track volume.

### Computed duration and FPS

```ts
function trackEndMs(t: Track): number {
  return t.clips.reduce(
    (acc, c) => Math.max(acc, c.startMs + (c.outMs - c.inMs)),
    0,
  );
}
function timelineDurationMs(tl: Timeline): number {
  return tl.tracks.reduce((acc, tr) => Math.max(acc, trackEndMs(tr)), 0);
}
```

`fps` is a timeline-level setting (default 24). It governs how the renderer
interprets frame counts when emitting subtitles or when an EDL export (planned)
needs a frame-accurate view. It does **not** retime clips — speed changes are
the clip's responsibility.

### Determinism guarantee

`Clip.assetId` always references a local `Asset.id` (an immutable file under
`$APPDATA/lumio/<project>/assets/`). The renderer never reads a MiniMax
download URL; those are ephemeral transport per
[02 — Integration Boundary](02-integration-boundary.md#asset-resolution). A
re-render with the same `Project` JSON produces a byte-identical MP4 *modulo*
FFmpeg version and the `mp4` muxer's non-deterministic `mdat` ordering — for
content-hash comparisons, the renderer hashes the filtergraph + input list
(see §7).

## 2. Clip operations

The timeline exposes a small set of operations, each expressed as a pure
function over `Timeline` so the renderer and the UI agree on semantics.

### 2.1 Arrange (move + place)

```ts
// Place an existing asset onto a track at a given timeline position.
arrange(tl: Timeline, clip: Clip): Timeline;
```

Moves change `startMs` and/or `trackId`. The UI snaps to (a) other clips on the
same track, (b) the playhead, and (c) frame boundaries derived from `fps`.
Validation: `startMs >= 0`, `inMs < outMs <= Asset.durationMs`, target track's
`kind` accepts the asset kind (video clip → video track; speech clip →
dialogue track; music/sfx → matching audio track).

### 2.2 Trim (head and tail)

```ts
trimHead(clip: Clip, deltaMs: number, asset: Asset): Clip; // changes inMs
trimTail(clip: Clip, deltaMs: number, asset: Asset): Clip; // changes outMs
```

Constraints: `0 <= inMs < outMs <= asset.durationMs`. The clip's timeline
extent shrinks or grows by `deltaMs` accordingly. Trim is **non-ripple** — it
does not move neighboring clips.

### 2.3 Split

```ts
split(clip: Clip, atMs: number): [Clip, Clip];
```

Splits a clip at timeline time `atMs` (which must lie strictly inside the
clip's extent). The right half gets `inMs` adjusted to the source time that
corresponds to `atMs`, so the two halves reference disjoint, contiguous
segments of the same asset. Both halves keep the original `id` of the left
clip plus a fresh id on the right.

### 2.4 Ripple delete / ripple insert

```ts
rippleDelete(timeline: Timeline, clipId: string): Timeline;
rippleInsert(timeline: Timeline, clip: Clip, afterClipId: string): Timeline;
```

Ripple delete removes the clip and slides every later clip on the **same
track** left by the deleted clip's length. Other tracks are untouched. The
inverse, ripple insert, inserts a clip and slides later clips on the same
track right by the inserted clip's length. Ripple operations never cross
tracks — that is the director's job.

### 2.5 Transitions

Each clip carries optional `transitionIn` and `transitionOut` fields (planned).
Supported kinds:

| Kind             | Effect on video                                       | Effect on audio                         |
| ---------------- | ----------------------------------------------------- | --------------------------------------- |
| `fade`           | linear alpha to/from black over `durationMs`          | linear gain to/from silence             |
| `dip-to-black`   | alpha → 0 → 0 → 1 over `durationMs` (two fades joined)| silence across the dip                  |
| `crossfade`      | —                                                     | constant-power crossfade (audio only)   |
| visual `crossfade` (planned v2) | dissolve between two video clips     | —                                       |

A transition's `durationMs` is consumed from the *tail* of the outgoing clip
(and the *head* of the incoming clip for cross-dissolves); the renderer
accounts for this so two clips with a 500 ms crossfade occupy exactly their
`outMs - inMs + 500 ms` on the timeline.

### 2.6 Per-clip transforms, speed, filters (planned)

- **Transform** — `scale`, `x`, `y`, `rotation` mapped to FFmpeg
  `scale`, `overlay`, `rotate` filters. Applied **after** the source decode
  and before transitions.
- **Speed** — `0.25..4`. The renderer uses FFmpeg's `setpts`/`atempo`
  (audio) or `setpts` only (video); for music/sfx the speed field doubles as
  a half-speed / double-time without pitch preservation in v1.
- **Filters** — a typed list (e.g. `grayscale`, `lut3d(file)`, `eq(...)`,
  `vignette`). The renderer concatenates them into the per-clip filter
  chain. Validation is against a static allowlist; arbitrary FFmpeg filter
  strings from the user are not accepted in v1.

## 3. The render pipeline

Phase 8 of the pipeline. The input is a `Timeline` plus `RenderOptions`; the
output is an MP4 at `$APPDATA/lumio/<project>/renders/<jobId>.mp4` and a
`RenderJob` entry on the project.

```mermaid
flowchart LR
  A[Timeline + RenderOptions] --> B[Filtergraph builder<br/>Rust: src-tauri/src/render/mod.rs]
  B --> C[Sidecar spawn<br/>tauri-plugin-shell Command::new<br/>ffmpeg -y -filter_complex …]
  C --> D[FFmpeg worker<br/>decode → filtergraph → encode]
  D -->|progress events| E[Parse stderr<br/>frame= / out_time_ms=]
  E -->|emit| F[render://progress event<br/>Tauri → webview]
  D -->|stdout/stderr| G[ffmpegLog buffer]
  G --> H[RenderJob.ffmpegLog]
  D -->|exit| I{exit code}
  I -->|0| J[status: done<br/>outputPath set]
  I -->|!=0| K[status: failed<br/>log surfaced to UI]
```

### 3.1 Filtergraph construction

The filtergraph builder walks the timeline in deterministic order and emits one
`ffmpeg -filter_complex` script. The four logical stages are concatenated
inside one graph so the audio mix and subtitle burn happen in a single pass
(no intermediate PCM files).

1. **Video concatenation + transitions.** The video track is the spine. Each
   clip becomes an `[vN]` pad from the source `inMs..outMs`, scaled to the
   render resolution, with its per-clip transform/filter chain applied. Clips
   are joined by `xfade` (cross-dissolve) when a `transitionIn`/`Out` is
   declared, otherwise by `concat` (`n=1`). Overlap on the video track is not
   allowed — the UI prevents it; the renderer hard-asserts.
2. **Audio mixing (dialogue + music + sfx).** Each audio track contributes a
   mix input `[a:trackId]`. Track volume is applied via `volume`. The
   dialogue, music, and sfx buses are summed via `amix=inputs=N:duration=longest`
   (or `amix=first` for dialogue-only safety). When `music.volume` would
   drown dialogue, **dialogue ducking** kicks in (see §3.2).
3. **Dialogue ducking.** A sidechain-style compressor is approximated
   deterministically by computing, per dialogue clip, the duck window
   `[startMs - 200 ms, endMs + 400 ms]` and emitting a per-sample `volume`
   envelope on the music bus that dips to `music.duckLevel` (default 0.25)
   during the window with a 100 ms attack and 250 ms release. This is
   implemented in the filtergraph as a `volume='if(lt(t,T_in), 1,
   if(lt(t,T_out), D, ...))'` expression evaluated at render time — no
   preprocessing pass needed.
4. **Subtitle burn-in.** Each dialogue line carries word/segment timestamps
   from the async long-form TTS response (see
   [09 — Speech & Dialogue](09-speech-and-dialogue.md), planned). The
   renderer converts those into an ASS subtitle stream (one `Dialogue:` line
   per segment) and applies `ass=subs.ass` to the video chain. This way
   subtitles are frame-accurate without re-rendering for text edits — only
   the subtitle file changes and the filtergraph stays valid.

### 3.2 The filtergraph contract

The builder produces a **single** `ffmpeg -filter_complex_script <path>` input.
Splitting it into `-filter_complex` would invite quoting bugs and shell
metacharacter pitfalls; writing the script to a temp file and passing its
path is the boring, correct choice. The script is also captured in
`RenderJob.ffmpegLog` so a user-reported "what filtergraph did you run?" is
answerable from the job record.

A minimal v1 filtergraph (no transitions, no ducking) for a single video
clip with one dialogue line looks like:

```
[0:v]trim=start=0.5:end=2.0,setpts=PTS-STARTPTS,scale=1920:1080[v0]
[0:a]atrim=start=0.5:end=2.0,asetpts=PTS-STARTPTS,volume=1.0[a0]
[1:a]atrim=start=0.0:end=1.5,asetpts=PTS-STARTPTS,volume=1.0[a1]
[v0]concat=n=1:v=1:a=0[outv]
[a0][a1]amix=inputs=2:duration=longest:normalize=0[outa]
```

### 3.3 Render options

```ts
interface RenderOptions {
  resolution: "720p" | "1080p" | "4k"; // mapped to FFmpeg -s 1280x720 / 1920x1080 / 3840x2160
  fps: 24 | 30 | 60;                   // -> -r
  codec: "h264" | "h265" | "vp9";      // -> libx264 / libx265 / libvpx-vp9
  format: "mp4";                       // always mp4 in v1
  bitrateKbps?: number;                // optional -b:v override
  twoPass?: boolean;                   // planned v2; v1 single-pass
}
```

Defaults: 1080p / 24 / h264. The render dialog shows a preview summary
("≈ 4:32, ~180 MB at 8 Mbps") before starting.

## 4. Sidecar invocation via `tauri-plugin-shell`

The Rust orchestration layer spawns FFmpeg as a **sidecar** using
`tauri-plugin-shell` (already a dependency per `src-tauri/Cargo.toml`). The
sidecar binary is bundled at build time:

- **macOS / Linux** — `ffmpeg-<triple>` is downloaded or vendored next to the
  app bundle; `tauri.conf.json` `bundle.externalBin` declares it so
  `tauri build` copies it into `Contents/MacOS` / `usr/lib/...`.
- **Windows** — `ffmpeg-x86_64-pc-windows-msvc.exe` next to `lumio.exe`.

The Rust command spawns it with `Command::new_sidecar("ffmpeg")`:

```rust
// planned — see §0 status
use tauri_plugin_shell::ShellExt;

let cmd = app.shell().sidecar("ffmpeg")?
    .args(["-y", "-hide_banner", "-nostdin",
           "-filter_complex_script", &script_path,
           "-map", "[outv]", "-map", "[outa]",
           "-c:v", "libx264", "-preset", "medium", "-crf", "20",
           "-c:a", "aac", "-b:a", "192k",
           "-movflags", "+faststart",
           "-progress", "pipe:2",
           &output_path]);

let (mut rx, _child) = cmd.spawn()?;
while let Some(event) = rx.recv().await {
    match event {
        CommandEvent::Stdout(line) => /* append to log buffer */,
        CommandEvent::Stderr(line) => parse_ffmpeg_progress(&line, &tx),
        CommandEvent::Terminated(payload) => break,
        _ => {}
    }
}
```

### 4.1 Progress streaming

FFmpeg's `-progress pipe:2` (planned default) emits `key=value\n` blocks on
stderr at a steady cadence:

```
frame=120
fps=29.97
out_time_ms=4004000
total_size=512000
progress=continue
```

A tiny parser in `render::progress` maps these to a typed struct and emits a
Tauri event `render://progress` with payload:

```ts
interface RenderProgress {
  jobId: string;
  frame: number;
  fps: number;
  outTimeMs: number;          // current position in the output
  totalMs: number;            // Timeline.durationMs (for percentage)
  percent: number;            // 0..100
  stage: "encoding" | "finalizing";
}
```

The webview listens (via `src/lib/tauri.ts`'s planned `onRenderProgress`
helper) and updates the render dialog's progress bar + ETA.

### 4.2 Log capture

Every `CommandEvent::Stdout` / `Stderr` line is appended to an in-memory
`String` bounded by 2 MB (FFmpeg is verbose). On completion, the buffer is
written to `RenderJob.ffmpegLog`. On failure, the UI surfaces the last 4 KB
plus a "Copy full log" action so users can attach it to bug reports.

### 4.3 Capabilities

`tauri-plugin-shell` requires explicit permissions in
`src-tauri/capabilities/default.json`. Today the allowlist is
`shell:allow-open`; render adds a scoped `shell:allow-execute` for the sidecar
binary only (allowlist of `ffmpeg` and `ffmpeg.exe`), planned:

```jsonc
// planned addition to default.json
"permissions": [
  ...,
  { "identifier": "shell:allow-execute",
    "allow": [{ "name": "ffmpeg", "sidecar": true, "scope": ["-y", "-hide_banner", ...] }] }
]
```

The capability scope is tight enough that even a compromised renderer cannot
turn the sidecar into a general shell.

## 5. Why FFmpeg runs as a Rust-spawned sidecar

This is a deliberate choice with three independent reasons; any one suffices.

### 5.1 The webview has no encoding capability

The Tauri webview is a Chromium renderer. Chromium has no built-in video
encoder for H.264/H.265/VP9 at production quality (MediaRecorder produces
unusable bitrates and codecs for film output). WASM encoders (ffmpeg.wasm,
mp4-muxer) are 5–10× slower than native FFmpeg and ship tens of MB of code
they would have to bundle anyway. A native sidecar gives us the full FFmpeg
filter library — concat, xfade, amix, ass, drawtext, scale, eq — at native
speed.

### 5.2 Long-running work must be async, and Tauri events already do that

A 90-second film at 1080p24 with H.264 CRF 20 takes minutes to render. The
webview must not block; the Rust runtime is built on Tokio with
`rt-multi-thread`. Spawning FFmpeg via `tauri-plugin-shell` returns a
`Receiver<CommandEvent>` we can `select!` against cancellation tokens (planned
"Cancel render" button), heartbeat timers (so a stuck FFmpeg surfaces as
"stalled, no progress for 30s"), and other concurrent commands.

### 5.3 The integration boundary stays clean

Per [02 — Integration Boundary](02-integration-boundary.md), the webview
talks to MiniMax only through `invoke()`. Render is the same shape: the
webview calls `minimax_render_start(options)` (planned) and listens for
`render://progress` / `render://done`. The sidecar is one more Rust-spawned
process, indistinguishable architecturally from the `reqwest` client used for
MiniMax calls. There is no second path, no parallel API, no special case.

## 6. The export-only alternative (considered, rejected)

A simpler v1 would have been to **emit an EDL (CMX 3600) or OTIO file** that
the user opens in Premiere, DaVinci Resolve, or Final Cut. We considered this
and rejected it for four reasons:

1. **Violates "make a film in Lumio."** The product promise in
   [00 — Overview](00-overview.md) is "a user supplies a scenario; Lumio …
   renders to a final MP4." A director who has to leave the app to finish the
   film has not been served.
2. **Subtitles, ducking, and transitions are not portable.** EDLs do not
   carry audio bus mixes or subtitle burn-in. We'd need to also emit an AAF
   or OTIO file with all references resolved — at which point we've rebuilt
   half of FFmpeg's filter graph in a portable container. The export becomes
   larger than the implementation we'd have avoided.
3. **No preview.** Without rendering, the director cannot verify the film
   before showing it. A render step is also the only place that catches
   missing assets, broken audio durations, and timeline math errors.
4. **Asset portability is already solved.** `Project.json` is local and
   human-readable; a director who wants to migrate to a real NLE can drag the
   `assets/` folder out and re-link. EDL export remains **planned v2** as a
   power-user escape hatch, not a v1 deliverable.

## 7. Determinism and idempotence

The render is a **pure function** of `(Project JSON, FFmpeg version, RenderOptions)`.
Three properties guarantee this:

- **Local asset references.** Clips address `Asset.id`s; the renderer
  resolves to local files under `$APPDATA/lumio/<project>/assets/`. A re-run
  reads the same bytes.
- **Immutable assets.** Per the data-model invariant, regenerating an asset
  creates a new asset id; the timeline is not retro-edited in place. A
  re-render of an unchanged timeline reads the same files.
- **Deterministic filtergraph.** The builder is a pure function over the
  timeline — no random seeds, no timestamps, no environment variables. The
  generated `filter_complex_script` is captured in `RenderJob.ffmpegLog`
  alongside the output, so any divergence between two runs is explainable by
  a diff of that script.

`mp4` muxing itself is non-deterministic (the `mdat` box order can vary), so
we do **not** hash the output bytes. Instead, the renderer exposes a
`--dry-run` mode (planned) that writes the filtergraph, the resolved input
list, and a SHA-256 over `(project.json ‖ filtergraph script)` — sufficient
to detect "the timeline changed under the render" and to reproduce a render
on another machine with the same FFmpeg version.

## 8. Render lifecycle (planned commands + events)

| Surface        | Name                    | Direction       | Payload                                                  |
| -------------- | ----------------------- | --------------- | -------------------------------------------------------- |
| Command        | `minimax_render_start`  | webview → Rust  | `{ projectId, options }` → `{ jobId }`                   |
| Command        | `minimax_render_cancel` | webview → Rust  | `{ jobId }` → `{}` (cooperative cancel via signal)        |
| Command        | `minimax_render_status` | webview → Rust  | `{ jobId }` → `RenderJob`                                |
| Event          | `render://progress`     | Rust → webview  | `RenderProgress`                                         |
| Event          | `render://log`          | Rust → webview  | `{ jobId, line }` (debounced; tail of the live log)      |
| Event          | `render://done`         | Rust → webview  | `RenderJob` (status: `done` or `failed`)                 |

`RenderJob` is persisted into `Project.renderJobs[]` so a render that started
before a crash can be resumed or restarted deterministically. The webview's
Zustand render store (planned `src/stores/render.ts`) keeps the in-flight
`RenderJob` so the dialog survives route changes.

## 9. Failure modes

| Failure                              | Detection                                      | User-visible result                                         |
| ------------------------------------ | ---------------------------------------------- | ----------------------------------------------------------- |
| Missing asset file on disk           | `std::fs::metadata` before spawn               | `RenderError::AssetMissing { assetId }`, surfaced before the sidecar runs |
| Sidecar binary not bundled           | `tauri-plugin-shell` returns `SidecarError`    | Friendly "FFmpeg not found in app bundle" with a link to docs |
| FFmpeg exit code != 0                | `CommandEvent::Terminated` payload             | `status: failed`, last 4 KB of `ffmpegLog` shown           |
| FFmpeg stalled (no progress in 30s)  | Watchdog timer on `render://progress` (planned) | "Render stalled — cancel?" prompt                            |
| User cancels                         | Cooperative: SIGTERM → wait 5s → SIGKILL       | `status: cancelled` (not persisted as `failed`)             |
| Disk full                            | FFmpeg `errno 28` surfaces in stderr           | Detected by parser, surfaced as `RenderError::Io`            |

## See also

- [04 — Data Model](04-data-model.md) — `Timeline`, `Track`, `Clip`, `RenderJob`, `Asset` schemas
- [05 — Movie Pipeline](05-movie-pipeline.md) — Phase 7 (timeline assembly) and Phase 8 (render)
- [02 — Integration Boundary](02-integration-boundary.md) — why the renderer is Rust-spawned
- [03 — MiniMax API Reference](03-minimax-api-reference.md) — TTS async long-form returns timestamps used for subtitle burn-in
- [09 — Speech & Dialogue](09-speech-and-dialogue.md) — dialogue assets + per-character voices feeding the dialogue track
- [10 — Music Generation](10-music-generation.md) — music assets feeding the score track