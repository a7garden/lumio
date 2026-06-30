# 19 — Music Screen UI/UX

> Rewrite of the `/music` page: scene-aware prompt generation, clean
> lyrics panel that follows the instrumental toggle, mood/genre chips,
> proper progress through the jobs catalog, and a separated visual cover
> flow. Documents the design **before** the implementation lands so the
> reviewer and the maintainer can sign off on shape first.

This doc supersedes the UI-shape section in
[10 — Music Generation](10-music-generation.md#ui-shape-srcroutesmusictsx)
and the lyric/cover panel behaviour described there. The backend contract
in `src-tauri/src/minimax/music.rs` and `src-tauri/src/project/music_cover.rs`
is unchanged — every change here is in `src/routes/music.tsx`, a new
`src/lib/music-brief.ts`, and i18n.

## 0 — Problems with the current screen

The current `src/routes/music.tsx` (281 lines) has six user-visible problems
that this rewrite fixes together — they are coupled, not independent:

| # | Problem | Evidence | Severity |
|---|---|---|---|
| 1 | **No scene-awareness.** The director writes the mood prompt from scratch every time. The screenplay already has `Scene.heading`, `Scene.location`, `Scene.timeOfDay`, `Scene.mood` and the project's `VisualDirection` — none of it is used to seed the music prompt. | `music.tsx:35` `prompt` is bare `useState("")`; `draftLyrics()` falls back to `current.scenario.slice(0, 200)` (line 96). | High |
| 2 | **Lyrics panel shows only after a draft.** The lyrics `<Textarea>` is gated on `lyrics && …` (line 185), so the user only sees a lyrics editor if `Draft Lyrics` ran first. Hand-written lyrics, the "use these lyrics" checkbox, the in-place editor, and any further `Draft / Refine` actions all live behind that gate. | `music.tsx:185-204` — the entire lyrics block is wrapped in `{lyrics && (…)}`. | High |
| 3 | **Instrumental checkbox is wired inversely and confusingly.** The form's submit uses `useLyrics ? false : instrumental` (line 80) and the `instrumental` checkbox itself `disabled={useLyrics}` (line 179) — three pieces of state (`useLyrics`, `instrumental`, `lyrics`) interact in three files. The visual layout puts the instrumental toggle next to the lyric-draft link as a same-row peer, which misleads the user into thinking they are related. | `music.tsx:171-184`. | High |
| 4 | **Two cards, but the second is mis-labelled.** Card 2's i18n key is `music.cover.title = "커버 아트 / Cover Art"` (en/ko lines 486-487), but the form is the **musical cover** (`music_cover` command — re-style an existing track's melody/structure with a new style prompt). There is **no visual album-art feature** wired today, and the i18n labelling actively confuses the user. | `music.tsx:217-261` posts to `musicCover`, which is the **audio re-style** flow. | High |
| 5 | **Progress is opaque.** `busy` is a local boolean; only a single button shows a spinner. The bell badge already counts the music/lyrics job, but the in-page progress bar, the "queued" state, and the failure message all happen out-of-band on the notification popover. Going to another tab and back resets `busy` until the next `liveJob` is found, so a long generation that already succeeded can show "Loading…" if the user navigates back mid-flight. | `music.tsx:39-62`, `:107-129`. | Medium |
| 6 | **No mood/genre/tempo scaffolding.** The director types adjectives. `lookdev-brief.ts` already uses chip-bars (`WEATHER_TAGS`, `ATMOSPHERE_CHIPS`) to scaffold location prompts; the music screen has no equivalent. There is no BPM/tempo slider, no genre chips, no vocal-style chips. | `music.tsx:151-159` — only a 2-row Textarea. | Medium |

The rewrite fixes all six together because the same shape (a "compose" panel)
needs to serve scene-aware prompts, instrument selection, lyrics editing, and
progress, and the "cover" panel needs to be split from the visual album-art
intent.

## 1 — Top-level structure

Three vertically stacked **sections** inside one `mx-auto max-w-5xl` page
(widened from `4xl` to fit the chip rows comfortably):

```mermaid
flowchart TB
  subgraph MusicPage["/music"]
    direction TB
    H[Header: title + subtitle<br/>+ Token Plan pill] --> SEC1
    H --> SEC2
    H --> SEC3
    SEC1[1. Compose track<br/>Scene chips → Mood chips → Genre chips<br/>Tempo slider<br/>Prompt textarea<br/>Instrumental switch<br/>Lyrics panel<br/>Progress bar + Generate] --> TRACKS
    SEC2[2. Track library<br/>Grid of audio-music assets<br/>Play / rename / assign to scene<br/>Re-style (musical cover)<br/>Generate visual cover art] --> TRACKS
    SEC3[3. Visual cover art<br/>Hidden until first track exists<br/>Reference track dropdown<br/>Style prompt<br/>Generate visual cover] --> TRACKS
    TRACKS[(assets/audio-music)]
  end
```

**Layout rules:**

- Section 1 = `Compose`. Always visible. Hero of the page.
- Section 2 = `Track library`. Hidden until at least one `audio-music` asset
  exists; otherwise the empty state is a single sentence under Section 1.
- Section 3 = `Visual cover art`. Hidden until Section 2 has at least one
  track. Lives inside Section 2's track detail drawer, **not** as a top-level
  card (see §6).
- Width: `max-w-5xl` so the chip rows breathe.
- The cover-art-misnaming bug (Problem 4) is fixed by naming Section 2
  "Track library" and moving the *visual* cover into the per-track detail.

## 2 — Scene-aware prompt generation

### 2.0 Naming and coexistence with the Rust `MusicBrief` cue sheet

`Project.musicBrief: Option<MusicBrief>` already lives in the data
model (`src-tauri/src/project/model.rs:402` for the Rust field,
`src/lib/project.ts:111` for the TS mirror) as a **stateful cue sheet**
that the screenplay pipeline is meant to populate:
`MusicBrief { global: MusicCue, perAct: Vec<ActMusicCue> }`. Its
concrete fields are `mood`, `suggestedBpm`, `genre`, `motif`. That is
the long-lived per-project artifact.

