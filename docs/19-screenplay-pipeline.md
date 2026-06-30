# 19 — Screenplay Pipeline (Scenario → Full Expansion)

> Replaces the single-pass `expandScreenplay` with a fixed 4-stage pipeline.
> Every stage is a catalog-tracked job. No agent loop — the pipeline is
> deterministic from start to finish, and every partial result survives
> navigation and app restart.

## Why

The single M3 call (`expandScreenplay`, `src/lib/screenplay.ts:222`) has three
problems:

1. **Truncation.** `feature` length (45 shots, 8192 max-token cap) already
   fails — `src/lib/screenplay.ts:243-253` throws `truncatedUnparseable` as a
   self-diagnosed limit.

2. **Cheap output.** Character cards are bare `{name}` stubs extracted from
   JSON, with no appearance/costume/voice prompt. Music is absent entirely.
   A single call cannot deliver all of these.

3. **Navigation death.** `handleExpand` holds `expanding`/`liveDraft`/
   `inFlightRef` in component-local `useState` (`screenplay.tsx:46-50`).
   Leaving the route unmounts the page; the in-flight Rust stream keeps
   running but the UI discards the result. The `jobs/` catalog (doc 18)
   already solves this for Video/Speech/Music — screenplay is the last
   holdout.

## What stays the same

- `expandScreenplay` is **not deleted**. It remains as a documented fallback.
  The default path for ALL lengths is the pipeline. `expandScreenplay` is the
  escape hatch: compiles, passes typecheck, invocable manually — it is not
  the default.
- `regenerateAct` / `regenerateScene` / `regenerateShot` are untouched.
- `streamAccumulate` (`screenplay.ts:183-220`) is reused by every new stage
  primitive.
- All existing `minimax://text-delta` / `minimax://job` events stay.
- `run_tracked_sync` in `commands.rs:62-86` and the frontend-facing catalog
  commands (`jobs_register` through `jobs_fail` in `tauri.ts:228-242`) stay.
  One new Rust command (`write_partial`, a thin atomic file writer).
- Existing projects load as before. The new partials are additive; legacy
  `screenplay.json` and `lookdev.json` are never deleted.

## The pipeline

```
Stage 0 ── expandOutline() ──► outline.json
  │                              { premise, characters: CharacterRoster[],
  │                                acts: ActSkeleton[]  (no shots/dialogue) }
  ▼
Stage 1 ── expandCharacter() × N ──► characters/<id>.json
  │                                    { appearance, costume, voice, appearancePrompt }
  ▼
Stage 2 ── expandAct() × M ──► screenplay/acts/<id>.json
  │                              { scenes: [{ shots, dialogue }] }
  ▼
Stage 3 ── expandMusicBrief() ──► music_brief.json
                                    { global: Cue, perAct: ActCue[] }
```

### Stage 0 — expandOutline

**Input:** scenario, locale, length, aspectRatio, mood, existing character
          names (from lookdev, if any)

**Output:** `Outline { premise, characters: CharacterRoster[], acts: ActSkeleton[] }`

**System prompt:** "Output only act skeletons and a character roster. No shots,
no dialogue. Include a 2–3 sentence story premise. Each character gets only
`{id, name, role}` — no appearance."

**Settings:** `stream: true`, `maxTokens: 4096`, `temperature: 0.7`

**Live draft:** Yes — the screenplay page shows the outline streaming in
real time via the `useExpand` store (accumulated buffer).

**Persistence:** Written to `outline.json` on completion. Consumed by
Stage 1 and Stage 2 as input. After the pipeline finishes, the outline is
no longer needed — it is an intermediate artifact. Retained on disk for
resume/idempotency (file existence = "Stage 0 done").

### Stage 1 — expandCharacter

**Input:** outline.premise + one roster entry + mood string

**Output:** `CharacterCard { id, name, role, appearance, costume, voice: {tone, pitch, pace, prompt}, appearancePrompt }`

**System prompt:** "Fill this character's appearance, costume, voice profile,
and an image-generation prompt for look-dev. JSON single object."

**Settings:** `stream: false`, `maxTokens: 1024`, `temperature: 0.5`

**Fan-out:** `Promise.allSettled` over the roster. One catalog job per card.
`appearancePrompt` is the input to `image-01` for the character's subject
reference face (Stage 1.5 — look-dev, separate step).

**Persistence:** Written to `characters/<id>.json` on each card completion.
Also merged into the in-memory `lookDev.characters` via `mutateCurrent` +
`persistCurrent`. Survives app restart.

### Stage 2 — expandAct

