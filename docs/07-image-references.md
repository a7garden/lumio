# 07 — Image References & Look-Dev

> Look-development is what turns a clip generator into a film tool. Before any
> video runs, Lumio locks the visual language — one canonical face per
> character, a place for every scene, a mood board — and the later video modes
> (`i2v`, `fl2v`, `s2v`) consume those references as their starting frames and
> identity anchors. This doc is the Lumio-specific workflow built on top of
> `image-01`; the endpoint and its params live in
> [03 — API Reference](03-minimax-api-reference.md#image-generation).

## 1. Why references come before video

A reference-first pipeline trades a few cheap image calls up front for
**coherent, castable** shots later. Two specific properties fall out of it:

- **Coherence across shots.** If you generate the coffee-shop establishing
  shot, the over-the-shoulder reverse, and the close-up reaction as three
  independent `t2v` runs, MiniMax will give you three slightly different
  coffee shops, three different jackets, and three different colour grades.
  Once you generate *one* reference image for the location and feed it to
  `i2v` for each shot, the mise-en-scène stays stable — same counter, same
  espresso machine, same window light.
- **Castability.** The director needs to know what the protagonist looks like
  before committing ten shots to her. Generate the cast with `image-01`
  first; pick the face that reads; promote it to `Character.subjectRefAssetId`.
  Every `s2v` shot for that character thereafter is anchored to that one
  image. Re-casting the character film-wide is a one-field edit
  ([§3](#3-the-charactersubjectrefassetid-invariant)).

Look-dev is **Phase 3** of the pipeline ([05 — Movie Pipeline](05-movie-pipeline.md#phase-3--reference-first-look-development-image-01))
and is the gate between screenplay and video. The screenplay is editable text;
the references are the visual contract.

## 2. Text-to-image vs subject-reference (i2i)

`POST /v1/image_generation` is synchronous and supports two modes, both backed
by `image-01`:

| Mode         | Trigger                                 | Use case                                |
| ------------ | --------------------------------------- | --------------------------------------- |
| Text-to-image| `subject_reference` omitted             | Locations, props, mood, first key frames |
| Subject-reference (i2i) | `subject_reference: [{type:"character", image_file:<url>}]` | Locking a character's appearance        |

### Request shape

```jsonc
{
  "model": "image-01",
  "prompt": "worn leather jacket, salt-and-pepper beard, tired eyes, soft window light, 35mm",
  "aspect_ratio": "16:9",          // optional
  "subject_reference": [           // optional; i2i
    { "type": "character", "image_file": "https://...the-canonical-face.jpg" }
  ],
  "response_format": "base64"      // Lumio default
}
```

Notes grounded in the implementation:

- **Single reference only.** The Rust request struct
  (`ImageRequest::subject_reference_url: Option<String>` in
  `src-tauri/src/minimax/image.rs:20`) takes a single URL, and the
  payload is always serialised as a one-element
  `subject_reference` array. Lumio always sends exactly one; multi-
  character scenes put the dominant character's face in
  `subject_reference` and describe the others in the prompt.
- **`type` is always `"character"`.** The backend hard-codes it; the
  field is API-defined and Lumio always uses `"character"`.
- **Aspect ratios** (all nine supported by `image-01`):

  | Ratio   | Typical Lumio use                                  |
  | ------- | -------------------------------------------------- |
  | `1:1`   | Avatar / profile crops, mood swatches              |
  | `16:9`  | Widescreen key frames (default for the project)    |
  | `4:3`   | Reference plates, dialogue-friendly frames         |
  | `3:2`   | 35mm stills, location establishing shots           |
  | `2:3`   | Vertical poster / prop card                        |
  | `3:4`   | Vertical social, character full-body card          |
  | `9:16`  | Mobile-first projects (`Project.aspectRatio: 9:16`)|
  | `21:9`  | Ultra-panavision / landscape vistas                |

  Pick the ratio that matches the project's `aspectRatio` so a key frame
  crops cleanly into the eventual video. There is no "fit to any ratio"
  safety net — a square reference used as an `i2v` first frame for a 16:9
  shot will letterbox.

- **`response_format: "base64"`** is what Lumio asks for. The image bytes
  come back inside `data.image_base64: string[]`; the backend returns a
  `GeneratedImage` with a `data:image/jpeg;base64,…` preview URL for
  immediate display, plus a stable local `assetId`. Today the base64
  lives in the webview's memory (the persistence + dimension-derivation
  step is planned — see [§6](#6-asset-persistence)).

### Subject-reference constraints (carry over to s2v)

The reference image must clear the same gate `S2V-01` enforces for the
later `s2v` shot ([03 — API Reference](03-minimax-api-reference.md#step-3--retrieve-file)):

- Format: **JPG / JPEG / PNG / WebP**
- Size: **< 20 MB**
- Shorter side: **> 300 px**
- Aspect ratio: **between 2:5 and 5:2** (i.e. not a thin sliver)

When the canonical face is the eventual `subjectRefAssetId`, the reference
is uploaded once to MiniMax file storage so it can be reused across all
`s2v` shots without round-tripping bytes.

## 3. The `Character.subjectRefAssetId` invariant

This is the single most load-bearing field in the data model. From
[04 — Data Model](04-data-model.md#look-development-references--characters):

```ts
interface Character {
  id: string;
  name: string;
  description: string;        // appearance, costume, era
  subjectRefAssetId?: string; // canonical face image (drives s2v consistency)
  voiceId?: string;           // assigned MiniMax voice
  altImages: string[];        // asset ids — variations/expressions
}
```

The invariant: **for every `Shot` whose `mode === "s2v"` and whose
`subjectRefAssetId` is unset, the video pipeline resolves the character's
`subjectRefAssetId` and passes that image to `S2V-01`** (see
`build_payload` in `src-tauri/src/minimax/video.rs:89-95` — it serialises
`{ "type": "character", "image": [url] }`).

Consequences:

- **Re-casting is one field.** Edit `Character.subjectRefAssetId` to a new
  asset id, and every s2v shot in the film now references the new face. No
  code path needs to know which shots are affected — the resolution
  happens at video-task creation time.
- **The reference is a stable asset, not a generated blob.** Once promoted,
  the face is a regular `Asset` under `assets/img/`. The director can
  re-generate other faces *next to it* and compare in a gallery; promoting
  a different one is a swap, not a destructive edit.
- **Cost discipline.** S2V is the most expensive video mode. Pinning the
  face once means the character can be in twenty shots without twenty
  separate identity lock-ins. The face that survives the gallery pick is
  the face that pays the bill.
- **Variations live in `altImages`, not in the canonical field.** Costume
  tests, expression studies, age jumps — all `altImages[]` entries. Only
  the *cast-defining* face is in `subjectRefAssetId`.

## 4. Generating key frames & first/last frames

Video modes need starting imagery:

| Shot mode   | What it needs                                    | Where it comes from in Lumio               |
| ----------- | ------------------------------------------------ | ------------------------------------------ |
| `t2v`       | Nothing — text only                              | Prompt engineering output                  |
| `i2v`       | `first_frame_image` (URL)                        | `Shot.keyFrameAssetId` (or scene reference)|
| `fl2v`      | `first_frame_image` + `last_frame_image` (URLs)  | `Shot.keyFrameAssetId` + `Shot.lastFrameAssetId` |
| `s2v`       | `subject_reference: [{type:"character", image:[url]}]` | `Character.subjectRefAssetId` (always) |

The key-frame pipeline is the second job of look-dev:

1. **Pick a shot.** The director opens a `Shot` row and chooses "Generate
   key frame" — or batch-generates a key frame per shot in a scene.
2. **Compose the prompt.** The shot's `description` + the scene's
   `location` / `timeOfDay` / `mood` seed an `image-01` call. The
   project's `aspectRatio` is the default `aspect_ratio`. For
   character-driven shots, the director can attach the character's
   `subjectRefAssetId` so the key frame *already shows the cast member*.
3. **Iterate.** Each call returns up to nine images. The director picks
   one (or generates a new set with an adjusted prompt) and promotes it
   to `Shot.keyFrameAssetId`.
4. **For `fl2v`:** repeat for `lastFrameAssetId` — typically the same
   character, same location, end pose. The video model interpolates
   between the two.

A first frame is a *visual* contract, not a fixed pixel. The director can
swap it later; `i2v` will re-run with the new starting image. The
`lastFrameAssetId` and `subjectRefAssetId` paths follow the same swap
semantics — immutable assets, mutable references
([04 — Data Model](04-data-model.md#invariants)).

## 5. Mood boards, locations, props

Beyond characters, `LookDev` carries three reference buckets:

```ts
interface LookDev {
  characters: Character[];
  locations: Reference[];
  props: Reference[];
  moodBoard: Reference[];   // color/texture references
}
interface Reference {
  id: string;
  kind: "location" | "prop" | "mood";
  prompt: string;
  assetIds: string[];       // generated images
  aspectRatio: string;
}
```

- **Locations** establish a scene's setting. A `Scene.lookDevRefs: string[]`
  links scene → `Reference` ids. The director attaches a location reference
  to a `Shot.keyFrameAssetId` so all shots in the scene share the same
  walls, windows, and weather.
- **Props** are single-object plates: the locket, the gun, the coffee cup.
  Useful as `i2v` first frames for insert shots.
- **Mood board** is non-literal: colour studies, texture plates, lighting
  reference. They inform the *prompt* rather than being fed into a video
  call directly — but they keep the look consistent when the director
  rewrites a shot prompt later.

All three flow through the same `generateImages` invoke as character
faces. The only difference is whether `subject_reference` is set.

```mermaid
flowchart LR
  A[Look-Dev prompt] -->|t2i| B(image-01)
  C[Character.face] -->|i2i| B
  B -->|base64| D[Rust: persist + derive dims]
  D -->|assetId| E{Approve?}
  E -->|Character face| F[Character.subjectRefAssetId]
  E -->|Location plate| G[Reference.assetIds]
  E -->|Prop plate| G
  E -->|Key frame| H[Shot.keyFrameAssetId]
  E -->|End frame| I[Shot.lastFrameAssetId]
  F -->|s2v| J[Hailuo S2V-01]
  H -->|i2v| K[Hailuo i2v / fl2v]
  I -->|fl2v| K
  G -->|drives prompt| K
```

## 6. Asset persistence

`image-01` returns base64 in the response envelope; the backend's job is
to make it a first-class local asset. Today, only part of that pipeline
is built — the rest is designed here and tracked as planned.

What `minimax::image::generate` does today (`src-tauri/src/minimax/image.rs`):

1. POSTs to `/v1/image_generation` with `response_format: "base64"` and the
   `subject_reference` array serialised as `[{type:"character", image_file:<url>}]`.
2. Parses `{ data: { image_base64: ["...","..."] }, base_resp: {...} }` and
   validates `base_resp.status_code === 0` via
   `BaseResp::ok_or_error` (`types.rs:15-26`).
3. For each base64 string, mints a new UUID `assetId` and returns a
   `GeneratedImage` whose `preview` is the in-memory
   `data:image/jpeg;base64,…` URL — i.e. **no file is written to disk by
   the backend yet**. The frontend's `generateImages()` wrapper
   (`src/lib/tauri.ts:115`) is the entry point; the
   `minimax_generate_images` command is registered in
   `src-tauri/src/commands.rs:72` and exported in `lib.rs:41`.
4. **Hardcodes `width: 0, height: 0`** with an explicit comment
   (`image.rs:71-72`): "Dimensions are not reported by the API; the
   orchestration layer derives them from the decoded image (see
   docs/07-image-references.md)."

What is planned (and what this section is the design contract for):

- **Decode + measure.** The orchestration layer will base64-decode each
  string, read the JPEG/PNG header to derive `width`/`height`, and fill
  those fields on the returned `GeneratedImage` before the
  `GeneratedImage` crosses into the webview. The webview contract
  (`tauri.ts:106-113`) already types both as non-optional numbers, so
  zero is a stand-in until measurement is wired.
- **Persist to disk.** Bytes will be written to
  `$APPDATA/lumio/<projectId>/assets/img/<assetId>.{png,jpg}` and the
  `preview` field replaced with a `convertFileSrc`-style local URL
  ([02 — Integration Boundary](02-integration-boundary.md#asset-resolution)).
  Until then, the only copy of the image lives in the webview's memory
  as a base64 data URL.
- **Asset row.** Each persisted file gets an `Asset` row
  ([04 — Data Model](04-data-model.md#assets)) with
  `source.endpoint = "/v1/image_generation"`, `source.model = "image-01"`,
  and `source.prompt` set to the request's prompt. The webview then
  stores the `assetId` on the appropriate entity — `Character.subjectRefAssetId`,
  a `Reference.assetIds[]`, or `Shot.keyFrameAssetId` / `Shot.lastFrameAssetId`.
  The timeline never sees base64.

### Iteration & regeneration

The data model is explicit
([04 — Data Model](04-data-model.md#invariants)): *An `Asset` is immutable
once written; regenerating creates a new asset and updates the
referencing field.* In practice this means:

- "Regenerate" calls `generateImages` again, gets a new `assetId`, and
  the director **decides** whether to swap the new image into
  `Character.subjectRefAssetId` / `Shot.keyFrameAssetId`. The old
  asset stays on disk; the gallery still has it.
- "Restore" picks an old asset back from the gallery and writes its id
  into the referencing field.
- Re-generation never corrupts the timeline — at worst, a `Shot` now
  points at a new first-frame asset, and its next `i2v` run uses it.

This is what makes the gallery pick-before-key-frame UX safe: every
click is reversible. (See [§7](#7-ux-flow-intended) — the gallery UI
itself is still planned.)

## 7. UX flow (intended)

The look-dev surface in the webview is the *intended* experience — the
`generateImages` wrapper is in place (`src/lib/tauri.ts:115` →
`minimax_generate_images` command at `commands.rs:72` / `lib.rs:41`),
but the gallery, picker, and approval UI are **not yet built**. This
section is the design contract those components will implement,
structured around the immutability rule from the data model.

1. **Gallery per character / location / prop.** A grid of generated
   images; each is a stable asset with id, prompt, and timestamp. The
   "canonical" one is badged. Clicking a card shows a larger preview
   with the full prompt and the regenerate button. (Planned.)
2. **Generate from prompt.** A textbox + aspect-ratio dropdown + optional
   "use character face as reference" toggle (filled from the character's
   current canonical face). Submits → `generateImages` (Rust) → up to
   nine cards drop into the gallery as a new batch. (Planned — the
   invoke is wired; the form + grid are not.)
3. **Pick as canonical / key frame.** Each card has an action set:
   - **Promote to canonical face** → sets
     `Character.subjectRefAssetId = this assetId`.
   - **Use as key frame** → opens a shot picker; on confirm, sets
     `Shot.keyFrameAssetId = this assetId` (and `lastFrameAssetId` for
     the end-frame variant).
   - **Use as location / prop reference** → attaches to a
     `Reference.assetIds[]` row.

   All three are plain field writes on the project JSON; no migration
   or schema change is needed. (Planned.)
4. **Approve before video.** Video generation is intended to be gated
   behind a "References approved" flag per character / scene. The flag
   is advisory, not enforced — directors can override — but the
   default flow is: approve character faces → approve location
   references → generate video. This is the "approve-before-video"
   gate that makes the pipeline *reference-first* in practice, not
   just in the data model. (Planned — no flag is defined in
   [04 — Data Model](04-data-model.md) yet.)
5. **Per-shot override.** For a single shot that needs a one-off
   frame (a flashback, a dream), the director can generate a key
   frame without touching the character / location reference set; it
   lives only on the `Shot`. (Planned — same wiring as (3).)

The intended result is a workflow where **the director is always one
click away from seeing what the video model will be fed**, and
re-casting a character is a single field edit that propagates through
every `s2v` shot in the film. Nothing in this list is enforced by code
that exists today; the data model is already shaped to support it
(see the invariants in [04 — Data Model](04-data-model.md#invariants)).

## See also

- [03 — MiniMax API Reference](03-minimax-api-reference.md#image-generation) — the endpoint and its params.
- [04 — Data Model](04-data-model.md#look-development-references--characters) — `LookDev`, `Character`, `Reference`, `Asset` schemas and invariants.
- [05 — Movie Pipeline](05-movie-pipeline.md#phase-3--reference-first-look-development-image-01) — Phase 3 in the eight-phase flow.
- [02 — Integration Boundary](02-integration-boundary.md#asset-resolution) — how base64 → local file persistence works.
- [08 — Video Generation](08-video-generation.md) — how the same references feed `i2v` / `fl2v` / `s2v` (planned).
- [06 — Prompt Engineering](06-prompt-engineering.md) — how `image-01` prompts are drafted from screenplay intent (planned).