The work in this section is **not** that. §2 introduces a **separate,
stateless** compile step on the music page that turns chip + slider +
scene state into a `prompt: string` to feed `generateMusic`. To keep
the two concepts from sharing a name (the Rust `MusicBrief` and the
stateless input struct were both called `MusicBriefInput` in the
original draft, which would shadow each other in the IDE), the
stateless compile step is named:

- `compileMusicPrompt(input: MusicPromptInput): string` — the
  compiler
- `MusicPromptInput` — the input struct (was `MusicBriefInput`)
- `MusicChips` / `MoodChip` / `GenreChip` — the chip taxonomy (kept
  — does not collide with the Rust `MusicCue`)

The compile step reads `Project.musicBrief` when present and
**pre-fills the prompt from the project's global cue** so the
director never starts from an empty textarea when the cue sheet is
populated. The cue sheet and the compile step are read-write
complementary: the page can both read from `Project.musicBrief` and
write back to it via a future "Save to project" action. §2 does not
implement the write path — that is a separate follow-up. §2 only
reads.

### 2.1 Inputs

```ts
// src/lib/music-prompt.ts
export interface MusicPromptInput {
  project: Project;
  scene?: Scene;          // optional: when set, biases prompt to that scene
  chips: MusicChips;      // user-selected chip state
  tempoBpm?: number;      // slider value, 60..160
  freeform: string;       // the user's own additions
}
```

`Scene` is optional because not every project has scenes yet, and the
director may want a project-wide theme (opening credits, montage) rather
than a per-scene underscore. When `scene` is set, the prompt line is
anchored to that scene; when it is unset, the prompt is anchored to
the project's `VisualDirection` (the film's overall look, which already
defines a mood) — **and when `Project.musicBrief` is set, its `global`
cue seeds the chip and BPM defaults first** so the form opens pre-
filled.

### 2.2 Chip vocabulary

`MusicChips` is the music-screen analogue of `LocationBadgeState`. Two
orthogonal chip groups plus one slider:

```ts
// src/lib/music-brief.ts
export type MoodChip =
  | "tense" | "melancholy" | "uplifting" | "mysterious"
  | "romantic" | "epic" | "playful" | "dreamy"
  | "dark"    | "hopeful" | "ominous"  | "serene";
export type GenreChip =
  | "orchestral" | "piano"        | "synthwave"   | "lofi"
  | "rock"       | "jazz"         | "electronic"  | "ambient"
  | "acoustic"   | "cinematic"    | "choral"      | "world";
export interface MusicChips {
  moods: MoodChip[];   // multi-select; 0..3 chips
  genres: GenreChip[]; // multi-select; 1..3 chips
}
```

The chip labels are i18n keys (`music.chip.mood.tense` etc.) so the UI
stays localised. Chips are visualised using the existing
`<Badge>` primitive in toggle-on/active variant — same pattern as
`WEATHER_TAGS` in `lookdev.tsx`.

Tempo is a single `<Slider>` 60..160 BPM, default 92 (the doc-10
recommendation). Music-2.6 has no dedicated BPM field, so the BPM is
encoded into the prompt text — see §2.3.

### 2.3 Compiler

```ts
// src/lib/music-prompt.ts — exported function
export function compileMusicPrompt(input: MusicPromptInput): string;
```

The compiler concatenates the following clauses in order, comma-separated
(`compileLocationBrief` precedent):

1. **Scene anchor** — if `scene` provided, `"for scene: <heading> (<location>, <timeOfDay>)"`.
2. **Project mood anchor** — otherwise, `compileMoodHint(project.style)`.
   When `project.musicBrief?.global` is set, its `mood` field
   **overrides** `compileMoodHint` for this slot — the cue sheet wins
   over the visual direction's mood hint.
3. **Style suffix** — `compileStyleBrief(project.style)` *truncated to
   ~80 chars*; provides the visual-film tonal context (noir, watercolor,
   anime cel). Reuses the existing helper, never duplicates its job.
   When `project.musicBrief?.global.genre` is non-empty, it **replaces**
   the genre slot in §2.3 step 5 (see below).
4. **Mood chips** — `"<mood> <mood> <mood>"`; empty when none selected.
5. **Genre chips** — `"<genre> instrumentation"` (e.g. `"orchestral
   instrumentation"`). If `project.musicBrief?.global.genre` is set,
   that value is used as the single genre token and the chip genre
   selection is ignored (the cue sheet has precedence for genre).
6. **Tempo** — `"~92 BPM"` when set, omitted otherwise. If
   `project.musicBrief?.global.suggestedBpm` is set, it overrides the
   slider value for the prompt.
7. **Freeform** — the director's typed words, verbatim.

Output is **not** length-capped. docs/06's ~120-char budget is a
screenplay (M3 text) constraint, not a music-2.6 prompt constraint.
The MiniMax music endpoint accepts much longer prompts, and
truncating the director's free-form instructions is the wrong
default. The compose UI surfaces the prompt length in a small
counter so the director can self-regulate.

The compiler is a pure function — easy to unit-test with a snapshot
per fixture. Ten fixtures land in `src/lib/music-prompt.test.ts`:
whole-film (cue empty), single-scene, full-chips, cue-overrides-
chips, freeform-preserved, empty-input, visual-direction-variation,
cue-bpm-overrides-slider, empty-cue-fields, tempo-rounding.
### 2.4 Scene picker

A `<Select>` sits above the chip rows labelled "For scene" with three
options:

- "Whole film (theme song / credits)" — `scene = undefined`.
- One entry per `Scene`, value = `scene.id`, label =
  `scene.heading` (e.g. `INT. COFFEE SHOP — DAY`).
- Hidden when the project has no screenplay yet (no `acts[0].scenes`).

Selecting a scene triggers a soft re-compile of the prompt preview (a
ghost-text line under the textarea, not a re-render storm).

## 3 — Lyrics panel: independent of `Draft Lyrics`

