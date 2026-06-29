# 05 — Movie Pipeline

> How a one-line scenario becomes a rendered film. The pipeline is
> **reference-first** and **screenplay-driven**: visuals are locked before any
> video is generated, and the screenplay is the editable source of truth that
> every downstream artifact traces back to.

```mermaid
flowchart LR
  A[Scenario] --> B[Screenplay<br/>M3 expand]
  B --> C[Look-Dev<br/>image-01 refs + characters]
  C --> D{Per shot}
  D -->|key frame| E[Shot video<br/>Hailuo i2v/fl2v/s2v]
  D -->|text only| E2[Shot video<br/>Hailuo t2v]
  B --> F[Dialogue<br/>speech TTS per character]
  B --> G[Score<br/>music-2.6 + lyrics]
  E --> H[Timeline]
  E2 --> H
  F --> H
  G --> H
  H --> I[(Render MP4<br/>FFmpeg sidecar)]
```

## Phase 1 — Scenario intake

**Input:** free-text idea (any language). **Output:** `Project.scenario`.

The director types or pastes a scenario. Optionally they pin references
(inspiration images, a mood) and set aspect ratio + locale. Nothing is generated
yet; this is intent capture.

## Phase 2 — Screenplay expansion (MiniMax-M3)

**Input:** scenario + locale + desired length. **Output:** `Screenplay`
(acts → scenes → shots) with per-shot direction and dialogue.

- A system prompt constrains M3 to emit **structured JSON** (matching the data
  model), not prose, so the result is directly editable in Lumio's screenplay
  view. See [06 — Prompt Engineering](06-prompt-engineering.md).
- Each `Scene` gets a heading, location, time-of-day, mood; each `Shot` gets a
  shot type, description, suggested camera, and mode hint.
- Dialogue is attributed to characters by name; characters are inferred and
  pre-seeded into `LookDev.characters` with descriptions.
- The director edits everything before proceeding — generation is downstream of
  approval, not the other way around.

## Phase 3 — Reference-first look development (image-01)

**Input:** characters + scene descriptions. **Output:** `LookDev` (character
face refs, locations, props, mood board).

This is the step that makes Lumio a film tool rather than a clip generator:

1. **Characters** — generate a canonical face per character with `image-01`
   (subject-reference for consistency). This `subjectRefAssetId` is what every
   `s2v` shot later references; changing it re-casts the character film-wide.
2. **Locations / props / mood** — generate reference images per scene so the
   visual language is agreed before expensive video runs.

Because video modes (i2v/fl2v/s2v) consume reference images, locking look-dev
first is what yields **coherent, castable** shots instead of disconnected clips.
See [07 — Image References](07-image-references.md).

## Phase 4 — Per-shot video (Hailuo)

**Input:** a shot + its references. **Output:** `Shot.clipAssetId`.

For each shot, MiniMax-M3 translates the director's `description` + chosen
camera into a model-ready `prompt` (with `[command]` syntax where useful), then
the right mode fires:

| Situation                                | Mode  | Reference            |
| ---------------------------------------- | ----- | -------------------- |
| Pure motion, no fixed subject            | t2v   | —                    |
| Animate a key frame (established angle)  | i2v   | key-frame image      |
| Define start and end framing             | fl2v  | first + last frames  |
| A named character must stay on-model     | s2v   | character face ref   |

Shots generate **in parallel** (within rate limits); progress streams over
`minimax://video-task`. A failed/unsatisfactory shot regenerates with an edited
prompt — only that shot re-runs. See [08 — Video Generation](08-video-generation.md).

## Phase 5 — Dialogue & narration (speech)

**Input:** `Scene.dialogue` + `Character.voiceId`. **Output:** speech assets.

- Per-line synthesis via the **WebSocket** path (short lines, real-time).
- Full narration / long monologue via **async long-form** (≤1M chars, with
  sentence timestamps for subtitle alignment).
- Voices come from the system catalog, voice cloning (from a sample), or voice
  design (from text). Each character keeps one voice across the film.
See [09 — Speech & Dialogue](09-speech-and-dialogue.md).

## Phase 6 — Score & SFX (music-2.6)

**Input:** project mood + scene tempos. **Output:** music assets.

- Optionally auto-generate **lyrics** (or reuse the screenplay's themes), then
  generate a full song; or generate **instrumental** underscores.
- Cover mode can re-style an existing piece per scene mood.
See [10 — Music Generation](10-music-generation.md).

## Phase 7 — Timeline assembly

**Input:** all shot/video + dialogue + music assets. **Output:** `Timeline`.

Clips are placed on tracks (video / dialogue / music / sfx), trimmed, and
aligned. The director adjusts ordering, timing, and per-clip effects. Because
every clip is a local asset, the timeline is fully offline-editable.
See [11 — Timeline & Rendering](11-timeline-and-rendering.md).

## Phase 8 — Render (FFmpeg sidecar)

**Input:** timeline + render options. **Output:** final MP4.

The Rust orchestration layer builds an FFmpeg filtergraph (concatenation,
transitions, audio mixing/ducking, subtitle burn-in from speech timestamps) and
runs it through `tauri-plugin-shell`, streaming progress to the webview.

## Iteration model

Every phase is **re-runnable in isolation**:

- Edit a prompt → regenerate one shot (Phase 4 only).
- Re-cast a character → regenerate references + all that character's s2v shots
  (Phase 3 → Phase 4).
- Swap a voice → re-synthesize that character's lines (Phase 5).
- Re-edit the timeline → re-render (Phase 8).

Because assets are immutable and referenced by id, regeneration never corrupts
the timeline — it just produces a new asset the director can swap in.
