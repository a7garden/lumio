# 12 — Billing & Usage

> How Lumio shows the director exactly how much budget remains, in the header,
> at all times — and the honest limits of that figure.

The header requirement is non-negotiable: **remaining tokens are always
visible**. The `TokenBadge` component (`src/components/header/token-badge.tsx`)
is mounted in the app shell next to the language and theme controls
(`src/components/app-shell.tsx`), so the figure is one glance away on every
screen. Behind that badge sits a **live-only** implementation today: one
Rust command calls `GET /v1/token_plan/remains`, surfaces the figure, and
falls back to an indeterminate "estimating…" state when the call fails or
the user's key does not have a Token Plan. The local-usage estimation path
that would corroborate and replace the live call is a design seam — the
plumbing is partial and the numbers are not yet computed. This doc calls
that gap out instead of dressing it up.

## 1. The two MiniMax billing models

MiniMax offers two ways to buy generation capacity, and Lumio has to work
with either key the user has on file.

| Model                | Key prefix (typical) | Quota shape                                              | Balance query                        |
| -------------------- | -------------------- | -------------------------------------------------------- | ------------------------------------ |
| **Token Plan** (subscription) | Token Plan / Coding Plan key | Shared quota across modalities (text, image, video, speech, music); enforced via a **5-hour rolling window** and a **weekly window** | `GET /v1/token_plan/remains` *(corroborated, see §3)* |
| **Pay-as-you-go**    | Top-up / balance key  | Pre-purchased balance debited per call; no public window  | **None** — balance is only visible in the MiniMax web console |

The Token-Plan model is what Lumio is tuned for: one quota, any modality,
replenished on a rolling schedule. The 5-hour window governs bursty
generation (so a single user can't burn the whole subscription in one
sitting); the weekly window sets the long-term ceiling. The same
`usage_percent` figure reported in `model_remains[0]` represents the
remainder in the active 5-hour slot for the chat model — the figure Lumio
pins the badge to when it's available.

Pay-as-you-go has no programmatic balance query. The web console is the
only source of truth, and even that is out of band for a desktop app. Lumio
has no working solution for these keys today (see §5).

## 2. The header requirement: "remaining tokens always visible"

Three rules drive the design:

1. **Always rendered.** The badge is part of `app-shell.tsx`'s top bar; it is
   not a route-scoped widget. The user never has to navigate to a "usage"
   page to find out whether they can keep generating.
2. **Never blank.** Even when no live figure exists, the badge renders a
   state — `noKey` (a destructive pill linking to Settings), or `estimating`
   (neutral, while the live call is in flight or has failed). A missing
   badge is a bug, not a state.
3. **Honest about provenance.** A live Token-Plan value is shown as live; a
   missing value is shown as `estimating` (not as a number invented from
   nothing). They look different on purpose (label text and dropdown title
   in `src/components/header/token-badge.tsx`), and they never pretend to
   be the same thing.

The visual states, as implemented in `token-badge.tsx`:

| State           | Trigger                                                    | Render                                       |
| --------------- | ---------------------------------------------------------- | -------------------------------------------- |
| `noKey`         | `hasApiKey === false`                                      | `TriangleAlert` icon + `"No API key"`; click → Settings |
| `estimating`    | Key present but `remainingFraction === null` (live call failed, or in flight) | `Coins` icon + `"Estimating usage…"`; neutral border |
| Live percent    | `live === true` and fraction known                         | `Coins` icon + `"<n>% left"`; neutral border |
| Low-quota       | `live === true` and `remainingFraction < 0.15`             | Same as above, but `border-destructive text-destructive` (red ring) |
| Dropdown        | Click on the trigger                                       | `Token Plan` / `Estimating usage…` title, optional `5h window: start–end` line, `Refresh balance` + `Open settings` items |

The 15% threshold is the only reactive billing UI in the app. The threshold
lives in `token-badge.tsx` (`isLow = fraction < 0.15`); it is the
"stop and consider" prompt before the user kicks off a Hailuo 10-second
shot that will burn through the rest of the window.