**Input:** outline.premise + completed CharacterCard[] + one outline ActSkeleton
          + locale

**Output:** flesh `Act` with filled `scenes[].shots[]` and `scenes[].dialogue[]`

**System prompt:** "Given the story premise, the established characters, and
this act's outline, write the full act with all shots and dialogue. Character
IDs must match the provided cards."

**Settings:** `stream: true`, `maxTokens: 8192` (feature) / `4096` (short),
`temperature: 0.7`

**Fan-out:** `Promise.allSettled` per act. One catalog job per act. Streaming
live draft per act (the store accumulates per-act buffers).

**Persistence:** Written to `screenplay/acts/<id>.json` on each act completion.
The in-memory `screenplay.acts` array is assembled at load time from the
per-act directory. Survives app restart.

### Stage 3 — expandMusicBrief

**Input:** outline.premise + completed CharacterCard[] + completed Acts[]
          + mood string

**Output:** `MusicBrief { global: Cue, perAct: ActCue[] }`

**System prompt:** "Based on the completed screenplay, draft a music cue sheet
with mood, suggested BPM, genre, and per-act thematic motifs. JSON object."

**Settings:** `stream: false`, `maxTokens: 2048`, `temperature: 0.8`

**Not auto-executed.** The brief is saved to `music_brief.json` and pre-fills
the Music page. The user edits and triggers actual generation via `music-2.6`
manually.

**Persistence:** Written to `music_brief.json` on completion. Loaded into the
Project tree on `store_open`. Survives app restart.

## Catalog integration

### Job kind

**Single `JobKind::Screenplay`.** Stages are differentiated by `titleArgs.label`:

| Stage | `titleArgs.label` | `JobRefs` |
|---|---|---|
| 0 | `"outline"` | — |
| 1 | `"character: <name>"` | `characterId` |
| 2 | `"act: <title>"` | `actId` |
| 3 | `"music brief"` | — |

All jobs use `project_id` in refs. The existing bell popover, progress bar,
Cancel/Dismiss/Retry actions, and history tab work without changes.

### Registration

Frontend-orchestrated via the existing catalog commands (`tauri.ts:228-242`):

```
jobsRegister(job)      → queued
jobsProgress(id, 0..1) → running + progress bar update
jobsComplete(id)       → succeeded
jobsFail(id, msg)      → failed
jobsCancel(id)         → cancelled (cooperative via cancel.rs)
```

**Why frontend, not Rust.** The stage primitives (~660 lines of prompt
building, JSON parsing, defensive normalization) live in TypeScript.
Porting them to Rust is a separate effort; for now the frontend owns the
M3 call and uses the catalog as a tracker — the same split doc 18 already
describes.

**Cancel semantics.** Stage 1 and 3 (`stream: false`) cancel at the next
`await`. Stage 0 and 2 (`stream: true`) unsubscribe from
`minimax://text-delta` and drop the accumulator buffer. Cancellation does
not abort the in-flight HTTP request (per doc 18 §Cancellation semantics).
Any stage result already written to disk is preserved.

## Store: `useExpand`

```ts
// src/stores/expand.ts
interface ExpandState {
  activeProjectId: string | null;

  stages: {
    outline:   StageSlot<Outline>;
    characters: Record<string, StageSlot<CharacterCard>>;
    acts:       Record<string, StageSlot<Act>>;
    music:      StageSlot<MusicBrief>;
  };

  // Accumulated streaming buffers (Stage 0 & 2)
  outlineBuffer: string;
  actBuffers: Record<string, string>;

  // Derived
  phase: 'idle' | 'outline' | 'characters' | 'acts' | 'music' | 'done';

  start(params: ExpandParams): Promise<void>;
  cancel(): void;
  reset(): void;
}
```

- **Route survival.** The store is imported at module scope — it lives as
  long as the webview process. `screenplay.tsx` reads `useExpand.stages`
  instead of local `useState`. Navigating away and back preserves the
  in-flight state, accumulated buffers, and completed stage results.
- **Per-stage persist.** On each stage completion, the store writes the
  result to its partial file. Characters and acts also merge into the
  in-memory project tree via `mutateCurrent`. On `phase === 'done'`, the
  store calls `persistCurrent` and triggers a git savepoint.

## Data model

### New types (both sides)

New Rust structs in `src-tauri/src/project/model.rs`, mirrored in
`src/lib/project.ts` (per AGENTS.md: types are the contract):

