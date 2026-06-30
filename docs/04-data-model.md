# 04 — Data Model

> Canonical entity schemas for a Lumio project. TypeScript interfaces are the
> source of truth (persisted as JSON); the Rust side mirrors the shapes it
> touches. Projects are local-first under `$APPDATA/lumio/<projectId>/`.

## Top-level project

```ts
interface Project {
  id: string;                 // uuid
  name: string;
  createdAt: string;          // ISO
  updatedAt: string;
  locale: "en" | "ko";        // screenplay language (affects TTS + LLM)
  aspectRatio: "16:9" | "9:16" | "2.39:1";
  scenario: string;           // the original free-text idea
  screenplay: Screenplay;
  lookDev: LookDev;           // references + characters
  timeline: Timeline;
  assets: Asset[];            // all generated artifacts
  voices: Voice[];            // cloned / designed / system voices in use
  renderJobs: RenderJob[];
  budget?: ProjectBudget;      // spend cap; see docs/12 §7
}
```

```ts
interface ProjectBudget {
  limitUsd: number;            // user-set spend cap for this project
  spentUsd: number;            // running actual, debited per Asset
  hardStop: boolean;           // block generations when spent >= limit
  currency: "USD" | "EUR" | "JPY"; // display currency for the cap
}

interface ManualBalance {
  /** Starting balance for pay-as-you-go keys that have no Token Plan
   *  endpoint. The local ledger still debits `balance.spentUsd` below
   *  this figure for the header badge fallback. */
  startingBalanceUsd: number;
  currency: "USD" | "EUR" | "JPY";
}
```

## Screenplay → Scene → Shot

```ts
interface Screenplay {
  acts: Act[];
  rawExpand?: string;         // LLM draft before structuring
}

interface Act {
  id: string;
  title: string;
  summary: string;
  scenes: Scene[];
}

interface Scene {
  id: string;
  heading: string;            // "INT. COFFEE SHOP — DAY"
  location: string;
  timeOfDay: "day" | "night" | "dawn" | "dusk";
  mood: string;
  dialogue: DialogueLine[];   // ordered
  shots: Shot[];
  lookDevRefs: string[];      // reference ids
  environmentSeedAssetId?: string; // locked location image; i2v seed for all shots (continuity; docs/05)
}

interface DialogueLine {
  id: string;
  characterId: string;
  text: string;
  direction?: string;         // "(whispering)"
  voiceId?: string;           // assigned voice
  audioAssetId?: string;      // synthesized speech asset
}

interface Shot {
  id: string;
  sceneId: string;
  index: number;              // order in scene
  shotType: string;           // "WIDE", "OTS", "CU", …
  description: string;        // director's intent
  prompt: string;             // model-ready video prompt (M3-engineered)
  cameraCommands: string[];   // e.g. ["Push in", "Static shot"]
  mode: "t2v" | "i2v" | "fl2v" | "s2v";
  chaining: "none" | "i2v" | "fl2v"; // how this shot inherits the prior shot's visual state (docs/05)
  keyFrameAssetId?: string;   // i2v/fl2v reference image
  lastFrameAssetId?: string;  // fl2v
  subjectRefAssetId?: string; // s2v face
  duration: 6 | 10;
  resolution: "720P" | "768P" | "1080P";
  taskId?: string;            // MiniMax task id
  clipAssetId?: string;       // resolved local video asset
  status: "draft" | "queued" | "generating" | "ready" | "failed";
}
```

## Look development (references + characters)

```ts
interface LookDev {
  characters: Character[];
  locations: Reference[];
  props: Reference[];
  moodBoard: Reference[];     // color/texture references
}

interface Character {
  id: string;
  name: string;
  description: string;        // appearance, costume, era
  subjectRefAssetId?: string; // canonical face image (drives s2v consistency)
  voiceId?: string;           // assigned MiniMax voice
  altImages: string[];        // asset ids — variations/expressions
}

interface Reference {
  id: string;
  kind: "location" | "prop" | "mood";
  prompt: string;
  assetIds: string[];         // generated images
  aspectRatio: string;
}
```

## Assets