## 3. The current implementation: one live call, an honest fallback

`minimax_token_remains` (`src-tauri/src/commands.rs`) is the only command
the badge depends on. It tries the live endpoint first and never raises an
error to the webview when the call fails — it returns a sentinel
`TokenRemains { live: false, remaining_fraction: None, label: "Estimating
usage…" }` instead.

```mermaid
flowchart TD
  UI[Header renders TokenBadge] -->|on mount + Refresh click| CMD["minimax_token_remains (Rust)"]
  CMD -->|require_key| KEY{key in keychain?}
  KEY -- no --> NK[set hasApiKey=false<br/>badge: noKey]
  KEY -- yes --> FETCH["balance::fetch<br/>GET /v1/token_plan/remains"]
  FETCH -->|success, defensive parse| LIVE[TokenRemains { live:true, fraction, window, label }]
  FETCH -->|any error:<br/>no key, offline,<br/>schema drift, 4xx/5xx| EST[TokenRemains { live:false, fraction:null, label:'Estimating usage…' }]
  LIVE --> RET[returned to webview<br/>Zustand store updated]
  EST --> RET
  RET --> BADGE[Badge picks live vs estimating branch]
```

The flow above is the entire wire. There is no background poller, no
`emit("minimax://token-remains", …)` anywhere in the Rust codebase, and no
code that sums response `usage` from completed generations. The
`minimax://token-remains` event exists as a contract surface in
`src/lib/tauri.ts` (`onTokenRemainsChanged`) and is referenced by
`src/stores/usage.ts`'s module-load subscription, but **nothing currently
emits it**. A future implementation that pushes a spent estimate from the
backend can plug into that event name without changing the webview
contract.

### 3.1 Primary: `GET /v1/token_plan/remains`

`src-tauri/src/minimax/balance.rs` makes the call. The deserializer is
deliberately permissive:

```rust
#[derive(Debug, Deserialize)]
struct RemainsResp {
    #[serde(default, alias = "usagePercent")]
    usage_percent: Option<f64>,
    #[serde(default)]
    start_time: Option<String>,
    #[serde(default)]
    end_time: Option<String>,
    #[serde(default)]
    model_remains: Vec<ModelRemain>,
}
```

Two things to call out — both matter for honesty:

- **`usage_percent` is REMAINING, not consumed.** The field name reads like
  consumption ("usage"), and MiniMax's own naming has been seen as
  `usagePercent` on some builds and `usage_percent` on others. The Rust
  comment in `balance.rs` says it explicitly:

  > the field appears as `usage_percent` or `usagePercent` depending on the
  > build, and represents REMAINING quota.

  `balance::fetch` treats it as a fraction of quota left
  (`(p / 100.0).clamp(0.0, 1.0)`) and labels the badge `"<n>% left"`. **Inverting
  this — treating it as a consumed percentage — would make the badge lie in
  the most dangerous direction: showing 80% left when 80% is gone.** That
  is the single most important non-obvious rule in this whole doc.
- **`model_remains[0]` is preferred, then top-level.** The first entry is
  typically the chat window; if it's absent or its `usage_percent` is `None`,
  `balance::fetch` falls back to the top-level field. Either way the
  `start_time`/`end_time` pair is harvested into a `UsageWindow` so the
  dropdown can render `5h window: <start>–<end>` (see
  `en.json`/`ko.json` `header.tokenBadge.windowLabel`).

The defensive parse is the second honesty lever. Because the endpoint is
**not listed in MiniMax's official `llms.txt` docs index**, the field names
and shape are not part of the contract Lumio can lean on hard. A
`serde_json` failure on the response — or an unexpected field rename — is
swallowed at the command boundary and converted to the `estimating`
sentinel. The badge then degrades gracefully rather than freezing on stale
data or erroring out the whole UI.

