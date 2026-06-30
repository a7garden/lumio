# 01 — Architecture

Lumio is a **Tauri v2** desktop app: a React webview (the UI) and a Rust process
(the integration + orchestration layer). The split is deliberate and load-bearing
— see [02 — Integration Boundary](02-integration-boundary.md).

## Layered view

```mermaid
flowchart TD
  subgraph WebView["React webview (port 5180)"]
    UI["UI: routes, components, i18n, theme"]
    ST["Zustand stores (settings, usage)"]
    BIND["src/lib/tauri.ts — typed invoke() + event listeners"]
  end
  subgraph Rust["Rust process"]
    CMD["commands.rs — #[tauri::command] surface"]
    STATE["state.rs — API key (secrets.toml) + reqwest::Client"]
    MM["minimax/* — one module per modality"]
    JOBS["jobs::Catalog — in-memory tracker for long-running work,<br/>persisted to $APPDATA/lumio/jobs.json"]
    ORCH["orchestration (planned): asset store, polling, prompt flows"]
    FFMPEG["FFmpeg sidecar (tauri-plugin-shell)"]
  subgraph External["External services"]
    MMX["MiniMax API<br/>api.minimax.io"]
  end

  UI --> ST
  UI --> BIND
  BIND -->|invoke / listen| CMD
  CMD --> STATE
  CMD --> MM
  MM -->|HTTPS / WSS| MMX
  ORCH --> MM
  ORCH --> FFMPEG
```

**The webview never opens a socket to MiniMax.** Every network call is a Tauri
command in Rust; the webview only `invoke()`s and listens for events.

## Process model

- **One OS process**, two execution contexts:
  - The **webview** renders React, holds UI state, and issues commands.
  - The **Rust runtime** owns the `reqwest::Client`, the API key, the
    `tokio` async runtime, and the WebSocket connections.
- Long-running work (video polling, 1M-char async TTS, FFmpeg render) runs as
  `async` tasks on the Rust side and reports progress back over **Tauri events**.
  This keeps the webview responsive and avoids webview timeouts.

## Frontend structure

```
src/
├─ main.tsx               # entry; imports i18n + index.css
├─ App.tsx                # HashRouter + routes
├─ index.css              # OKLCH tokens (light + dark), Tailwind v4 theme map
├─ components/
│  ├─ app-shell.tsx       # sidebar nav + header bar
│  ├─ header/             # token-badge, theme-toggle, language-switcher
│  └─ ui/                 # shadcn primitives (button, dropdown-menu, …)
├─ routes/                # dashboard, settings, placeholders
├─ stores/
│  ├─ settings.ts         # theme + language (persisted)
│  └─ usage.ts            # header quota badge (subscribes to events)
├─ i18n/                  # index.ts + locales/{en,ko}.json
└─ lib/
   ├─ utils.ts            # cn() class merge
   └─ tauri.ts            # the command/event contract (mirrors Rust types)
```

## Backend structure

```
src-tauri/
├─ tauri.conf.json        # devUrl http://localhost:5180, productName "Lumio"
├─ capabilities/default.json
└─ src/
   ├─ main.rs / lib.rs    # bootstrap: plugins, state, command registration
   ├─ state.rs            # AppState: secrets.toml key + shared reqwest::Client
   ├─ commands.rs         # the ONLY webview↔Rust bridge
   └─ minimax/
      ├─ mod.rs / client.rs   # base URLs + bearer auth
      ├─ error.rs             # MiniMaxError (serialized to the webview)
      ├─ types.rs             # shared request/response (camelCase ↔ TS)
      ├─ balance.rs           # token_plan/remains
      ├─ text.rs              # chat completions + SSE streaming
      ├─ video.rs             # create / query (t2v/i2v/fl2v/s2v)
      ├─ image.rs             # image_generation
      ├─ speech.rs            # t2a_v2 WebSocket + async long TTS
      ├─ music.rs             # music_generation + lyrics
      └─ files.rs             # upload / retrieve / retrieve_content
```

## Data flow: scenario → film

```mermaid
sequenceDiagram
  participant U as Director (UI)
  participant W as Webview
  participant R as Rust
  participant M as MiniMax
  participant FS as Asset Store (local)

  U->>W: Enter scenario
  W->>R: invoke(generate_text, expand)
  R->>M: POST /v1/chat/completions (M3, stream)
  M-->>R: SSE deltas
  R-->>W: event minimax://text-delta
  W->>U: Show screenplay (editable)
  U->>W: Approve references
  W->>R: invoke(generate_images, subject_ref)
  R->>M: POST /v1/image_generation
  M-->>R: base64 images
  R->>FS: persist assets
  R-->>W: GeneratedImage[]
  U->>W: Generate shot (i2v from key frame)
  W->>R: invoke(generate_video)
  R->>M: POST /v1/video_generation
  M-->>R: task_id
  R-->>W: task_id (poll starts)
  R->>M: GET /v1/query/video_generation (loop)
  M-->>R: Success + file_id
  R->>M: GET /v1/files/retrieve
  M-->>R: download_url
  R->>FS: download + persist clip
  R-->>W: event minimax://video-task (done)
```

Dialogue (speech) and score (music) follow the same pattern; speech uses the
WebSocket path for short lines and the async path for long narration. The
timeline then references local assets by id, and the render command drives the
FFmpeg sidecar to produce the final MP4.

## Key technology decisions

- **Tauri v2** (not Electron): small binary, native webview, Rust integration
  story, no Node runtime shipped.
- **Bun** for JS tooling (install, build, dev server) — fast and Tauri-friendly.
- **Vite 7 on port 5180** — avoids the crowded 5173; `strictPort` so Tauri's
  `devUrl` is deterministic.
- **Tailwind v4 + OKLCH** — perceptual color space, CSS-first config, native
  dark/light via token swaps.
- **react-i18next** (en/ko) — synchronous bundled resources, no loading flash.
- **Zustand** — minimal, no provider boilerplate, fits command-driven updates.
- **reqwest (rustls)** + **tokio-tungstenite** — no OpenSSL system dependency;
  the WS client is required because the webview cannot set auth headers.

## State management

- **Frontend**: Zustand stores. `settings` (theme, language) is persisted to
  `localStorage`; `usage` subscribes to `minimax://token-remains` events and
  exposes the header badge value.
- **Backend**: `AppState` (secrets.toml key + `reqwest::Client`) is a single managed
  resource shared across commands. Project/asset state (planned) lives on disk
  under `$APPDATA/lumio/<projectId>/`.
