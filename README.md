# Lumio

> An AI cinematic authoring studio that turns a screenplay into a finished film.
> Powered end-to-end by [MiniMax](https://platform.minimax.io) generative models —
> Hailuo video, `image-01`, `speech-2.8`, and `music-2.6` — orchestrated by the
> MiniMax-M3 reasoning model.

Lumio is a desktop application (Tauri v2 + React) for **making movies**, not just
rendering clips. A user writes or pastes a scenario; Lumio expands it into a
structured screenplay, extracts visual references and character look-dev first,
then generates video clips, dialogue voiceover, and a score, and composites them
on a timeline that exports a final MP4 via a bundled FFmpeg sidecar.

---

## Highlights

- **Reference-first pipeline** — establish characters, locations, and mood with
  `image-01` (with subject-reference for face consistency) before any video.
- **Scenario-driven authoring** — MiniMax-M3 turns a one-line idea into a
  structured screenplay, shot list, and per-clip prompts (prompt engineering).
- **Full modality coverage** — video (text/image/first-last-frame/subject-ref),
  dialogue (sync + 1M-char async TTS, voice cloning/design), and music
  (generation, lyrics, covers).
- **Clip assembly & render** — a multi-track timeline (video, dialogue, music,
  SFX) rendered to a final MP4 by an FFmpeg sidecar.
- **Always-on quota awareness** — the header shows remaining Token Plan quota
  (live `/v1/token_plan/remains`, with a local-usage estimate fallback).
- **Bilingual UI** — English and 한국어, fully themeable in dark/light using an
  OKLCH color system.

## Architecture in one sentence

**The webview never talks to MiniMax.** Every API call is a Tauri command in the
Rust backend; the React frontend only `invoke()`s commands and listens for
events. The API key lives in a local file (`$APPDATA/lumio/secrets.toml`, owner-only) and never crosses into the webview.
See [`docs/02-integration-boundary.md`](docs/02-integration-boundary.md).

## Tech stack

| Layer      | Choice                                                        |
| ---------- | ------------------------------------------------------------- |
| Shell      | Tauri v2 (Rust)                                               |
| Frontend   | React 19, TypeScript, Vite 7 (dev port **5180**, not 5173)   |
| Styling    | Tailwind CSS v4, OKLCH tokens, shadcn/ui + Radix primitives   |
| i18n       | react-i18next (en, ko)                                        |
| State      | Zustand                                                       |
| HTTP (Rust)| `reqwest` (rustls) for REST                                   |
| WS (Rust)  | `tokio-tungstenite` for synchronous TTS (the webview can't)   |
| Secrets    | local TOML file (secrets.toml, 0600 on Unix)                 |
| Render     | FFmpeg sidecar (`tauri-plugin-shell`)                         |

## Quick start

```bash
bun install                 # frontend + dev tooling
bunx tauri icon ./public/lumio.svg   # generate the app icon set (first run)
bun run tauri:dev           # launches the desktop app on http://localhost:5180
```

Then open **Settings** inside Lumio and paste your MiniMax API key (Token Plan
subscription key recommended — it enables live quota in the header).

> The web dev server alone runs with `bun run dev` (no Rust shell) on
> `http://localhost:5180`, but MiniMax commands only resolve inside the Tauri
> desktop app where the Rust backend is running.

## Project layout

```
Lumio/
├─ src/                      # React frontend
│  ├─ components/            # app shell, header, ui primitives
│  ├─ routes/                # dashboard, settings, …
│  ├─ stores/                # zustand (settings, usage)
│  ├─ i18n/                  # en / ko locales
│  └─ lib/tauri.ts           # the command/event contract (mirrors Rust)
├─ src-tauri/                # Rust backend
│  ├─ src/
│  │  ├─ commands.rs         # #[tauri::command] surface (the only bridge)
│  │  ├─ state.rs            # AppState + secrets.toml
│  │  └─ minimax/            # one module per modality
│  └─ tauri.conf.json        # dev port 5180, productName "Lumio"
└─ docs/                     # design & API reference (English)
```

## Documentation

The `docs/` folder is the authoritative design reference. Start with:

1. [`docs/00-overview.md`](docs/00-overview.md) — vision, scope, glossary
2. [`docs/01-architecture.md`](docs/01-architecture.md) — layers & data flow
3. [`docs/02-integration-boundary.md`](docs/02-integration-boundary.md) — why Rust owns all MiniMax I/O
4. [`docs/03-minimax-api-reference.md`](docs/03-minimax-api-reference.md) — every endpoint, params, schemas
5. [`docs/05-movie-pipeline.md`](docs/05-movie-pipeline.md) — scenario → finished film

See [`AGENTS.md`](AGENTS.md) for the rules any contributor (human or AI) must follow.

## License

Proprietary — © Lumio. All rights reserved.
