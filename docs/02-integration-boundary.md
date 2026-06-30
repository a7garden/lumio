# 02 — Integration Boundary

> **Rule: the webview never talks to MiniMax.** Every MiniMax network call is a
> `#[tauri::command]` in the Rust backend. The React frontend only `invoke()`s
> commands and listens for events. The API key never crosses into the webview.

This is the single most important architectural decision in Lumio. It exists for
three independent, hard reasons — any one of them is sufficient on its own.

## 1. The API key must not live in the webview

A webview's memory is reachable from devtools and from any script running in the
renderer. Putting the MiniMax API key in the webview means:

- It is trivially exfiltrable by a compromised dependency or an XSS in a future
  rich-text editor.
- It must be persisted somewhere the renderer can read (localStorage, IndexedDB),
  i.e. in plaintext-ish form outside the OS secret store.

**Resolution:** the key is stored in a local TOML file
(`$APPDATA/lumio/secrets.toml`) and loaded into `AppState` behind a `RwLock`.
On Unix the file is set to owner-only mode (0600); on Windows it inherits the
user-private ACL under `%APPDATA%`. Commands read it via `state.require_key()`.
The webview only ever receives a **masked prefix** (`sk-…3f2a`) for display.

## 2. CORS makes direct browser calls impractical

MiniMax endpoints do not return `Access-Control-Allow-Origin` headers for
arbitrary origins. A `fetch("https://api.minimax.io/...", { headers: {
Authorization } })` from the webview is a cross-origin credentialed request that
the browser blocks or pre-flights into failure.

You *could* fight this with a Vite dev proxy and CSP tweaks, but it is fragile,
dev-only, and still leaves the key in the renderer. The Rust process is a normal
HTTP client with no CORS concept — it just works, in dev and production.

## 3. The TTS WebSocket requires a header the webview cannot set

MiniMax synchronous TTS authenticates over WebSocket with an
`Authorization: Bearer` header (`wss://api.minimax.io/ws/v1/t2a_v2`). The
browser/webview `WebSocket` constructor accepts **only a URL and an optional list
of subprotocols** — there is no way to set custom headers. A direct frontend
connection fails authentication.

**Resolution:** `tokio-tungstenite` in Rust opens the socket, injects the
`Authorization` header, runs the `task_start → task_continue → task_finish` flow,
and writes the resulting audio to disk. The webview just gets an asset id back.

> Subprotocol trickery (passing the key in the URL query) is rejected: it leaks
> the key into URLs/logs and is not how MiniMax authenticates.

## The command surface

All commands live in `src-tauri/src/commands.rs`. The contract is mirrored in
`src/lib/tauri.ts`.

| Command (invoke name)       | Rust module     | MiniMax endpoint                              |
| --------------------------- | --------------- | --------------------------------------------- |
| `minimax_api_key_status`    | `state`         | — (secrets.toml)                              |
| `minimax_set_api_key`       | `state`         | — (secrets.toml)                              |
| `minimax_clear_api_key`     | `state`         | — (secrets.toml)                              |
| `minimax_token_remains`     | `minimax::balance` | `GET /v1/token_plan/remains`               |
| `minimax_generate_text`     | `minimax::text` | `POST /v1/chat/completions` (SSE-capable)     |
| `minimax_generate_images`   | `minimax::image`| `POST /v1/image_generation`                   |
| `minimax_generate_video`    | `minimax::video`| `POST /v1/video_generation`                   |
| `minimax_video_task`        | `minimax::video`| `GET /v1/query/video_generation`              |
| `minimax_generate_speech`   | `minimax::speech`| `WSS /ws/v1/t2a_v2` *or* `POST /v1/t2a_async_v2`|
| `minimax_generate_music`    | `minimax::music`| `POST /v1/music_generation`                   |
| `minimax_generate_lyrics`   | `minimax::music`| `POST /v1/lyrics_generation`                  |

(Planned orchestration commands will add `minimax_poll_video`, asset retrieval
via `minimax::files::retrieve`, voice list/clone/design, and render via the
FFmpeg sidecar — all on the Rust side.)

## Event model (Rust → webview)

Long-running or streaming work pushes progress over Tauri events so the webview
stays reactive without polling:

| Event                       | Payload (Rust type)                                         | Emitted by                                                          |
| --------------------------- | ----------------------------------------------------------- | ------------------------------------------------------------------- |
| `minimax://text-delta`      | `{ requestId, delta, done }` (`TextDelta`)                  | `minimax::text::generate` (when `stream: true`)                      |
| `minimax://video-task`      | `{ taskId, projectId, status, assetId?, errorMessage? }` (`VideoTaskEvent` in `project::orchestrator`) | `minimax_track_video_task` → background poller; success/failure + every API status flip |
| `minimax://speech-progress` | `{ taskId, projectId, status }` (`SpeechProgressEvent`)       | `speech_long::poll_until_done` (long-form TTS); also `spawn_speech_progress` for fire-and-forget callers |
| `minimax://usage-recorded`  | `UsageEntry`                                                | `ledger::record` — fired after every successful MiniMax generation; updates the header badge local-estimate and the Settings ledger table |
| `minimax://token-remains`   | `TokenRemains`                                              | `commands::emit_remains` after each generation, plus the module-load `minimax_token_remains` query |
| `minimax://job`             | `Job` (full payload — see [18](18-background-jobs.md))      | `jobs::Catalog` — every catalog mutation (status flip, progress tick, complete, fail, cancel). The webview mirrors the payload in `src/stores/jobs.ts` and renders it in the header bell. |

## Error propagation

Commands return `Result<T, MiniMaxError>`. `MiniMaxError` derives `Serialize`
and is forwarded to the webview as a structured object (`{ kind, message }`),
so the UI can distinguish `NoApiKey`, `Api { code, message }` (e.g. 1008
insufficient balance, 1026 sensitive content), network, and decode errors.

The MiniMax `base_resp.status_code` is mapped into `MiniMaxError::Api` by
`BaseResp::ok_or_error()`; non-zero codes surface to the user with their
message. See [03 — API Reference](03-minimax-api-reference.md#error-codes).

## Asset resolution

Generated artifacts are addressed by MiniMax `file_id`s (video) or returned
inline (image base64). The Rust layer resolves them to **local assets**:

- **Images**: base64 → `$APPDATA/lumio/<project>/assets/<assetId>.{png,jpg}`; a
  `convertFileSrc`-style URL is handed to the webview for preview.
- **Video/audio**: `file_id` → `GET /v1/files/retrieve` → `download_url`
  (valid ~9h) → download bytes → persist locally → return the local asset id.

This means the timeline always references stable local paths; the MiniMax-hosted
download URLs are treated as ephemeral transport, never as the source of truth.

## Why not split (some calls in frontend, some in Rust)?

A hybrid is the worst of both worlds: two auth paths, two error models, the key
in the renderer for the frontend calls, and the WS path forced into Rust anyway.
Centralizing on Rust gives one boundary, one key location, one error type, and
one async story.
