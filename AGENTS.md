# AGENTS.md

Guidance for AI agents and humans working in this repository. Keep it short;
the `docs/` folder holds the detail.

## The one rule that matters most

**All MiniMax network I/O happens in the Rust backend (`src-tauri/`), never in
the webview.** The React frontend (`src/`) only calls `invoke("<command>")` and
listens to `tauri` events. Do not add `fetch`/`WebSocket` calls to MiniMax from
the frontend — the webview cannot set the `Authorization` header (TTS websocket)
and must never hold the API key.

## Conventions

- **Language:** code comments and all files under `docs/` are **English**. Talk
  to the maintainer in Korean. UI strings are i18n keys (`src/i18n/locales/`),
  not hardcoded text.
- **Color:** use the OKLCH tokens in `src/index.css` (e.g. `bg-primary`). Never
  hardcode hex/rgb. Add new tokens in both `:root` and `.dark`.
- **i18n:** every user-facing string gets an `en` and `ko` entry. Nested keys
  mirror the feature area (`header.tokenBadge.remaining`).
- **Dev port is 5180**, not 5173. Do not change it without updating
  `vite.config.ts` and `tauri.conf.json` together.
- **Types are the contract.** `src/lib/tauri.ts` mirrors the Rust structs in
  `src-tauri/src/minimax/types.rs` and the command signatures in
  `commands.rs`. Change both sides together.

## Where things live

- `src-tauri/src/commands.rs` — the command surface (the only webview↔Rust bridge)
- `src-tauri/src/minimax/<modality>.rs` — one file per MiniMax capability
- `src-tauri/src/state.rs` — API key (local TOML file: secrets.toml) + shared `reqwest::Client`
- `src/lib/tauri.ts` — typed `invoke()` wrappers + event types
- `src/stores/` — Zustand stores (settings: theme/lang; usage: header quota)

## Running & verifying

```bash
bun install
bun run typecheck        # tsc, fast
bun run build            # frontend production build (the quick correctness gate)
cargo check --manifest-path src-tauri/Cargo.toml   # Rust compiles
bun run tauri:dev        # full desktop app
```

The frontend build is the fast correctness check; `cargo check` validates the
integration layer. Run `bun run tauri:dev` to exercise real MiniMax calls
(requires an API key in Settings).

## Before you yield

- `bun run build` passes.
- No new hardcoded UI strings (all through i18n).
- No MiniMax call added to the frontend.
- If you touched `src/lib/tauri.ts`, the matching Rust command/type was updated.