```rust
// Outline — Stage 0 output, intermediate artifact, persisted only for resume
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Outline {
    pub premise: String,
    pub characters: Vec<CharacterRoster>,
    pub acts: Vec<ActSkeleton>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CharacterRoster {
    pub id: String,
    pub name: String,
    pub role: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActSkeleton {
    pub id: String,
    pub title: String,
    pub summary: String,
    pub scenes: Vec<SceneSkeleton>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SceneSkeleton {
    pub id: String,
    pub heading: String,
    pub location: String,
    #[serde(default)]
    pub time_of_day: TimeOfDay,
    #[serde(default)]
    pub mood: String,
}

// MusicBrief — Stage 3 output, persisted to music_brief.json
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MusicBrief {
    pub global: MusicCue,
    pub per_act: Vec<ActMusicCue>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MusicCue {
    pub mood: String,
    #[serde(default)]
    pub suggested_bpm: Option<u32>,
    #[serde(default)]
    pub genre: String,
    #[serde(default)]
    pub motif: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActMusicCue {
    pub act_id: String,
    pub cue: MusicCue,
}
```

### Project model additions

Two new optional fields on the `Project` struct (Rust + TS):

```rust
// In model.rs Project struct
#[serde(skip_serializing_if = "Option::is_none")]
pub outline: Option<Outline>,
#[serde(skip_serializing_if = "Option::is_none")]
pub music_brief: Option<MusicBrief>,
```

`outline` is serialized as a partial (`outline.json`) — the `Project` field
is a load-time convenience so the frontend can access it without a separate
file read. `music_brief` is a first-class persisted field.

## Storage: partial files

### Authority model — per-act files are the source of truth

`screenplay.json` today carries `{ acts: [...] }` — the full tree. The
collision: `serialize_partials` (`store.rs:271`) writes the full in-memory
`project.screenplay` on every `store_save`. If per-act files also exist,
the two sources *will* diverge — every persist re-flattens all acts into
`screenplay.json`, while `screenplay/acts/*.json` hold the authoritative
stage artifacts.

**Decision: `Screenplay` stops serializing `acts` when per-act files exist.**
On load, `store_open` assembles the acts array by reading
`screenplay/acts/*.json` in outline order. On save, `serialize_partials`
writes `screenplay.json` with `acts: []` (empty) when the
`screenplay/acts/` directory is present. The per-act files are the single
writer and single authority for act content.

This is load-time composition — the `Screenplay { acts: Vec<Act> }` struct
is unchanged at the type level. No downstream consumer (frontend, render,
timeline) sees a changed shape.

### New partials

```
outline.json                  ← Stage 0 output (intermediate, retained for resume)
characters/<characterId>.json ← Stage 1 output (one per card)
screenplay/acts/<actId>.json  ← Stage 2 output (one per act) — AUTHORITY for act content
music_brief.json              ← Stage 3 output
```

Existing files are never deleted:

```
scenario.md                   ← user's free text (unchanged)
screenplay.json               ← carries acts:[] when per-act files exist
lookdev.json                  ← characters + references (enriched by Stage 1)
timeline.json, voices.json    ← unaffected
```

### store.rs changes

`serialize_partials`:

- `screenplay.json` skips the `acts` payload when `screenplay/acts/` exists
  (writes `acts: []`). Prevents the re-flattening collision.
- Adds `outline.json`, `music_brief.json` as new partials.
- Per-act files and per-character files are written individually by the
  frontend (via a new `write_partial` command or direct `persistCurrent`
  merge). The frontend is the sole writer of these files, consistent with
  the existing write-ownership model (doc 17 §Write ownership).

`store_open` layer order:

1. Load `project.json` (meta) as today.
2. Layer `outline.json` → set `project.outline`.
3. Layer `characters/*.json` → merge into `project.lookDev.characters`.
4. Layer `lookdev.json` → merge remaining character fields.
5. **If `screenplay/acts/` directory exists**: read every `<id>.json`,
   order by outline act sequence, assemble `project.screenplay.acts`.
6. **Else**: layer `screenplay.json` as today (legacy single-file path).
7. Layer `music_brief.json` → set `project.music_brief`.

Add a new frontend-facing command (`write_partial`) for the frontend to
write individual partial files without going through the full
`serialize_partials`/`store_save` round-trip:

```rust
#[tauri::command]
fn write_partial(
    project_id: String,
    name: String,       // "outline", "music_brief", or "characters/<id>"
    bytes: Vec<u8>,
    app: AppHandle,
) -> Result<(), String> { ... }
```

This is the atomic write path (`temp + rename`) the frontend calls after
each stage completion.

### vcs.rs

