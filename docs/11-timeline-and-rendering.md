# 11 — Timeline & Rendering

> The multi-track timeline that composes a film's shots, dialogue, music,
> and SFX, and the bundled-FFmpeg sidecar that renders it to a final MP4 —
> both shipped, both entirely on the Rust side per the integration boundary.
> This doc describes **what runs**, not a design sketch.

This is the **final mile** of the Lumio pipeline (Phase 7 + Phase 8 of
[05 — Movie Pipeline](05-movie-pipeline.md)). It is the only stage that
does not touch a MiniMax endpoint: it consumes local assets that earlier
stages produced, arranges them on a timeline, and emits a single MP4 the
director can ship.

## 1. Timeline model

The on-disk schema lives in [04 — Data Model](04-data-model.md#timeline); this
section elaborates the contracts the UI and renderer agree on.

```ts
interface Timeline {
  tracks: Track[];
  durationMs: number;       // max track-end across the timeline
  fps: number;              // render fps (24 default)
}

interface Track {
  id: string;
  kind: "video" | "dialogue" | "music" | "sfx";
  clips: Clip[];
  locked?: boolean;         // UI: no edits accepted on this track
  muted?: boolean;          // render: skip this track's audio output
  volume?: number;          // 0..1 (audio tracks)
}

interface Clip {
  id: string;
  assetId: string;          // → Asset.id (NEVER a MiniMax URL)
  trackId: string;
  startMs: number;          // timeline position
  inMs: number;             // source in-point
  outMs: number;            // source out-point
}
```

### Per-track state

- **`locked`** is a UI guard — drag/trim/split is refused. The renderer
  ignores it.
- **`muted`** drops the track's audio entirely from the mix. Muting a
  video track is meaningless (no audio to mute) so the toggle is hidden
  on `kind: "video"`.
- **`volume`** is a linear 0..1 multiplier applied at the audio mix
  stage.

## 2. Pure mutations

`src-tauri/src/timeline.rs` and `src/lib/timeline.ts` (the webview port)
expose the same operations as pure functions over `Timeline`. Three are
shipped today; the rest are future work tracked in this section:

- **`arrange(tl, clip): Timeline`** — sets `startMs`/`trackId` on a clip
  with constraint enforcement (`startMs >= 0`, `inMs < outMs <= asset.durationMs`).
- **`trim_head(clip, deltaMs) / trim_tail(clip, deltaMs): Clip`** —
  non-ripple trim. Adjusts `inMs` / `outMs` and the clip's timeline
  extent by `deltaMs`. Does not move neighbors.
- **`split(clip, atMs): [Clip, Clip]`** — splits a clip at timeline time;
  right half gets fresh id and adjusted `inMs`.
- **`auto_assemble(shots): Timeline`** — one video clip per `ready`
  Shot, sequenced in screenplay order.
- **`place_dialogue(tl, audioAssetIds)`** — appends dialogue lines to
  the dialogue track back-to-back from t=0. Per-line timing alignment
  via sentence timestamps is future work.
- **`place_music(tl, musicAssetId, durationMs)`** — single full-track
  music clip starting at t=0.

`src/routes/timeline.tsx` exposes a drag-and-trim timeline editor with
`onPointerDown` / `onPointerMove` wiring on the ClipBlock (`TimelineEditor`,
`TrackRow`, `ClipBlock`, `ClipInspector`); every movement calls `commit`
which updates the project tree and persists via `project_save`.

## 3. Render pipeline

Phase 8 of the pipeline. Input is a `Timeline` plus `RenderOptions`;
output is an MP4 at `$APPDATA/lumio/<project>/renders/<jobId>.mp4` and a
`RenderJob` entry on the project.

```mermaid
flowchart LR
  A[Timeline + RenderOptions] --> B[Filtergraph builder<br/>Rust: render.rs]
  B --> C[Sidecar spawn<br/>shell.sidecar("ffmpeg")]
  C --> D[FFmpeg worker<br/>decode → filtergraph → encode]
  D -->|stderr frame= / out_time_ms=| FF[parsed progress events]
  D -->|stdout/stderr| LOG[ffmpegLog buffer]
  D -->|exit code| EXT{exit 0?}
  EXT -->|yes| OK[status: done<br/>outputPath set]
  EXT -->|no| FAIL[status: failed<br/>log surfaced to UI]
```

### 3.1 Filtergraph construction

`render::build_filtergraph` walks every track's clips in deterministic
order and emits a **per-line filter graph** with each chain terminated by
`\n`. The orchestrator joins the lines with `;` and hands the joined
string to ffmpeg as the single `-filter_complex` argument.

Why a single argument and not the deprecated `-filter_complex_script`:
ffmpeg 8's parser wraps the entire multi-line filtergraph in a single
quote-pair when it sees `-filter_complex_script`, which makes the parser
treat every newline as internal whitespace inside one logical chain and
rejects the whole graph with "Trailing garbage after a filter". The
`-filter_complex` form with `;` between chains is the supported one. The
file `output.filter` is still written for the captured log in
`RenderJob.ffmpegLog`.

The graph has four logical stages concatenated into one graph so the
audio mix and any text burn happen in a single FFmpeg pass:

1. **Video concatenation + soft transitions.** When the video track
   has 2+ clips, every adjacent pair is joined by
   `xfade=transition=fade:duration=0.5:offset=0`. A single video clip
   is hard-cut (no transitions). A `Transition.kind` /
   `duration_ms` per clip lookup is future work — for now every pair
   uses a fixed 0.5 s fade.
2. **Per-track trim.** Video clips: `trim=start=…:end=…,setpts=PTS-STARTPTS,setpts=PTS+<start>/TB`.
   Audio clips: `atrim=start=…:end=…,asetpts=PTS-STARTPTS,volume=<track volume>`.
3. **Audio mixing.** Each bus (dialogue, music, sfx) becomes a labeled
   pad `[aout_d]` / `[aout_m]` / `[aout_s]`. A single bus uses an
   `anull` passthrough to expose the same label regardless of source
   count; multiple clips on the same bus use `amix=inputs=N:duration=longest:normalize=0`.
4. **Dialogue ducking.** When both dialogue and music buses are present,
   each music bus is multiplied by a per-time envelope that dips to
   `0.25` for the **union of dialogue windows**:
   `[m]volume='if(lt(t\,<a>)\,0\,if(lt(t\,<b>)\,0.25,1))*1'[m_ducked]`
   The `\,` escapes are significant — ffmpeg's expression parser uses
   commas as parens. A finer per-line envelope is tracked in this doc's
   §6 below.
5. **Terminal concat.** Unlabelled
   `[vout][aout]concat=n=1:v=1:a=1`. Named output pads trip
   ffmpeg 8's parser with "Filter 'concat' has output 0 (outv)
   unconnected", so the labels are dropped.

### 3.2 The argv

`render::render_argv` is exposed at `pub(crate)` scope so the
integration test can exercise the same argv the runtime uses:

```
-y -hide_banner -loglevel info
-i <asset0> -map 0:v? -map 0:a?
-i <asset1> -map 1:v? -map 1:a?
…
-filter_complex <joined-graph>
-c:v libx264 -preset veryfast
-c:a aac -b:a 192k
-movflags +faststart
<output.mp4>
```

All `-i` flags group at the top of the argv. ffmpeg binds the
filtergraph's terminal pads to the encoder automatically, so no
per-input `-map` is needed; interleaving `-map` between `-i` flags also
trips a parser state error ("Option map cannot be applied to input
url…").

### 3.3 Sidecar invocation

The FFmpeg call goes through `shell.sidecar("ffmpeg")` — NOT PATH
lookup. `tauri.conf.json` declares the bundled binary at
`bundle.externalBin: ["binaries/ffmpeg"]`; the file
`src-tauri/binaries/ffmpeg-aarch64-apple-darwin` is the actual binary
for Apple Silicon builds (other targets produced by `tauri icon`'s
size generator and `tauri build`'s cross-compile). A missing sidecar
is surfaced as `ProjectError::Other("ffmpeg sidecar unavailable — run
`bun scripts/gen-icon.mjs && bunx tauri build`: …")` rather than a
silent fallthrough to PATH.

### 3.4 Render options

```ts
interface RenderOptions {
  resolution: "720p" | "1080p" | "4k";    // FFmpeg -s (default 1080p)
  fps: 24 | 30 | 60;                       // -r (default 24)
  codec: "h264" | "h265" | "vp9";          // libx264/libx265/libvpx-vp9
  format: "mp4";                          // v1 only
  bitrateKbps?: number;                    // -b:v override
  twoPass?: boolean;                       // future v2; v1 single-pass
}
```

Defaults: 1080p / 24 / h264. The render route (`src/routes/render.tsx`)
shows a form for resolution / fps / codec / bitrate / two-pass and
plays the rendered MP4 inline via `convertFileSrc`.

## 4. RenderJob + ledger

A successful render records a `RenderJob` via `render_job_record`
(append-only on the project) **and** debits the local ledger with a
rough cost (0.05 USD/min of output by default; the precise cost lands
in `pricing::cost_for` once it's filled out for `AssetKind::Video` at
the renderer's resolution).

## 5. Verified by integration test

`src-tauri/src/render.rs::tests::ffmpeg_produces_a_valid_mp4_from_real_filtergraph`
runs `cargo test --lib render::tests` and validates the entire
pipeline end-to-end:

1. `build_test_project` synthesizes a `Project` with two 2-second video
   clips (`color=c=red:size=320x240:rate=24:duration=2` and blue) plus
   a 4 s sine-wave dialogue and music asset (`sine=frequency={440|220}`).
2. The test runs `build_filtergraph` against the project and
   constructs `render_argv` with the same `;`-joined filter string.
3. It invokes `ffmpeg` directly with the argv.
4. **Content check.** `ffprobe` parses the output and asserts both
   `video` and `audio` streams are present, and that the longest
   stream duration is within 1 s of the timeline's `4000 ms`.
   The check prevents regressions where a wrong `-map` selection
   picks a raw input stream instead of the composited result and
   silently produces the wrong MP4.

## 6. Known gaps

These are open items the v1 design accepts:

- **`Transition.kind`** is defined on `Clip` (`fade` | `dip-to-black`
  | `crossfade` | `none`) but the filtergraph currently hard-codes
  `xfade=transition=fade:duration=0.5` between adjacent clips. A kind
  lookup that emits `xfade=transition=…` (or `fade`/`dipblack` filter
  chains) per the joining clip is the next step.
- **Per-line dialogue envelope** — ducking today uses the *first*
  dialogue window's bounds for the whole dialogue track. A
  SentenceTimestamps-aware per-clip envelope that dips during each
  line independently is tracked for v2.
- **Speed (`setpts` + `atempo`)** — not surfaced in `Clip` v1.
- **Per-clip filters** (grayscale, LUT, vignette) — typed list
  accepted by data model but the orchestrator ignores them today.
- **Two-pass encode** — `RenderOptions.twoPass` is parsed but the
  renderer ignores it.