### 3.2 Secondary path: not implemented (despite what the code comments say)

The doc comment in `src/stores/usage.ts` and the module-level note in
`src-tauri/src/minimax/balance.rs` both describe a "local-estimate
fallback" derived from each response's `usage` block. **That fallback does
not exist in code.** The two comments disagree with the implementation,
and this doc records the implementation as the truth:

- `commands.rs:46-58` returns
  `TokenRemains { remaining_fraction: None, label: "Estimating usage…", live: false }`
  on `balance::fetch` failure. It does not compute a sum.
- No modality module deserializes a `usage` field. `text.rs`'s
  `ChatCompletion` keeps only `choices`; `image.rs`, `video.rs`,
  `speech.rs`, and `music.rs` likewise. The `usage` block on MiniMax
  responses is dropped on the floor.
- The `minimax://token-remains` event name exists as a contract surface
  in `src/lib/tauri.ts` (`onTokenRemainsChanged`) and is referenced by
  `src/stores/usage.ts`'s module-load subscription, but **nothing
  currently emits it from the backend.** A `grep` for `emit` /
  `app.emit` in `src-tauri/src/minimax/` returns matches only in
  `text.rs` and only for the `minimax://text-delta` event.

The fallback in production today is the `Estimating usage…` sentinel —
a transparent acknowledgement that the badge does not know. For
pay-as-you-go keys the badge stays in that state after the first failed
refresh; for Token-Plan keys with intermittent failures it flickers back
to `estimating` until the next successful call. The token comments in
`balance.rs` and `usage.ts` describe a design intent, not current
behavior, and the next maintainer who wires up the local estimate
should update those comments to match the implementation.

## 4. Treat the Token-Plan endpoint defensively

The README of `src-tauri/src/minimax/balance.rs` is worth quoting in full:

> IMPORTANT: This endpoint is corroborated by third-party integrations
> (e.g. OpenClaw) but is NOT listed in MiniMax's official `llms.txt` docs
> index, so its response schema is treated defensively. When the call fails
> (pay-as-you-go key, offline, schema drift), the caller falls back to a
> locally-estimated figure derived from cumulative response `usage`.

That paragraph is the design contract. Three consequences for what the code
actually does today:

1. **Schema is best-effort.** All fields on the response are `Option<…>` or
   have `#[serde(default)]`. A rename, a removal, or a wrap in a new
   envelope is a non-event for the badge — the only visible effect is that
   `live` flips to `false` and the badge reads `Estimating usage…`.
2. **No polling storm.** The endpoint is hit on a refresh (manual button in
   the dropdown, or app startup) and after each generation. There is no
   background poller. The cost of the call is negligible, but pinging a
   non-contracted endpoint at high frequency is not friendly to a server
   that might be unhappy with anonymous callers.
3. **No user-visible claim that the percentage is exact.** The label is
   `"<n>% left"` and the dropdown title switches between `"Token Plan"`
   and `"Estimating usage…"`. There is no progress-ring animation, no
   decimal precision past the integer percent, no claim of which window
   the number is for (the optional window line says `5h window` when
   present, and is otherwise omitted).

> The "locally-estimated figure" mentioned in the third-party corroboration
> paragraph does not yet exist (see §3.2). When it does, the design
> promise — "even on a non-Token-Plan key, the badge has something
> truthful to say" — becomes implementable. Today the promise is a
> placeholder, not a feature.

## 5. Pay-as-you-go: no API, no estimate, no badge

Pay-as-you-go keys are common (the MiniMax sign-up flow puts a balance on
the account by default). For these keys, the hybrid design degrades to a
single observable state: `Estimating usage…`, permanently, after the
first failed `balance::fetch`. Concretely:

- The `live: true` branch is unreachable — the call returns 4xx or a
  non-`usage_percent` payload, and `balance::fetch` resolves to `Err(_)`.
- `commands.rs`'s `match Err` returns
  `TokenRemains { live: false, remaining_fraction: None, … }`.