No code changes. `stage_and_write_tree` already adds every non-ignored
working-tree entry. New partials are automatically tracked. Savepoint
labels gain new milestones:

| Trigger | Label |
|---|---|
| Pipeline complete | `screenplay: pipeline complete (N characters, M acts)` |
| Stage 1 complete | `characters: N cards locked` |
| Stage 2 per-act | `act: "<title>" fleshed` |

## Migration

On first `store_open` after the upgrade, existing projects with a
`screenplay.json` but no `screenplay/acts/` directory are migrated:

1. Extract acts from `screenplay.json` → write `screenplay/acts/<id>.json`
   for each non-empty act.
2. Extract characters with appearance from `lookdev.json` → write
   `characters/<id>.json`.
3. Write `outline.json` with `premise: ""` and a roster from existing
   character names.
4. Write a flag file (`.lumio-pipeline-v1`) to mark migration complete.
5. Leave `screenplay.json` and `lookdev.json` in place.

The migration is non-destructive and idempotent: if any step fails, the
flag is not written and the project loads exactly as before. Reversal is
trivial — delete the flag + new partials, reload.

## Resume (idempotent restart)

File existence is the single source of truth for "this stage is done."

```
expand.start():
  if outline.json exists → skip Stage 0
  for each character in roster:
    if characters/<id>.json exists → skip
  for each act in outline.acts:
    if screenplay/acts/<id>.json exists → skip
  if music_brief.json exists → skip Stage 3
```

If the user changes the scenario or length between runs, a hash of the
scenario is compared against the stored `outline.json → meta.scenarioHash`.
A mismatch invalidates the outline and all downstream stages, triggering a
full re-run with a confirmation dialog.

## UI

### Screenplay page

The "Expand" button becomes `[Sparkles] Expand screenplay`. While running,
a progress card replaces it below the header:

```
┌──────────────────────────────────────────────────────┐
│ ▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓ │
│ Outline ✓  →  Characters 2/5  →  Act 1/3  →  Music  │
│                                              [Cancel] │
└──────────────────────────────────────────────────────┘
```

Each stage row mirrors a catalog job: spinner for `running`, check for
`succeeded`, X for `failed`.

During Stage 0 and Stage 2, the existing `liveDraft` card
(`screenplay.tsx:80`) reads from `useExpand.outlineBuffer` /
`useExpand.actBuffers[actId]` instead of local `useState`. The card
persists across navigation because the store does.

### Character page

After Stage 1, `lookdev.tsx` auto-reflects the new character cards via the
existing `useProjects` reactivity. Each card's `appearancePrompt` is
pre-filled — the user can immediately generate the subject reference face.

### Music page

After Stage 3, `music.tsx` reads `project.music_brief` (loaded from
`music_brief.json` on project open). The cue sheet is pre-filled; the
user adjusts and triggers generation.

## Failure modes

| Failure | Recovery |
|---|---|
| Stage 0 JSON truncated | Job failed. User retries or switches to `short` length. |
| Stage 1 single card fails | That card's job failed; other cards succeeded. User retries the failed card. |
| Stage 2 single act fails | That act's job failed; other acts succeeded. User retries the failed act. |
| Stage 3 brief truncated | Job failed. User retries. |
| User cancels mid-pipeline | All running jobs cancelled; completed stage files preserved. Resume picks up where it left off. |
| App crash | Completed stage files are on disk. Resume skips them. |
| Quota exhausted (429) | Jobs fail with the upstream error. User waits and retries. |
| Migration fails | Flag not written. Project loads from legacy partials unchanged. |

**Invariant:** A stage result written to disk is never lost. Failure only
affects the in-flight stage.

## What this does not touch

- `expandScreenplay` (fallback) — stays, compiles, not deleted.
- `regenerateAct` / `regenerateScene` / `regenerateShot` — stay.
- `commands.rs` — no new Tauri commands beyond the thin `write_partial`.
- `minimax/` — no new MiniMax endpoint integrations.
- Video, Speech, Music generation — unaffected.
- Timeline, Render — unaffected.

## Build order

The plan is complete — every piece designed, no deferred holes. The sequence
below is ordered to minimise regression risk. Two validation gates separate
the additive surface from the persistence migration surface.

### Wave 1 — Model + pipeline core

1. `src-tauri/src/project/model.rs` — add Rust structs: `Outline`,
   `CharacterRoster`, `ActSkeleton`, `SceneSkeleton`, `MusicBrief`,
   `MusicCue`, `ActMusicCue`. Add `outline` and `music_brief` fields
   to the `Project` struct (both `Option`, both `skip_serializing_if`).

