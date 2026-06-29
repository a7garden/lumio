# 00 — Overview

> Lumio is a desktop application for **making films** with generative AI. It is
> not a clip generator. A user supplies a scenario; Lumio expands it into a
> structured screenplay, establishes characters and look-development through
> image references, then generates video clips, spoken dialogue, and an
> original score, and composites everything on a multi-track timeline that
> renders to a final MP4.

All generation is powered by **MiniMax** models:

| Capability        | Model(s)                                   | Used for                                   |
| ----------------- | ------------------------------------------ | ------------------------------------------ |
| Reasoning / LLM   | `MiniMax-M3` (1M ctx, multimodal)          | Scenario expansion, prompt engineering     |
| Video             | `MiniMax-Hailuo-2.3`, `S2V-01`             | Shots (text / image / first-last / subject)|
| Image             | `image-01`                                 | References, key art, look-dev, first frames|
| Speech            | `speech-2.8-hd` (sync WS + async long)     | Dialogue, narration, voiceover             |
| Music             | `music-2.6` (+ lyrics generation)          | Score, theme songs                         |

The user supplies their own MiniMax API key (stored in the OS keychain). Lumio
tracks remaining Token-Plan quota and shows it in the header at all times.

## Vision

Generative video tools stop at the clip. A filmmaker needs a **film**: a coherent
sequence of shots tied together by performance, dialogue, and music. Lumio
treats the screenplay as the source of truth and orchestrates every modality
toward one rendered artifact, while keeping the director in control at each
step (references before video, editable prompts, per-clip regeneration).

## Core capabilities

1. **Scenario → Screenplay.** A free-text idea is expanded by MiniMax-M3 into a
   structured screenplay (acts, scenes, shots) with per-shot direction.
2. **Reference-first look development.** Characters, locations, props, and mood
   are established with `image-01` *before* any video is generated. Subject
   references lock a character's face across shots.
3. **Prompt engineering.** MiniMax-M3 drafts and refines model-ready prompts
   (including Hailuo camera `[command]` syntax) from natural direction.
4. **Per-shot video generation.** Each shot becomes a clip via the right mode:
   text-to-video, image-to-video (from a reference key frame), first-last-frame,
   or subject-reference (face consistency).
5. **Dialogue & voiceover.** Spoken lines are synthesized per character with
   MiniMax speech (sync for short lines, async long-form for full narration),
   with voice cloning/design for custom voices.
6. **Score & SFX.** `music-2.6` generates an original score from a mood prompt
   and (optionally auto-generated) lyrics; instrumental or vocal.
7. **Timeline & render.** A multi-track timeline (video / dialogue / music / SFX)
   is composited and rendered to a final MP4 by a bundled FFmpeg sidecar.
8. **Quota awareness.** The header always shows remaining Token-Plan quota
   (live, with a local-usage estimate fallback).

## Non-goals (v1)

- Cloud sync or multi-user collaboration — projects are local-first.
- Live streaming / real-time generation during playback.
- A full NLE — Lumio's timeline is purpose-built for AI-generated assets, not a
  replacement for Premiere/DaVinci. An EDL/XML export path is planned.
- Model training or fine-tuning.
- Provider portability beyond MiniMax (the integration is MiniMax-specific by
  design; a provider abstraction is a future consideration, not a v1 goal).

## Glossary

| Term            | Meaning                                                                 |
| --------------- | ----------------------------------------------------------------------- |
| **Project**     | A single film. Top-level container for all assets and the timeline.     |
| **Screenplay**  | Structured text: acts → scenes → shots, the source of truth.            |
| **Scene**       | A contiguous location/time. Groups shots that share look-dev.           |
| **Shot / Clip** | One generated video segment (one camera, one take). Becomes a timeline clip.|
| **Reference**   | An image (or set) establishing a character/location/prop/mood.          |
| **Look-dev**    | The reference set that defines the visual language of a scene/project.  |
| **Track**       | A timeline lane: video, dialogue, music, or SFX.                        |
| **Asset**       | Any generated artifact (image, video, audio) persisted to the project.  |
| **Render**      | The final composite MP4 produced from the timeline by FFmpeg.           |
| **Token Plan**  | MiniMax subscription giving a shared usage quota across modalities.      |

## Document index

- [01 — Architecture](01-architecture.md)
- [02 — Integration Boundary](02-integration-boundary.md)
- [03 — MiniMax API Reference](03-minimax-api-reference.md)
- [04 — Data Model](04-data-model.md)
- [05 — Movie Pipeline](05-movie-pipeline.md)
- [06 — Prompt Engineering](06-prompt-engineering.md)
- [07 — Image References & Look-Dev](07-image-references.md)
- [08 — Video Generation](08-video-generation.md)
- [09 — Speech & Dialogue](09-speech-and-dialogue.md)
- [10 — Music Generation](10-music-generation.md)
- [11 — Timeline & Rendering](11-timeline-and-rendering.md)
- [12 — Billing & Usage](12-billing-and-usage.md)
- [13 — Internationalization](13-i18n.md)
- [14 — Theme & Design System](14-theme-and-design-system.md)
- [15 — Security](15-security.md)
- [16 — Development](16-development.md)