- The badge renders `Estimating usage…` and stays there. The local-usage
  sum that *would* let the badge show a spent total is not wired up
  (§3.2).
- The dropdown's "Refresh balance" button re-runs the failing call and
  reasserts `estimating`. That is by design: Lumio does not invent a
  number.

A manual-budget entry (a starting balance typed into Settings, with the
local sum subtracted from it) is the obvious v1.1 affordance. It is not
designed yet, let alone built — this doc names it as the next maintainable
step but should not be confused with a feature that exists.

## 6. Command and event contract

The shape of the wire is small and stable; details in
`src/lib/tauri.ts` and `src-tauri/src/minimax/types.rs`.

```ts
interface TokenRemains {
  remainingFraction: number | null;   // [0,1] when known
  label: string;                      // e.g. "76% left" or "Estimating usage…"
  live: boolean;                      // true: live /v1/token_plan/remains
  window?: { start: string; end: string }; // 5h rolling window
}

async function getTokenRemains(): Promise<TokenRemains>;
async function onTokenRemainsChanged(cb: (r: TokenRemains) => void): Promise<UnlistenFn>;
```

Rust side:

```rust
pub struct TokenRemains {
    pub remaining_fraction: Option<f64>,
    pub label: String,
    pub live: bool,
    pub window: Option<UsageWindow>,
}

#[tauri::command]
pub async fn minimax_token_remains(state: State<'_, AppState>)
    -> Result<TokenRemains, MiniMaxError>
```

The event is `minimax://token-remains` and the payload is the same
`TokenRemains`. The webview's `usage.ts` store subscribes once at module
load (`onTokenRemainsChanged(...).catch(...)` — the catch is for the
Tauri-not-yet-ready window at app startup), so a future backend emitter
will be picked up automatically with no webview change. `useUsage().refresh()`
is the manual pull, called by the badge's `useEffect` and the dropdown's
`Refresh balance` menu item.

The state machine in `usage.ts` is intentionally tiny: `hasApiKey` plus
`remains`. Errors during refresh are swallowed (`} catch {}`) so the last
known good value stays in place — the badge degrades to `estimating`
*because the value is null*, not because a thrown error was rendered.

## 7. Cost estimation & project budget (not built)

The user pays per generation on their own key. Video (1080P Hailuo) is the
dominant cost; a 50-shot film can silently exhaust a balance. The capabilities
below close that gap. **None is implemented**; the design is fixed here.

### 7.1 A client-side cost model (no estimate API)