The lyrics panel becomes a first-class citizen of the compose form,
visible whenever **either** the user has typed lyrics **or** the
instrumental switch is off. Concretely:

```ts
const [lyrics, setLyrics] = useState("");
const [instrumental, setInstrumental] = useState(true);
const lyricsVisible = !instrumental || lyrics.trim().length > 0;
```

- The "Draft Lyrics" button is now one of **two** actions inside the
  lyrics panel header — the other is **Refine** (calls `generateLyrics`
  with `mode: "editing"` and the existing lyrics as the seed; see
  §3.2).
- The "Use these lyrics" checkbox is renamed to **Include vocals**
  (ko: "보컬 포함") — same effect, but reads as an inverse of
  Instrumental so the user no longer has to reverse-engineer the state
  machine.
- The Instrumental toggle becomes the master switch above the lyrics
  panel. Turning it **on** collapses the lyrics panel with a small
  `Discard lyrics?` confirmation only if `lyrics.trim()` is non-empty
  (i.e. the user wrote something they might lose); turning it **off**
  expands the panel and re-fills it from the last draft if there was
  one.

### 3.1 Panel shape

```mermaid
flowchart LR
  INST[Instrumental toggle<br/>switch on = hide panel] --> PANEL{Lyrics panel}
  PANEL -- panel visible --> HDR[Header: title + actions]
  HDR --> DRAFT[Draft Lyrics button]
  HDR --> REFINE[Refine button<br/>disabled if lyrics empty]
  PANEL --> TXT[Lyrics textarea<br/>min 4 rows, monospace font]
  PANEL --> CHARS[Char counter · section markers hint<br/>[Verse] [Chorus] [Bridge]]
```

The Draft / Refine actions both register a `lyrics` job through
`jobsRegister` so they appear in the header bell badge — currently a
lyrics generation runs without a job record, which is the source of
Problem 5.

### 3.2 Refine Lyrics — 3-layer contract change

