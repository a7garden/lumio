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

The user supplies their own MiniMax API key (stored in a local TOML file (`$APPDATA/lumio/secrets.toml`)). Lumio
tracks remaining Token-Plan quota and shows it in the header at all times.

## Vision

Generative video tools stop at the clip. A filmmaker needs a **film**: a coherent
sequence of shots tied together by performance, dialogue, and music. Lumio
treats the screenplay as the source of truth and orchestrates every modality
toward one rendered artifact, while keeping the director in control at each
## Implementation status (parity summary)

Every numbered core capability above has shipped in code. Where the
design pipeline was "the Rust backend owns X" the corresponding
commands live in `src-tauri/src/commands.rs` (registered in
`src-tauri/src/lib.rs`) and are mirrored in `src/lib/tauri.ts` and
`src/lib/project.ts`. Cross-cutting concerns:

  - **Local-first** — every project lives at
    `$APPDATA/lumio/projects/<id>/project.json` (`src-tauri/src/project/store.rs`).
    The 17 design docs (`docs/`) describe **what was specified**;
    `src/` and `src-tauri/src/` describe **what runs**. Doc drift is
    expected to be small and the parity is verified by the project's
    integration tests (`render::tests` exercises the FFmpeg sidecar
    pipeline end-to-end with `ffprobe` content checks).
  - **Locale count** — 218 keys, 2 locales (en, ko). Adding a third
    requires touching `src/i18n/index.ts` (`SUPPORTED_LANGUAGES` +
    `detectInitialLanguage`) and the `language.<code>` entry in every
    locale file. See `docs/13-i18n.md §2`.
  - **FFmpeg** — bundled as a Tauri sidecar at
    `src-tauri/binaries/ffmpeg-<target>` (`tauri.conf.json`
    `bundle.externalBin`); the render pipeline uses
    `app.shell().sidecar("ffmpeg")` — not `PATH` — so production builds
    don't depend on a system install. See `docs/11-timeline-and-rendering.md`.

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
- [14 — Theme and Design System](14-theme-and-design-system.md)
- [15 — Security](15-security.md)
- [16 — Development](16-development.md)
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