There is **no pre-call cost-estimate endpoint for media** — MiniMax only offers
`/responses-input-tokens` for text. Media pricing is fixed and published
([pay-as-you-go pricing](https://platform.minimax.io/docs/guides/pricing-paygo)):
video per clip by resolution x duration, image per image, music per second/song,
speech per character. Lumio therefore ships a **local pricing table** and
computes a deterministic pre-generation estimate — no API call required.

### 7.2 Pre-generation estimate (planned)

Before firing a batch (one shot, a scene, or the whole film), Lumio shows the
projected cost on the generate confirmation (e.g. "Scene 3: 6 shots x 1080P/6s
~ $X.XX"), gated by the project budget.

### 7.3 Per-project budget cap (planned)

`Project.budget` (`{ limitUsd, spentUsd, hardStop }`) caps spend. Each
completed generation debits `spentUsd` via the per-asset cost ledger
(`Asset.costUsd`, computed from the local model and corroborated by response
`usage` where available). Crossing a soft threshold warns; with `hardStop`,
further generations are blocked until the budget is raised — preventing a
runaway render from draining the account.

### 7.4 Where it plugs in

This composes on existing plumbing: the local-usage summation (§3.2, once
implemented) feeds `spentUsd`; the `minimax://token-remains` emit (once wired)
refreshes the badge; `token-badge.tsx`'s 0.15 ring is the first reactive budget
UI and generalizes into the budget watcher.

## 8. Error-code handling: 1008 and 2056

`src-tauri/src/minimax/error.rs` defines a single `MiniMaxError` enum
serialized as `{ kind, message }`. `BaseResp::ok_or_error()`
(`src-tauri/src/minimax/types.rs`) maps a non-zero `status_code` to
`MiniMaxError::Api { code, message }`, which the webview receives on every
failing command. The two codes that matter for billing are documented in
`docs/03-minimax-api-reference.md#error-codes`:

| Code | Meaning                                  | What the code actually does today                                                                 |
| ---- | ---------------------------------------- | -------------------------------------------------------------------------------------------------- |
| 1008 | insufficient balance (pay-as-you-go)     | Propagates as `MiniMaxError::Api { code: 1008, message }` to the webview. **No special case.** No retry, no toast variant, no proactive re-poll. |
| 2056 | usage limit exceeded (5h Token-Plan window) | Propagates as `MiniMaxError::Api { code: 2056, message }` to the webview. **No special case.** The badge's `window` field — if a prior `balance::fetch` populated it — continues to render as `5h window: HH:MM–HH:MM` in the dropdown (`token-badge.tsx:64-70`); the label is a literal time range, not a "resets at" hint. |

The store does not intercept these codes. There is no Rust-side retry, no
backoff, no proactive re-poll, and no code-specific toast copy anywhere in
the webview. The only reactive UI tied to billing is the badge's
`fraction < 0.15` low-quota style. A 1008 or 2056 surfaces to the user
the same way as 1026 (input sensitive), 1027 (output sensitive), and
every other non-zero `status_code` — through the structured
`MiniMaxError::Api { code, message }` variant and whatever generic
generation-failure UI the calling route renders.

A future refinement: when a 2056 lands, the orchestration layer could
**proactively re-poll** `balance::fetch` and emit a fresh
`minimax://token-remains` with `remainingFraction: 0` and the current
window, so the badge and the toast agree on what just happened. This is
not wired; the design seam (the event name and the badge's `window`
display) is already in place.

## 9. What is and is not implemented

To keep this doc honest about state — the central rule of point (4):

- **Implemented now.** `balance::fetch` with defensive `usage_percent` /
  `usagePercent` parsing and `start_time`/`end_time` window surfacing;
  `minimax_token_remains` command with the `Err → estimating` fallback;
  `TokenRemains` + `UsageWindow` types; `getTokenRemains` and the
  `onTokenRemainsChanged` event contract in `src/lib/tauri.ts`; the
  `useUsage` store; the `TokenBadge` component with the four visual
  states (noKey / estimating / live percent / low-quota at <0.15); the
  `Refresh balance` action.
- **Designed but not built.** Backend emission of `minimax://token-remains`
  from the generation commands; deserializing `usage` from any response;
  accumulating a local spent total; per-call cost toasts; pay-as-you-go
  manual-budget entry in Settings; Settings-side `lowQuotaThreshold` and
  `dailyBudget` fields; 1008/2056-specific toast copy; proactive re-poll
  on 2056; background polling of `/v1/token_plan/remains`. Each of these
  sits on top of plumbing that already exists (the event name, the
  `TokenRemains` shape, the badge's `window` field); this doc describes
  the **seams** so the next maintainer can wire them up without
  re-discovering the contract.

## See also

- [00 — Overview](00-overview.md) — quota awareness called out as a core capability.
- [02 — Integration Boundary](02-integration-boundary.md) — why `minimax_token_remains` is a Rust command, not a webview `fetch`.
- [03 — MiniMax API Reference](03-minimax-api-reference.md) — `Account & Usage` and `Error Codes` sections are the upstream sources for this doc.
- [04 — Data Model](04-data-model.md) — where a future `Project.usageLedger` would live.
- [05 — Movie Pipeline](05-movie-pipeline.md) — every pipeline step is a MiniMax call; this is where `usage` deltas would originate once parsed.