```ts
type AssetKind = "image" | "video" | "audio-speech" | "audio-music" | "sfx";

interface Asset {
  id: string;                 // local uuid; independent of MiniMax file_id
  kind: AssetKind;
  path: string;               // local file under project assets/
  mime: string;
  width?: number;
  height?: number;
  durationMs?: number;
  costUsd?: number;           // actual cost debited to Project.budget (docs/12 §7)
  source: {                   // provenance
    endpoint: string;         // e.g. "/v1/video_generation"
    model: string;
    fileId?: string;          // MiniMax file_id (when applicable)
    prompt?: string;
    taskId?: string;
  };
  createdAt: string;
}
```

## Timeline

```ts
interface Timeline {
  tracks: Track[];
  durationMs: number;         // computed
  fps: number;                // render fps
}

interface Track {
  id: string;
  kind: "video" | "dialogue" | "music" | "sfx";
  clips: Clip[];
  locked?: boolean;
  muted?: boolean;
  volume?: number;            // 0..1 (audio tracks)
}

interface Clip {
  id: string;
  assetId: string;            // references Asset.id
  trackId: string;
  startMs: number;            // timeline position
  inMs: number;               // source in-point
  outMs: number;              // source out-point
  // per-clip effects (optional): transition, filter, transform, speed
}
```


## Ledger

Per-generation cost ledger persisted at `<project>/ledger.json`. Every
successful MiniMax call debits a `UsageEntry` here; the header badge
uses the running total when the live Token Plan endpoint isn't
available.

```ts
type BudgetCurrency = "USD" | "EUR" | "JPY";

interface UsageEntry {
  id: string;
  kind: AssetKind;
  costUsd: number;
  currency: BudgetCurrency;
  model: string;
  occurredAt: string;          // ISO
  label: string;               // short human label, e.g. "video clip"
}
```

## Render

```ts
type RenderResolution = "720p" | "1080p" | "4k";
type RenderCodec = "h264" | "h265" | "vp9";

interface RenderJob {
  id: string;
  startedAt: string;
  finishedAt?: string;
  status: "queued" | "rendering" | "done" | "failed";
  outputPath?: string;
  ffmpegLog?: string;
  options: {
    resolution: RenderResolution;
    fps: number;
    format: "mp4";
    codec: RenderCodec;
    twoPass?: boolean;
    bitrateKbps?: number;
  };
}
```

## Voices

The five-system voice ids the UI surfaces are a curated subset of the
MiniMax catalog:

```ts
type Language = "en" | "ko" | "zh" | "ja" | "es";
type VoiceOrigin = "system" | "cloned" | "designed";

interface Voice {
  id: string;                 // MiniMax voice_id (system) or local id (clone)
  label: string;
  language: Language;
  origin: VoiceOrigin;
  fileId?: string;            // clone sample
  characterId?: string;       // assigned character
}
```


## Persistence layout

```
$APPDATA/lumio/
├─ projects/
│  └─ <projectId>/
│     ├─ project.json        # the Project entity above
│     ├─ screenplay.json
│     ├─ timeline.json
│     └─ assets/
│        ├─ img/<assetId>.png
│        ├─ vid/<assetId>.mp4
│        └─ aud/<assetId>.mp3
└─ settings.json             # non-secret preferences (theme, defaults)
```

Secrets (the API key) live in a separate TOML file (`$APPDATA/lumio/secrets.toml`), **not** here.

## Invariants

- An `Asset` is immutable once written; regenerating creates a new asset and
  updates the referencing `shot.clipAssetId` / `reference.assetIds`.
- `Shot.status` is the single source of truth for generation progress; the UI
  derives badges from it.
- `Character.subjectRefAssetId` is what every `s2v` shot for that character
  references — change it once to re-cast the character across the film.
- The timeline references only local `Asset.id`s, never MiniMax download URLs.
- `Shot.chaining` decides how a shot inherits the previous shot's ending
  visual state (i2v = last-frame seed; fl2v = last-frame + directed end frame);
  see [05 — Movie Pipeline](05-movie-pipeline.md#cross-cutting--visual-continuity-across-shots).
- Every completed generation debits `Project.budget.spentUsd` via
  `Asset.costUsd`; with `hardStop`, generation is blocked at the limit.