2. `src/lib/project.ts` — mirror the new types and `Project` fields.

3. `src-tauri/src/project/store.rs` — add the `write_partial` command
   (thin atomic file writer: temp + rename on same filesystem). Add
   `outline.json` and `music_brief.json` to `store_open` layer loading
   (each is `Option`-gated — if file absent, field stays `None`; existing
   load path untouched). Do NOT touch `serialize_partials` or the
   `screenplay.json` authority model yet.

4. `src/lib/screenplay.ts` — add four stage primitives:
   `expandOutline`, `expandCharacter`, `expandAct`, `expandMusicBrief`.

5. `src/stores/expand.ts` — `useExpand` Zustand store with `start()`,
   `cancel()`, `reset()`, streaming buffer accumulators, catalog job
   registration per stage, per-stage file writes via `write_partial`,
   and idempotent resume logic.

6. `src/routes/screenplay.tsx` — `handleExpand` routes ALL lengths through
   `useExpand.start()`. Add `<ExpandProgressCard />`. Wire `liveDraft`
   card to `useExpand` buffers.

7. `src/i18n/locales/{en,ko}.json` — keys for stage labels, progress UI,
   error/warning messages.

8. `docs/06-prompt-engineering.md` — add the four stage prompts and
   JSON schemas.

### Gate 1 — Pipeline validation

- `bun run build` passes (frontend typecheck + Vite build).
- `cargo check --manifest-path src-tauri/Cargo.toml` passes.
- Pipeline runs end-to-end with a mock M3 server.
- Existing project opens and saves correctly (legacy `screenplay.json` with
  acts array still loads; `write_partial` is unused until pipeline runs).
- `expandScreenplay` single-call fallback still works.
- Navigation to `/lookdev` and back during pipeline run → progress survives.
- Catalog bell popover shows per-stage jobs.

### Wave 2 — Persistence authority switch + migration

9. `src-tauri/src/project/store.rs` — complete the authority switch:
   - `serialize_partials`: when `screenplay/acts/` exists, write
     `screenplay.json` with `acts: []`.
   - `store_open`: when `screenplay/acts/` exists, assemble acts from
     per-act files.
   - Add one-shot non-destructive migration gated behind
     `.lumio-pipeline-v1` flag file.

### Gate 2 — Migration validation

- `cargo check` passes.
- Migration runs on a real existing project (or a test fixture with
  pre-existing `screenplay.json` + `lookdev.json`).
- Migrated project loads correctly: all acts, characters, dialogue intact.
- `screenplay.json` on disk now carries `acts: []` when per-act files exist.
- Rollback test: delete `.lumio-pipeline-v1` flag + `screenplay/acts/` +
  `characters/` + `outline.json` + `music_brief.json` → project loads
  from legacy partials unchanged.
- Pipeline resume from migrated partials works (skip completed stages).

## Decisions (made, not asked)

| Decision | Choice | Why |
|---|---|---|
| Agent loop? | No | Coherence drift, quota cost, no deterministic cancel point. |
| Single M3 call for feature? | No | Already truncated (`truncatedUnparseable`). |
| Pipeline shape | Fixed 4-stage fan-out | Deterministic, stage outputs are files, resume is trivial. |
| Job kind | Single `JobKind::Screenplay` | Simpler catalog surface; `titleArgs.label` distinguishes stages. |
| Catalog registration | Frontend via `jobs_register`/etc. | TS primitives stay in TS; no Rust port required. |
| Fan-out unit (characters) | One card per call | Independent failures isolated; ~1024 tokens each. |
| Fan-out unit (acts) | One act per call | One act = one catalog job; per-act progress in UI. |
| Music execution | Brief only; user triggers gen | Brief is small & reliable; actual gen burns music quota. |
| Live draft | Stage 0 + Stage 2 | User sees screenplay forming; survives navigation via store. |
| Act authority | Per-act files; `screenplay.json` carries `acts: []` | No divergence between two write sources. |
| Migration | Auto, non-destructive, flag-gated | Legacy files never deleted; reversible by deleting flag. |
| Resume mechanism | File existence | Trivially idempotent; works after crash. |
| `expandScreenplay` | Kept as documented fallback | Default is pipeline; single-pass is escape hatch. |
| `outline` persistence | File + Project field (intermediate) | Retained for resume; loaded on `store_open`; consumed by pipeline stages. |
| `music_brief` persistence | File + Project field | First-class artifact; survives app restart; Music page reads from project tree. |