`Refine` calls the same backend command as `Draft`, but with the current
lyrics text as a seed and the upstream `editing` mode. Today this is
**not possible** end-to-end: `music::lyrics()` in
`src-tauri/src/minimax/music.rs:84-86` hardcodes `mode: "write_full_song"`
and never sends `lyrics`, and the matching Tauri command is single-arg.
The upstream `/v1/lyrics_generation` API does support `editing` mode with
an existing lyrics seed (per `docs/10-music-generation.md` lines 449-450
and open gap #3 at lines 586-588) — it just isn't surfaced. Closing that
gap is a **prerequisite** for Refine to exist, and it touches all three
layers because of AGENTS.md's "Types are the contract" rule
(`src/lib/tauri.ts` mirrors `src-tauri/src/minimax/types.rs` and
`commands.rs`).

The three layers MUST land together in one PR. Splitting them leaves the
frontend calling a signature that does not exist, or vice versa.

#### Layer 1 — Rust: `src-tauri/src/minimax/music.rs`

Extend `lyrics()` to take an optional `seed`. When `seed.is_some()`, the
upstream body flips to `editing` mode and includes the seed as `lyrics`:

```rust
// src-tauri/src/minimax/music.rs (replace lines 83-97)
/// Generate lyrics. `mode` is `write_full_song` when `seed` is None,
/// and `editing` when `seed` is Some — MiniMax uses the seed as the
/// base text to refine rather than drafting from scratch.
pub async fn lyrics(
    http: &reqwest::Client,
    key: &str,
    theme: String,
    seed: Option<&str>,
) -> Result<String, MiniMaxError> {
    let url = format!("{}/v1/lyrics_generation", api_base());
    let mut payload = json!({
        "mode":  if seed.is_some() { "editing" } else { "write_full_song" },
        "prompt": theme,
    });
    if let Some(seed) = seed {
        payload["lyrics"] = json!(seed);
    }
    let text = http
        .post(&url)
        .headers(auth_headers(key)?)
        .json(&payload)
        .send()
        .await?
        .error_for_status()?
        .text()
        .await?;
    Ok(text)
}
```

The `Option<&str>` slice is the same shape `music_cover::generate_cover`
already takes for its `lyrics` parameter, so it is consistent with the
rest of the module. No new error variants; `MiniMaxError::Http` and
`MiniMaxError::Api` already cover the failure modes documented in
`10-music-generation.md` §Error handling.

#### Layer 2 — Rust: `src-tauri/src/commands.rs`

The Tauri command signature grows by one optional parameter. Tauri's
auto-deserialisation treats a missing JS field as `None` (verified by
the existing `minimax_generate_music` command, which already does the
same thing for `lyrics` / `instrumental` / `model`):

```rust
// src-tauri/src/commands.rs
#[tauri::command]
pub async fn minimax_generate_lyrics(
    theme: String,
    seed: Option<String>,            // NEW; None = Draft, Some = Refine
    state: State<'_, AppState>,
) -> Result<String, MiniMaxError> {
    let key = state.require_key()?;
    music::lyrics(&state.http, &key, theme, seed.as_deref()).await
}
```

The `require_key()` + `emit_remains(&state, &app).await` call pair from
`minimax_generate_music` should also be added here so the Token Plan
badge updates after a lyrics call — this is a behaviour parity fix, not
strictly required for Refine, but it closes the small inconsistency
that `music` updates the badge but `lyrics` does not.

#### Layer 3 — TS: `src/lib/tauri.ts`

Mirror the Rust signature. The default-`undefined` parameter is the
idiomatic TS shape (and is what the rest of this file uses for optional
Tauri command args):

```ts
// src/lib/tauri.ts — replace the single-arg wrapper
/**
 * Generate lyrics. Pass `seed` to refine existing lyrics instead of
 * drafting from scratch. Backend command:
 * `minimax_generate_lyrics(theme, seed?)` in
 * `src-tauri/src/commands.rs`. Upstream body switches to
 * `mode: "editing"` when `seed` is non-empty.
 */
export async function generateLyrics(
  theme: string,
  seed?: string,
): Promise<string> {
  return invoke<string>("minimax_generate_lyrics", {
    theme,
    seed: seed ?? null,
  });
}
```

`seed ?? null` is the TS→Rust marshalling convention for `Option<T>`
used everywhere else in this file (e.g. `VideoGenerateRequest.referenceImages`
→ `Option<Vec<…>>`). Do **not** change `seed` to a boolean — that would
prevent the future case where the backend wants to forward an actual
seed string, not just a flag.

#### Verification gate before §3 ships

`cargo check --manifest-path src-tauri/Cargo.toml` and `bun run typecheck`
both MUST pass. The CI order is:

1. Land layers 1+2 in a single Rust commit, run `cargo check`.
2. Land layer 3 in the matching frontend commit, run `bun run typecheck`.
3. Land the compose-form Refine UI in the same PR, behind the same
   feature gate if the team uses one. Do not merge any of the three
   layers to `main` without the other two.

This is the same contract discipline `AGENTS.md` demands for every
Tauri command: "If you touched `src/lib/tauri.ts`, the matching Rust
command/type was updated." Refine is the first lyrics change since that
rule was written, so it sets the precedent.

## 4 — Compose form: full shape

The compose section is one `<Card>` containing, in order:

1. **Header**: title (`t("music.compose.title")`),
   description (`t("music.compose.description")`).
2. **Scene picker row** (per §2.4). Whole row collapses to nothing if
   there are no scenes.
3. **Mood chips** — single row of 12 `<Badge toggle>` chips, multi-select
   capped at 3 (UI enforces). When 3 are selected, clicking another
   swaps with the oldest.
4. **Genre chips** — same shape, 12 chips, multi-select capped at 3.
5. **Tempo slider** — `<Slider value={[bpm]} min={60} max={160} step={1}/>`
   with the current BPM displayed. Default 92; `0` (off) hides the BPM
   phrase from the compiled prompt.
6. **Prompt textarea** — 3 rows (was 2). The compiled brief fills it
   automatically when chips/slider/scene change unless the user has
   started typing into it — at which point we stop overwriting (mirrors
   the "user owns the field once touched" pattern from
   `compileStyleBrief`'s UI).
7. **Instrumental switch** — `<Switch>` (new primitive, but identical to
   a styled checkbox; reuses the look from `theme-toggle`). `on` →
   `is_instrumental: true` in the request and the lyrics panel collapses
   (§3).
8. **Lyrics panel** (§3.1).
9. **Generate button row** — full-width on mobile, right-aligned on
   desktop. Shows:
   - A `Loader2` spinner + `t("music.generating")` while in flight.
   - A `Progress` bar (the existing `<Progress>` from `components/ui/`)
     when the in-flight job reports `progress` (see §5).
   - A `Cancel` button when the job is queued or running (calls
     `jobsCancel`).
10. **Error inline** — `Alert variant="destructive"` with the `errorMessage(err)`
    translation when the job fails.

The Token Plan pill in the header reads `t("header.tokenBadge.remaining")`
(already wired in `components/header/token-badge.tsx`) and links to the
settings page; it is the same pill every other route uses — no per-page
counter.

## 5 — Progress through the jobs catalog (Problem 5)

The compose form registers a `music` or `lyrics` job through the catalog
drivers already exposed in `src/lib/tauri.ts` (`jobsRegister`,
`jobsProgress`, `jobsComplete`, `jobsFail`) before invoking the MiniMax
call. This is the **same pattern `screenplay.tsx` already uses** for
streaming text — it is documented as the "generic catalog drivers"
section in `tauri.ts:218-225` and is the right tool for jobs whose
backend is synchronous from the webview's perspective but still need a
catalog record.

### 5.1 Job lifecycle

```ts
// inside compose-form's generate() — pseudo-shape
const job = await jobsRegister({
  id: uid("job-"),
  kind: "music",            // or "lyrics"
  label: prompt.slice(0, 60) || t("music.unnamedTrack"),
  refs: { projectId: current.id },
  status: "running",
  progress: 0,
  startedAt: nowIso(),
});
try {
  await jobsProgress(job.id, 0.1);
  const asset = await generateMusicAsset(...);
  await jobsProgress(job.id, 0.9);
  await jobsComplete(job.id, { assetId: asset.id });
  mutate((p) => ({ ...p, assets: [...p.assets, asset] }));
  await persist();
} catch (err) {
  await jobsFail(job.id, errorMessage(err));
  setError(errorMessage(err));
}
```

The same shape wraps `Draft Lyrics` and `Refine Lyrics` (`kind: "lyrics"`,
no assetId result, just a completion).

### 5.2 What the user sees

- **In-page**: the progress bar + spinner in §4.9 reads `liveJob.progress`
  from the existing `useJobs` selector (`music.tsx:46-59` already mirrors
  this idea but only sets `busy`). When `liveJob.status` is `running` but
  progress has not been emitted yet, the bar shows indeterminate; once
  any progress is emitted it shows the value.
- **Header bell**: already shows the count — no change needed. Clicking
  it navigates to `/music` and scrolls to the in-flight card.
- **Cross-tab**: the catalog survives navigation (Problem 5 was partly
  caused by `busy` being local state). Now `useJobs` is the truth, so
  leaving and returning shows the same progress without flicker.
- **Cross-restart**: jobs.json is persisted, so a restarted app that
  finds a still-running `music` job shows "Recovering…" in the compose
  card until the next event arrives.

### 5.3 Visual cover art and musical cover both register jobs

Both follow §5.1. Visual cover is `kind: "image"` (re-using the image
job's progress model). Musical cover is `kind: "music"` with a
`source` field distinguishing it (`{ endpoint: "/v1/music_generation",
model: "music-cover" }`). This is how the history tab can show
"Re-style of "Track 1"" vs. "New track" without per-kind hacks.

## 6 — Track library: per-track detail drawer (Problem 4)

The two-card row is replaced by a single **Track library** section that
is a `grid grid-cols-1 md:grid-cols-2 gap-3` of audio-music assets. Each
card has:

- Embedded `<audio controls>` (current behaviour).
- Creation timestamp + scene label (when assigned).
- A small actions strip: `▶ Play`, `🎤 Re-style` (opens the musical cover
  drawer — see below), `🖼 Cover art` (opens the visual cover drawer —
  see below), `🗑 Delete` (asks for confirmation, calls the same delete
  path the timeline uses).

When there are zero tracks, the compose section's footer has a single
sentence: `t("music.tracks.empty")` plus a `Link` to the screenplay so
the director knows where to start.

### 6.1 Per-track drawers

Instead of two global cards, each track's `Cover art` and `Re-style`
actions open the same **drawer** (`<Dialog>` content positioned at the
right) with the form content. This:

- Names things by what they actually do (`Cover art` is for visual
  artwork, `Re-style` is for music re-style) — fixes Problem 4.
- Lets the director re-style one track while composing another, in
  parallel.
- Keeps the page scroll-length stable (no `max-w-4xl` of growing card
  content per track).

The Re-style drawer is the `music_cover` form, scoped to the chosen
track (`referenceId` pre-filled). The Cover art drawer is a new form
calling a new backend command — see §7.

## 7 — Visual cover art: new (separate) feature

Today the user says "앨범 아트" but no flow exists. Add one.

### 7.1 Asset shape

A "cover art" is a `kind: "image"` Asset with a `source.endpoint` of
`/v1/image_generation` and a new optional field on `Asset.source`:

```ts
// src/lib/project.ts — additive change, non-breaking
interface AssetSource {
  endpoint: string;
  model: string;
  fileId?: string;
  prompt?: string;
  taskId?: string;
  /** When set, this asset is the visual cover for the audio-music
   *  asset with this id. (Add-only; absent on all existing assets.) */
  coverForMusicAssetId?: string;
}
```

Backwards-compatible: existing assets simply lack the field, and the
music → cover reverse lookup ignores them. The `Asset` interface stays
the same — only `AssetSource` grows.

### 7.2 Backend command

A single new Tauri command `music_visual_cover(music_asset_id, prompt) ->
Asset` in `src-tauri/src/commands.rs`. Implementation:

1. Look up the music asset by id, read `path`, validate it's an mp3.
2. Upload the audio to MiniMax by calling
   `music_cover::upload_reference` (`src-tauri/src/project/music_cover.rs:173`)
   — it already wraps `minimax::files::upload` with
   `purpose: "music_cover_reference"` and returns a public URL. We
   reuse it as-is; no extraction needed. (If a separate `purpose` is
   ever required, add an optional `purpose` argument to
   `upload_reference` rather than introducing a parallel helper.)
3. POST `/v1/image_generation` with `prompt`, `reference: { audio_url }`
   (or whatever the upstream shape is — verify against
   `docs/03-minimax-api-reference.md` before wiring; if MiniMax does
   not support audio-conditioned image generation, fall back to a
   text-only image generation with the prompt pre-seeded by
   `compileMusicBrief(...)` — see §7.3).
4. Persist the resulting image via the existing `save_from_url` path
   with the new `coverForMusicAssetId` source field set.

### 7.3 Fallback when upstream does not accept audio reference

If MiniMax's `/v1/image_generation` does not take an audio reference
(needs verification — open gap in `03-minimax-api-reference.md`), fall
back to a **prompt-only** image generation where the prompt is the
compiled music brief + the track's lyrics summary + a
`"album cover art, square format"` suffix. This is good enough as a
v1 because the compiled brief already encodes scene/genre/mood. The
fallback path is the same Tauri command; only the request body
changes.

### 7.4 UI

The Cover art drawer (§6.1) is a small form:

- `<Textarea>` for the visual style description (3 rows). Pre-filled with
  a sensible default derived from the music prompt + "album cover art".
- A `<Select>` for aspect ratio (`1:1`, `3:2`, `16:9`) — defaults `1:1`
  because that is what album art wants.
- A `Generate` button that registers a `kind: "image"` job and calls the
  new command.

The result lands as a new image Asset with `coverForMusicAssetId` set,
and is rendered **on the track card** as a small 64×64 thumbnail next
to the audio controls. This is the "앨범 아트" the user actually
wanted.

## 8 — Track library polish

- **Sort**: tracks sorted newest first (already implicit). Add a small
  dropdown for "Newest / Oldest / Assigned to scene" — assigned-to-scene
  sorts tracks that have `clip.coverForMusicAssetId === track.id` first.
  Actually we don't have that reverse link yet; see §10.1.
- **Assign to scene**: a `<Select>` in each track card with
  `Whole film / <scene.heading> × N`. Selection writes
  `clip.assetId === track.id` on a new timeline clip on the music track.
  This is the editor's intent for Problem 1's deliverable: the score
  lands on the timeline, where the existing music-track / dialogue
  ducking applies. Implementation calls `addClipToTimeline` (already
  used by the timeline screen) — verify in `src/lib/timeline.ts`.
- **Rename**: an inline `<Input>` that renames the asset. Today
  `Asset` has no `name` field. Add one (open spec change — see §10.2).

## 9 — i18n key plan

All keys under the existing `music.*` namespace, plus a new `musicCompose.*`
group so the legacy `music.*` keys (still used in History, dashboard,
settings) keep working:

```jsonc
{
  "music": {
    // existing keys (title, subtitle, generate, instrumental, lyrics, cover, …)
    // stay as they are; only their copy is refined where shown below.
    "compose": {
      "title": "Compose track",
      "description": "Pick a scene, set the mood, and generate the score.",
      "scenePicker": "For scene",
      "sceneWhole": "Whole film (theme / credits)",
      "moodChips": "Mood",
      "genreChips": "Genre / instrumentation",
      "tempo": "Tempo (BPM)",
      "prompt": "Mood / prompt",
      "promptHelp": "Auto-filled from your chips and scene — edit freely.",
      "includeVocals": "Include vocals",
      "generate": "Generate track",
      "generating": "Generating…",
      "cancel": "Cancel",
      "discardLyricsTitle": "Discard lyrics?",
      "discardLyricsBody": "Turning on Instrumental will hide the lyrics panel. They will not be lost — turn Instrumental off to bring them back.",
      "discardLyricsKeep": "Keep lyrics",
      "discardLyricsDiscard": "Discard"
    },
    "lyrics": {
      "draft": "Draft lyrics",
      "refine": "Refine",
      "title": "Lyrics",
      "use": "Include vocals",
      "sectionHint": "Use [Verse], [Chorus], [Bridge] markers to shape the structure.",
      "charCount": "{{count}} characters"
    },
    "tracks": {
      "title": "Track library",
      "empty": "Generate your first score above. Tracks will appear here.",
      "play": "Play",
      "restyle": "Re-style",
      "visualCover": "Cover art",
      "delete": "Delete",
      "deleteConfirmTitle": "Delete this track?",
      "rename": "Rename",
      "assignedTo": "Assigned to: {{scene}}",
      "unassigned": "Whole film",
      "noLyrics": "instrumental"
    },
    "visualCover": {
      "title": "Album cover art",
      "description": "Generate a square artwork for this track.",
      "stylePrompt": "Visual style",
      "stylePlaceholder": "Watercolor, indigo and gold, hand-painted feel…",
      "aspectRatio": "Aspect ratio",
      "generate": "Generate artwork",
      "generating": "Generating artwork…",
      "remove": "Remove cover"
    },
    "restyle": {
      "title": "Re-style this track",
      "description": "Keep the melody and structure; change the mood or instrumentation.",
      "prompt": "New style",
      "promptPlaceholder": "Reflective reprise — slower, solo piano, no percussion…",
      "generate": "Generate re-style",
      "generating": "Generating re-style…",
      "newTrackHint": "A new track will be added to your library; the reference stays unchanged."
    },
    "chip": {
      "mood": {
        "tense": "Tense", "melancholy": "Melancholy", "uplifting": "Uplifting",
        "mysterious": "Mysterious", "romantic": "Romantic", "epic": "Epic",
        "playful": "Playful", "dreamy": "Dreamy", "dark": "Dark",
        "hopeful": "Hopeful", "ominous": "Ominous", "serene": "Serene"
      },
      "genre": {
        "orchestral": "Orchestral", "piano": "Piano", "synthwave": "Synthwave",
        "lofi": "Lo-fi", "rock": "Rock", "jazz": "Jazz",
        "electronic": "Electronic", "ambient": "Ambient", "acoustic": "Acoustic",
        "cinematic": "Cinematic", "choral": "Choral", "world": "World"
      }
    },
    "job": {
      "music": "Generating music",
      "lyrics": "Drafting lyrics",
      "image": "Generating cover art",
      "failed": "Generation failed: {{message}}"
    },
    "unnamedTrack": "Untitled track"
  }
}
```

Korean (`ko.json`) carries the same shape. The shape is purely additive
relative to the current `music` namespace; existing keys are kept.

## 10 — Spec changes

Three additive changes to existing types and one new Tauri command.
Each is backwards-compatible.

### 10.1 `Asset.name` — 3-layer contract change

User-editable display name. Absent (not `null`) means "show the
timestamp label as today". This is the same additivity convention the
existing `width` / `height` / `duration_ms` / `cost_usd` /
`mini_max_file_id` fields follow in
`src-tauri/src/project/model.rs:644-665`. Touches all three layers
because of AGENTS.md's "Types are the contract" rule. **The Rust
mirror is mandatory** — without it, anything that constructs an
`Asset` in Rust (the existing image / video / speech / music paths
already do) would silently drop the field on serialise, and §8's
Rename action would persist into the frontend tree but never reach
disk.

#### Layer 1 — Rust: `src-tauri/src/project/model.rs`

Add the field to the existing `Asset` struct, immediately after
`mini_max_file_id` so related upstream-id fields stay grouped:

```rust
// src-tauri/src/project/model.rs (insert into struct Asset, after line 661)
pub struct Asset {
    pub id: String,
    pub kind: AssetKind,
    pub path: String,
    pub mime: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub width: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub height: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration_ms: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cost_usd: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub currency: Option<BudgetCurrency>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mini_max_file_id: Option<String>,
    /// User-editable display name. Absent (not null) means the UI
    /// should show the timestamp label as today.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,                         // NEW
    #[serde(default)]
    pub source: AssetSource,
    pub created_at: String,
}
```

`skip_serializing_if = "Option::is_none"` is critical: it keeps the
on-disk JSON for all existing assets byte-identical after the upgrade,
so no migration is needed. The same pattern already protects
`mini_max_file_id` on lines 660-661 — we follow that precedent
exactly.

#### Layer 2 — Rust call sites

Every `Asset { … }` literal in `src-tauri/` must add `name: None` for
the field to compile. **Verified list** (run
`rg "Asset \{$" src-tauri/` to confirm before merging — the list
below was captured against the current tree):

- `src-tauri/src/project/asset.rs:38` — `save_image` returns `Asset`
- `src-tauri/src/project/asset.rs:98` — `save_from_url` returns
  `Asset` (this is the path `music_cover::run_cover` already calls
  through; **no `Asset { }` literal lives in `music_cover.rs` itself**)
- `src-tauri/src/project/asset.rs:141` — `save_local` returns `Asset`
  (this is the path `speech` synthesis calls through; likewise
  `files.rs` does not own an `Asset { }` literal)
- `src-tauri/src/project/store.rs:336` — test fixture, must add
  `name: None` so the test compiles
- `src-tauri/src/render.rs:418` and `src-tauri/src/render.rs:538` —
  test fixtures (`mk` closures in `#[cfg(test)]` blocks), same rule

Files **not** on the list (verified by grep, listed explicitly so
the next maintainer does not re-add them):

- `src-tauri/src/project/music_cover.rs` — constructs `AssetSource`
  only; delegates to `asset::save_from_url`.
- `src-tauri/src/minimax/files.rs` — exposes `upload` / `retrieve`;
  does not build `Asset`.
- `src-tauri/src/project/savepoints.rs` — does not exist in this
  repo. The savepoints concept lives in `src-tauri/src/project/vcs.rs`,
  which also has no `Asset { }` literal.

For new construction sites (e.g. §7.2's `music_visual_cover`), pass
`name: None` until §8's rename flow lands. Defaulting to `None` (not
the prompt or lyrics) keeps the existing "timestamp label" behaviour
for every code path that does not explicitly set a name.

#### Layer 3 — TS: `src/lib/project.ts`

Mirror the Rust field. Existing `Asset` interface is the source of
truth for the webview:

```ts
// src/lib/project.ts — extend the Asset interface
interface Asset {
  // … existing fields …
  /** User-editable display name; absent = timestamp label. */
  name?: string;
}
```

Add the `coverForMusic` reverse-lookup helper alongside the type
definition:

```ts
// src/lib/project.ts
export function coverForMusic(
  assets: Asset[],
  musicAssetId: string,
): Asset | undefined {
  return assets.find(
    (a) =>
      a.kind === "image" && a.source.coverForMusicAssetId === musicAssetId,
  );
}
```

### 10.2 `AssetSource.coverForMusicAssetId` — 3-layer contract change

The reverse-pointer from a visual cover image back to the audio-music
asset it depicts. Same additivity precedent as `file_id` / `prompt` /
`task_id` in `src-tauri/src/project/model.rs:669-680`. **Without the
Rust mirror, `music_visual_cover` (§7.2) cannot construct an
`AssetSource` with this field set**, so the cross-reference would
silently disappear on the round-trip from Rust to disk to frontend.

#### Layer 1 — Rust: `src-tauri/src/project/model.rs`

Add to the existing `AssetSource` struct (lines 667-680), at the end
to keep the existing field order stable for any on-disk consumers:

```rust
// src-tauri/src/project/model.rs (insert at the end of struct AssetSource)
pub struct AssetSource {
    #[serde(default)]
    pub endpoint: String,
    #[serde(default)]
    pub model: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prompt: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub task_id: Option<String>,
    /// When set, this asset is the visual cover for the audio-music
    /// asset with this id. (Add-only; absent on all existing assets.)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cover_for_music_asset_id: Option<String>,    // NEW (camelCase: coverForMusicAssetId)
}
```

`#[derive(Default)]` on `AssetSource` (line 667) keeps working because
`Option<String>` defaults to `None`. No change needed.

#### Layer 2 — Rust call sites

§7.2's `music_visual_cover` is the first constructor that sets this
field; existing call sites keep `cover_for_music_asset_id: None`. No
existing literal needs editing for this field — only the new file
constructs the value.

#### Layer 3 — TS: `src/lib/project.ts`

```ts
// src/lib/project.ts — extend AssetSource
interface AssetSource {
  endpoint: string;
  model: string;
  fileId?: string;
  prompt?: string;
  taskId?: string;
  /** When set, this asset is the visual cover for the audio-music
   *  asset with this id. (Add-only; absent on all existing assets.) */
  coverForMusicAssetId?: string;
}
```

### 10.3 `minimax_generate_lyrics(theme, seed?)`

3-layer contract change. **Full spec in §3.2** — `src-tauri/src/minimax/music.rs`
adds an `Option<&str> seed` parameter to `lyrics()` and flips the
upstream mode to `editing` when present; `src-tauri/src/commands.rs`
adds the matching optional Tauri parameter and threads it through;
`src/lib/tauri.ts` mirrors the new second argument. Backwards-compatible:
`seed = None` produces the same upstream body as today, so all
existing callers keep working. All three layers land in one PR per
AGENTS.md's "Types are the contract" rule and the verification gate
at the end of §3.2.

### 10.4 New command `music_visual_cover`

Documented in §7.2. Single Tauri command, single new file
`src-tauri/src/project/music_visual_cover.rs` (mirrors
`music_cover.rs`'s shape). Reuses `music_cover::upload_reference` for
the reference upload (no new helper needed). Depends on
`minimax::files::upload` already present in
`src-tauri/src/minimax/files.rs`.

## 11 — File-by-file change list

| File | Change |
|---|---|
| `src/lib/music-brief.ts` | **NEW.** `MusicChips`, `MusicBriefInput`, `compileMusicBrief`, `MoodChip`/`GenreChip` constants. ~120 lines. |
| `src/lib/music-brief.test.ts` | **NEW.** Snapshot tests for `compileMusicBrief` over 5 fixtures (whole-film, single-scene, full-chips, empty-chips, freeform-only). |
| `src/lib/project.ts` | **Layer 3 of §10.1 + §10.2.** Add `Asset.name?: string`; add `AssetSource.coverForMusicAssetId?: string`; add `coverForMusic(assets, id)` helper. |
| `src-tauri/src/project/model.rs` | **Layer 1 of §10.1 + §10.2.** Add `pub name: Option<String>` to `Asset` (after `mini_max_file_id`, line 661); add `pub cover_for_music_asset_id: Option<String>` to `AssetSource` (at end, after line 679). Both with `#[serde(default, skip_serializing_if = "Option::is_none")]`. |
| `src-tauri/src/project/asset.rs` | **Layer 2 of §10.1** (production path). Three `Asset { … }` literals at lines 38 (`save_image`), 98 (`save_from_url`), 141 (`save_local`) each add `name: None`. This file is the single chokepoint for every persisted asset; if its three literals compile, the whole production path compiles. |
| `src-tauri/src/project/store.rs` | **Layer 2 of §10.1** (test fixture). `Asset { … }` at line 336 adds `name: None`. |
| `src-tauri/src/render.rs` | **Layer 2 of §10.1** (test fixtures). `Asset { … }` inside `mk` closures at lines 418 and 538 each add `name: None`. |
| `src/lib/tauri.ts` | `generateLyrics(theme, seed?)` second arg. |
| `src/routes/music.tsx` | **Rewritten.** New compose form, new track library grid, new drawers, jobs catalog integration. |
| `src/components/music/ChipGroup.tsx` | **NEW.** `<ChipGroup options={…} max={3} value={…} onChange={…} />`. Reusable. |
| `src/components/music/MusicDrawer.tsx` | **NEW.** Right-side `<Dialog>` wrapper used by both Re-style and Cover art drawers. |
| `src/components/music/TrackCard.tsx` | **NEW.** Extracted from the inline `tracks.map` block. |
| `src-tauri/src/minimax/music.rs` | **Layer 1 of §3.2.** `lyrics()` accepts `Option<&str> seed`; switches upstream mode to `editing` and includes the seed as `lyrics` when present. |
| `src-tauri/src/commands.rs` | **Layer 2 of §3.2** — `minimax_generate_lyrics(theme, seed?)`; also add `emit_remains(&state, &app).await` after the call to mirror `minimax_generate_music` parity. **Plus** the new `music_visual_cover(music_asset_id, prompt)` command for §7.2. |
| `src-tauri/src/project/music_visual_cover.rs` | **NEW.** Mirror of `music_cover.rs`. |
| `src/i18n/locales/en.json`, `ko.json` | New keys per §9. |
| `docs/10-music-generation.md` | Update the §UI-shape subsection to point at this doc; close open gap #3 (Refine Lyrics) and mark #1/#2 as in-progress. |

## 12 — Verification

The fast correctness gates already used for this repo apply:

```bash
bun run typecheck
bun run build
cargo check --manifest-path src-tauri/Cargo.toml
```

**Behavioral checks** (manual, scripted in
`scripts/smoke-music.ts` if we want CI later):

1. Open a project with no screenplay → compose form shows Whole-film
   only; chips still work; prompt compiles with `compileMoodHint`.
2. Open a project with a screenplay → Scene picker lists every scene;
   selecting one re-compiles the prompt; the chip state stays.
3. Toggle Instrumental on with lyrics typed → confirm modal appears;
   cancel keeps the lyrics; discard clears them and hides the panel.
4. Toggle Instrumental off → panel expands; previous lyrics refill.
5. Click `Draft Lyrics` while a job is already running → bell badge
   shows 2; in-page progress bar advances; navigating away and back
   preserves the spinner without flicker.
6. Generate three tracks → track library renders a 2-column grid; each
   card has Play, Re-style, Cover art, Delete actions.
7. Open Cover art drawer on track 2 → submit → a new image asset lands
   with `coverForMusicAssetId === track2.id`; the track card shows a
   64×64 thumbnail.
8. Open Re-style drawer on track 2 → submit → a new audio-music asset
   lands; track 2 is unchanged.
9. Delete a track → confirmation modal; on confirm, asset disappears
   from list and timeline reference (if any) is nulled (verify
   `Timeline.Clip.assetId` becomes undefined; existing render code
   handles missing clips).
10. Restart the app mid-generation → on relaunch, the bell badge still
    shows the job; the music page shows "Recovering…" until the next
    event arrives (eventual failure surfaces the `errorMessage`).

## 13 — Non-goals

To keep this rewrite focused:

- **No new genre presets in `GenerationPresets`.** The per-project music
  model selector stays in the Settings → Generation panel. Genre chips
  here are compositional inputs, not model preferences.
- **No BPM slider in the Settings panel.** The BPM lives on the
  compose form because it is per-track, not per-project.
- **No new music model dropdown.** Music-2.6 stays hardcoded; adding
  2.5/2.0 selection is open gap #4 in `10-music-generation.md` and
  separate work.
- **No async-poller for the music `task_id` branch.** Open gap #1/#2
  in `10-music-generation.md`. The current MiniMax flow returns
  immediate `audio_url` for almost all calls; the poller remains dead
  code until upstream verification.
- **No lyrics editing inside `editing` mode upstream-cosmetic markup.**
  Refine just submits; whatever MiniMax returns replaces the buffer.
- **No drag-and-drop track ordering.** Newest-first is enough for v1.
- **No drag-and-drop from track library to timeline.** Use the
  Assign-to-scene `<Select>` for v1; drag is a nice-to-have for later.

## 14 — Order of implementation

Land in this order so each step is independently verifiable:

1. **`music-brief.ts` + tests** — pure module, no UI. Verified by
   snapshot tests.
2. **§10.1 + §10.2 type-contract change (must stay atomic)** —
   `model.rs` Layer 1 (struct fields), Layer 2 Rust call sites
   `asset.rs` Layer 2 (production literals at lines 38 / 98 / 141) +
   `store.rs` + `render.rs` test fixtures adding `name: None`),
   and `src/lib/project.ts` Layer 3 land together. `cargo check` AND
   `bun run typecheck` MUST both pass before merging; the Rust call
   site update is non-optional because adding a field to a struct with
   non-exhaustive literals breaks compilation across the codebase.
   Backwards-compatible on disk because both fields are
   `skip_serializing_if = "Option::is_none"` (see §10.1 / §10.2
   Layer 1).
3. **§3.2 backend+frontend contract change (must stay atomic)** —
   `music.rs` Layer 1, `commands.rs` Layer 2, and `tauri.ts` Layer 3
   land together per the verification gate at the end of §3.2. The
   compose form's Refine button (§3.1) is **not** callable until this
   step ships. Splitting the three layers breaks either `cargo check`
   or `bun run typecheck`, so they must be one PR.
4. **Refactor `music.tsx` to the new compose form shape** — chips,
   slider, scene picker, lyrics panel re-shape. New components
   `ChipGroup`, `TrackCard`, `MusicDrawer` introduced here.
5. **Jobs catalog integration** — wrap generate / draft / refine in
   `jobsRegister`/`Progress`/`Complete`/`Fail`. Verified by header
   bell badge behaviour.
6. **Visual cover art command + drawer (§7.2)** — depends on step
   (2)'s `AssetSource.cover_for_music_asset_id` field (the new
   `music_visual_cover` constructor sets it), step (3)'s
   `files::upload` precedent, and step (4)'s drawer pattern.
7. **Re-style drawer** — wraps the existing `music_cover` command in
   the new drawer shape.
8. **i18n sweep** — keys per §9 in both locales. Verified by
   `bun run build`.
9. **Update `docs/10-music-generation.md`** — replace the UI-shape
   subsection with a pointer to this doc.