# 12 — Billing & Usage

> How Lumio shows the director exactly how much budget remains, in the header,
> at all times — and the honest limits of that figure.

The header requirement is non-negotiable: **remaining tokens are always
visible**. The `TokenBadge` component (`src/components/header/token-badge.tsx`)
is mounted in the app shell next to the language and theme controls
(`src/components/app-shell.tsx`), so the figure is one glance away on every
screen. Behind that badge sits a **dual-path** implementation: a live call
to `GET /v1/token_plan/remains` is the primary source, and when that call
fails (or the user is on a non-Token-Plan key), the badge falls back to a
**local estimate** built from the per-project cost ledger. The live figure
and the local estimate are visually distinct on purpose — only the live
call earns the `"<n>% left"` label and the low-quota red ring.

## 1. The two MiniMax billing models

MiniMax offers two ways to buy generation capacity, and Lumio has to work
with either key the user has on file.

| Model                | Key prefix (typical) | Quota shape                                              | Balance source in Lumio |
| -------------------- | -------------------- | -------------------------------------------------------- | ----------------------- |
| **Token Plan** (subscription) | Token Plan / Coding Plan key | Shared quota across modalities (text, image, video, speech, music); enforced via a **5-hour rolling window** and a **weekly window** | `GET /v1/token_plan/remains` → falls back to `/v1/api/openplatform/coding_plan/remains` (live); see §3.1/§4 |
| **Pay-as-you-go**    | Top-up / balance key  | Pre-purchased balance debited per call; no public window  | **Manual balance** entered in Settings + per-generation `costUsd` debits |

The Token-Plan model is what Lumio is tuned for: one quota, any modality,
replenished on a rolling schedule. The 5-hour window governs bursty
generation (so a single user can't burn the whole subscription in one
sitting); the weekly window sets the long-term ceiling. The
`current_interval_remaining_percent` figure on the text-generation lane of
`data.model_remains[]` represents the remainder in the active 5-hour slot —
the figure Lumio pins the badge to when it's available.

Pay-as-you-go has no programmatic balance query. The web console is the
only source of truth, and even that is out of band for a desktop app. Lumio
fills the gap with a **ManualBalance** entry (see §6) and the local ledger
of completed generations (see §3): the starting balance minus accumulated
spend is the best number the app can show, and the badge states so
honestly.

## 2. The header requirement: "remaining tokens always visible"

Three rules drive the design:

1. **Always rendered.** The badge is part of `app-shell.tsx`'s top bar; it is
   not a route-scoped widget. The user never has to navigate to a "usage"
   page to find out whether they can keep generating.
2. **Never blank.** Even when no live figure exists, the badge renders a
   state — `noKey` (a destructive pill linking to Settings), `estimating`
   (neutral, while the live call is in flight or has failed), or
   `~$${n.nn} spent` (the local ledger estimate). A missing badge is a bug,
   not a state.
3. **Honest about provenance.** A live Token-Plan value is shown as live;
   a missing live value with positive local spend is shown as
   `~$${ledgerSpentUsd.toFixed(2)} spent`; a missing live value with no
   spend yet is shown as `Estimating usage…`. They look different on
   purpose (`src/components/header/token-badge.tsx`), and they never
   pretend to be the same thing.

The visual states, as implemented in `token-badge.tsx` and `stores/usage.ts`:

| State            | Trigger                                                    | Render                                       |
| ---------------- | ---------------------------------------------------------- | -------------------------------------------- |
| `noKey`          | `hasApiKey === false`                                      | `TriangleAlert` icon + `"No API key"`; click → Settings |
| `estimating`     | Key present, `remainingFraction === null`, `ledgerSpentUsd === 0` | `Coins` icon + `"Estimating usage…"`; neutral border |
| Local estimate   | Key present, `remainingFraction === null`, `ledgerSpentUsd > 0` | `Coins` icon + `` `~$${ledgerSpentUsd.toFixed(2)} spent` ``; neutral border |
| Live percent     | `live === true` and fraction known                         | `Coins` icon + `"<n>% left"`; neutral border |
| Low-quota        | `live === true` and `remainingFraction < 0.15`             | Same as above, but `border-destructive text-destructive` (red ring) |
| Dropdown         | Click on the trigger                                       | `Token Plan` / `Estimating usage…` title, optional `5h window: start–end` line, `Refresh balance` + `Open settings` items |

The 15% threshold is the only reactive billing UI in the app. The threshold
lives in `token-badge.tsx` (`isLow = fraction < 0.15`); it is the
"stop and consider" prompt before the user kicks off a Hailuo 10-second
shot that will burn through the rest of the window. The threshold applies
to live percentages only — the local estimate is a spent total, not a
remaining fraction, so it has no equivalent red ring.

## 3. The dual path: live call + local ledger estimate

The badge is driven by the `useUsage` Zustand store
(`src/stores/usage.ts`), which composes two independent sources:

- A **live `TokenRemains`** pushed by the backend every time the user clicks
  Refresh, on app startup, and after every successful generation
  (`emit_remains` in `src-tauri/src/commands.rs`).
- A **local `ledgerSpentUsd`** accumulated from `minimax://usage-recorded`
  events, one per generation recorded by `project::ledger::record`.

The two are independent accumulators. The live figure is the badge's
primary value when it's present (`live === true`); when the live call
fails or the user has no Token Plan, the badge falls back to the local
spend.

```mermaid
flowchart TD
  UI[Header renders TokenBadge] -->|on mount + Refresh click| CMD["minimax_token_remains (Rust)"]
  CMD -->|require_key| KEY{key in secrets.toml?}
  KEY -- no --> NK[set hasApiKey=false<br/>badge: noKey]
  KEY -- yes --> FETCH["balance::fetch<br/>token_plan → coding_plan<br/>global → china host"]
  FETCH -->|success, defensive parse| LIVE[TokenRemains { live:true, fraction, window, label }]
  FETCH -->|all fallbacks exhausted:<br/>offline, schema drift,<br/>4xx/5xx on every path| EST[TokenRemains { live:false, fraction:null, label:'Estimating usage…' }]
  LIVE --> RET[returned to webview<br/>Zustand store updated]
  EST --> RET
  RET --> BADGE[Badge picks live vs estimating branch]

  GEN["generation success<br/>(image, video, speech, music)"] --> REC["ledger::record → append UsageEntry<br/>emit minimax://usage-recorded"]
  REC --> PUSH["store.addLedgerEntry()<br/>ledgerSpentUsd += entry.costUsd"]
  PUSH --> BADGE
```

The two paths are wired together at exactly one point: the badge
component. `useUsage().remains` is the live result (or the `estimating`
sentinel); `useUsage().ledgerSpentUsd` is the running local total. The
component picks which to render based on the table in §2. There is no
server-side aggregation that combines them — that combination would
require a quota-to-currency mapping the app doesn't have.

### 3.1 Live: Token Plan + Coding Plan remains

`src-tauri/src/minimax/balance.rs` makes the call. The strategy mirrors
[CodexBar's MiniMax fetcher](https://github.com/steipete/CodexBar/blob/main/Sources/CodexBarCore/Providers/MiniMax/MiniMaxUsageFetcher.swift),
which is the most thoroughly reverse-engineered reference for these
undocumented endpoints:

1. **Endpoint fallback.** Try `GET /v1/token_plan/remains` first; on
   401/403/404/405/network/parse failure, fall back to the legacy
   `GET /v1/api/openplatform/coding_plan/remains`. Both return the same
   `{ base_resp, data: { model_remains } }` envelope, so one parser covers
   both. The token-plan endpoint is corroborated by third-party tools but is
   **not in MiniMax's official `llms.txt` docs index**; the coding-plan
   fallback is what makes the badge survive its occasional absence.
2. **Region retry.** If the configured host (`api.minimax.io` by default)
   rejects the key with 401/403, retry the whole chain against the China
   mainland host `api.minimaxi.com` — a China-issued key is rejected by the
   global host.

The response is wrapped, and the deserializer is deliberately permissive:

```rust
#[derive(Debug, Deserialize)]
struct Envelope {
    #[serde(default)] base_resp: Option<BaseResp>,
    #[serde(default)] data: Option<Data>,
}
// data.model_remains[i]:
struct ModelRemain {
    model_name: Option<String>,
    current_interval_total_count: Option<i64>,   // the LIMIT
    current_interval_usage_count: Option<i64>,   // REMAINING (despite the name)
    current_interval_remaining_percent: Option<f64>,  // 0–100 REMAINING
    start_time: Option<i64>,                     // epoch s (or ms > 1e12)
    end_time: Option<i64>,
    // …
}
```

Four things to call out — the first two matter for honesty:

- **`current_interval_remaining_percent` is REMAINING, not consumed.** The
  counts are named counter-intuitively too: `current_interval_usage_count`
  is the **remaining** prompt count and `current_interval_total_count` is the
  limit. `balance::fetch` maps the percent to a fraction of quota left
  (`(p / 100.0).clamp(0.0, 1.0)`) — the value the badge's `"<n>% left"` i18n
  key interpolates. **Inverting this — treating it as a consumed percentage —
  would make the badge lie in the most dangerous direction: showing 80% left
  when 80% is gone.** That is the single most important non-obvious rule in
  this doc.
- **The text-generation lane is preferred.** `model_remains` carries one
  entry per model; the badge reports the `general` / `minimax-m*` / `m2.*`
  lane (the chat window), falling back to the first entry. That lane's
  `start_time`/`end_time` are converted from epoch to RFC 3339 and harvested
  into a `UsageWindow` so the dropdown can render `5h window: <start>–<end>`
  (see `en.json`/`ko.json` `header.tokenBadge.windowLabel`). The epoch→ISO
  conversion matters: `new Date("1699999800")` is `Invalid Date`, so the
  Rust side must emit RFC 3339 (`"2023-11-15T05:30:00+00:00"`).
- **Count-ratio fallback.** When `current_interval_remaining_percent` is
  absent but both counts are present, the fraction is derived from
  `usage_count / total_count` (remaining / limit) — still remaining, not
  consumed.
- **Defensive parse.** All envelope fields are `Option<…>` with loose numeric
  deserializers (int / float / numeric-string all accepted, bad values
  collapse to `None`). A `serde_json` failure or an unexpected field rename is
  swallowed at the command boundary and converted to the `estimating`
  sentinel, so the badge degrades gracefully to the local-estimate branch
  rather than freezing on stale data or erroring out the whole UI.

### 3.2 Local estimate: per-project cost ledger

Every successful generation goes through `project::ledger::record`
(`src-tauri/src/project/ledger.rs`), which appends a `UsageEntry` to
`<project>/ledger.json` and emits the entry on `minimax://usage-recorded`.
The webview's `useUsage` store subscribes once at module load and
increments `ledgerSpentUsd` from each event. The token-badge component
reads `ledgerSpentUsd` and renders `` `~$${ledgerSpentUsd.toFixed(2)} spent` ``
when the live figure is absent but spend has been recorded.

A `UsageEntry` carries the immutable facts of one debit:

```rust
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageEntry {
    pub id: String,
    pub kind: AssetKind,
    pub cost_usd: f64,
    #[serde(default = "default_budget_currency")]
    pub currency: BudgetCurrency,
    #[serde(default)]
    pub model: String,
    pub occurred_at: String,
    pub label: String,
}
```

Three properties keep the local estimate honest:

1. **Cost is computed locally, before the call.** Each generation path
   calls `pricing::cost_for(kind, units, currency, render_resolution)`
   (`src-tauri/src/project/pricing.rs`) to produce the `MediaCost { usd,
   currency }`, then passes the USD figure into `ledger::record`. The
   entry is recorded against the published rate card, not against a
   server-reported `usage` field (see §7 for why MiniMax doesn't expose
   one for media).
2. **Currency is single-tracked.** Entries currently write `USD`; the
   `addLedgerEntry` reducer in `stores/usage.ts` ignores non-USD entries
   for the badge aggregate (`if (entry.currency !== "USD") return`). A
   future non-USD entry would still appear in the Settings ledger list
   but would not skew the header estimate.
3. **Events, not polling.** The `minimax://usage-recorded` event is the
   only mechanism that updates the badge's running total. The Settings
   ledger list is loaded once on mount via `ledgerGet(projectId)` and
   refreshed manually; the badge does not poll.

`emit_remains` (`src-tauri/src/commands.rs`) is the backend's other live
push. It runs after every successful generation and refreshes the
`TokenRemains` value the badge holds — so when the user has a Token Plan
key, the badge updates automatically without a manual click. When the
endpoint fails, the same `emit_remains` call leaves the previous value
in place (or the `estimating` sentinel) and the local-estimate branch
takes over from there.

### 3.3 Reading the ledger back

The Settings page (`src/routes/settings.tsx`) loads the full ledger via
`ledgerGet(current.id)` on project open and renders the **last 100**
entries with timestamps, kind, model, and a `costUsd.toFixed(3)` figure.
The card shows a running total (`ledgerTotal = ledger.reduce(...,
e.costUsd, 0)`) so the user can see the same number the badge is showing
and reconcile it against the MiniMax console at their leisure.

## 4. Treat the Token-Plan endpoint defensively

The header of `src-tauri/src/minimax/balance.rs` sets the contract:

> These endpoints are corroborated by third-party tools (CodexBar is the
> primary reference) but are NOT in MiniMax's official `llms.txt` docs index,
> so the response schema is treated defensively. `fetch` tries the Token Plan
> endpoint, falls back to the Coding Plan endpoint, then retries against the
> China host on an auth rejection; only after all of that fails does the
> command boundary substitute the locally-estimated figure (§3.2).

That paragraph is the design contract. Three consequences for what the code
actually does today:

1. **Schema is best-effort, with layered fallback.** All envelope fields are
   `Option<…>` with loose numeric deserializers. On any non-success status,
   parse failure, or auth rejection, `fetch` tries the alternate endpoint
   and then the China host before giving up — so a rename, a removal, a wrap
   in a new envelope, or the token-plan endpoint going 404 is a non-event
   for the badge. Only when every path fails does `live` flip to `false` and
   the badge fall back to the local-estimate branch (or `Estimating usage…`
   if no spend has been recorded yet).
2. **No polling storm.** The endpoint is hit on a refresh (manual button in
   the dropdown, or app startup) and after each generation via
   `emit_remains`. There is no background poller. The cost of the call is
   negligible, but pinging a non-contracted endpoint at high frequency is
   not friendly to a server that might be unhappy with anonymous callers.
3. **No user-visible claim that the percentage is exact.** The label is
   `"<n>% left"` and the dropdown title switches between `"Token Plan"`
   and `"Estimating usage…"`. There is no progress-ring animation, no
   decimal precision past the integer percent, no claim of which window
   the number is for (the optional window line says `5h window` when
   present, and is otherwise omitted). The local estimate is shown with a
   leading `~` and the word `spent` so the user never reads it as a live
   percentage.

> The "locally-estimated figure" referenced in the third-party corroboration
> paragraph is the per-project cost ledger (§3.2). It does not depend on
> parsing MiniMax's response `usage` block — the cost comes from the
> published rate card applied locally before the call — so the local
> estimate is available even for keys that never had a Token Plan window
> to begin with.

## 5. Pay-as-you-go: manual balance + ledger

Pay-as-you-go keys are common (the MiniMax sign-up flow puts a balance on
the account by default). For these keys, the live `live: true` branch is
unreachable — `balance::fetch` returns 4xx or an envelope without a
payload and resolves to `Err(_)`, which the command converts to
`TokenRemains { live: false, remaining_fraction: None, … }`. The local
estimate (§3.2) is what makes the badge honest for these users.

Concretely:

- **`ManualBalance`** (`src-tauri/src/project/budget.rs`,
  `{ startingBalanceUsd: f64, currency: BudgetCurrency }`) is the
  pay-as-you-go starting point. It is read+written via
  `manualBalanceGet` / `manualBalanceSet` from the Settings page and
  persisted at `$APPDATA/lumio/starting-balance.json`. A
  `Default` of `startingBalanceUsd: 0.0, currency: USD` is returned
  when the file is absent or empty.
- **The per-project ledger** accumulates spend against that starting
  balance. After a successful generation, `ledger::record` appends a
  `UsageEntry` and emits it on `minimax://usage-recorded`. The header
  badge renders `~$${ledgerSpentUsd.toFixed(2)} spent`; the Settings
  ledger list shows every entry with a timestamp, kind, and model.
- **Currency is currently USD-only for the badge.** The
  `addLedgerEntry` reducer drops non-USD entries from the aggregate. The
  `ManualBalance.currency` field is still recorded so a future revision
  can convert at the FX rates in §7.

A pay-as-you-go user who enters a starting balance in Settings will see
two figures: the local ledger total (the cost of generations Lumio has
made on their behalf) and the unchanged live `Estimating usage…` label
(no Token Plan call to make). They subtract the two mentally against the
MiniMax console; the app does not claim to know the remaining balance.

## 6. ProjectBudget: spend cap with optional hard stop

The `ProjectBudget` struct (`src-tauri/src/project/model.rs`) lives on
each `Project` and is read+written via the `budgetGet` / `budgetSet`
Tauri commands. The Settings page renders it as a card with a limit
input, a currency selector, and a hard-stop checkbox.

```rust
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectBudget {
    pub limit_usd: f64,
    pub spent_usd: f64,
    pub hard_stop: bool,
    #[serde(default = "default_budget_currency")]
    pub currency: BudgetCurrency,
}
```

The flow:

1. **`read_budget`** opens the project, returns the stored `ProjectBudget`,
   or a default of `{ limitUsd: 0, spentUsd: 0, hardStop: false, currency:
   USD }` when the project has none yet.
2. **`write_budget`** preserves the existing `spentUsd` from either the
   previous budget or a recomputed sum over the ledger (USD entries
   only). The limit, hard-stop flag, and currency are taken from the
   Settings form.
3. **`debit`** (`project::budget::debit`) is called by the generation
   pipeline (currently the video orchestrator at
   `src-tauri/src/project/orchestrator.rs`) with a `costUsd`. When
   `hardStop` is set and `limitUsd > 0`, debits that would push
   `spentUsd` past `limitUsd` are rejected — the generation refuses to
   run rather than draining the account. With `hardStop` off, the cap is
   advisory; the user sees `spent: X / limit: Y` in Settings and the
   badge keeps accumulating.
4. **Settings** displays `budget.spentUsd.toFixed(2)` and
   `budget.limitUsd.toFixed(2)` under the form so the user sees the
   current vs. limit ratio without leaving the page.

`ProjectBudget` is project-scoped — each project has its own limit,
hard-stop toggle, and accumulated spend. Switching projects in the
project switcher resets the budget card to the new project's budget.

## 7. Pricing table

MiniMax exposes no pre-call cost estimate for media; the published
pay-as-you-go rate card is the only authoritative source. Lumio ships
that rate card as a local table in `src-tauri/src/project/pricing.rs`
and computes a deterministic `MediaCost { usd, currency }` before each
generation — no API call required. The table is the single source of
truth for both the pre-generation cost shown in confirmations and the
`costUsd` debited to the ledger.

Per-unit USD rates (`pricing.rs`):

| Kind              | Unit                   | USD / unit |
| ----------------- | ---------------------- | ---------- |
| `Video` (Hailuo)  | per clip, ≤ 6 s        | $0.60      |
| `Video` (Hailuo)  | per clip, > 6 s        | $1.00      |
| `Image` (`image-01`) | per image            | $0.035     |
| `AudioSpeech` (`speech-2.8-hd`) | per 1,000 characters | $0.10 |
| `AudioMusic` (`music-2.6`) | per 30 seconds       | $0.50      |
| `Sfx`             | per unit               | $0.10      |

Resolution multipliers on `Video`:

| `RenderResolution` | Multiplier on the base clip price |
| ------------------ | ---------------------------------- |
| `720p`             | × 1                                |
| `1080p`            | × 2                                |
| `4k`               | × 4                                |

`cost_for(kind, units, currency, render_resolution)` returns a `MediaCost`
in the requested currency. Internally it always works in USD; the
conversion factors are hardcoded constants in the same module:

```rust
const USD_TO_EUR: f64 = 0.92;
const USD_TO_JPY: f64 = 156.0;
```

There is no live FX feed. The numbers are stable enough for a director to
plan against; users who need exact conversion can change the constants
and rebuild, or read the USD figure directly (every `MediaCost` carries
`usd: f64` alongside the converted figure).

The pricing table is consumed in two places:

- **Pre-generation confirmation.** The generate dialog shows the
  per-asset cost (e.g. `Scene 3: 6 shots × 1080P/6s ≈ $X.XX`) and, when
  the project has a `ProjectBudget`, the projected running total against
  `limitUsd`.
- **`ledger::record` debits.** Every successful generation writes the
  pre-call `costUsd` into a `UsageEntry` and emits it on
  `minimax://usage-recorded`. The badge and the Settings ledger read
  back exactly this number.

## 8. `minimax_active_host`: the CN toggle

The API base URL is a global env var: `LUMIO_MINIMAX_HOST`. It is read
by `minimax::client::api_base()` and applied to every MiniMax HTTP call
(image, video, speech, music, files, balance):

```rust
pub fn api_base() -> String {
    std::env::var("LUMIO_MINIMAX_HOST").unwrap_or_else(|_| "https://api.minimax.io".into())
}
```

The Tauri command `minimax_active_host` (`src-tauri/src/commands.rs`)
exposes the resolved URL to the webview:

```rust
#[tauri::command]
pub fn minimax_active_host() -> String {
    crate::minimax::client::api_base()
}
```

The Settings page reads it once on mount via `minimaxActiveHost()`
(`src/lib/project.ts`) and renders it in a card with the title "Active
host", an env-var hint, and the resolved URL in a `<code>` block. There
is no in-app toggle — switching hosts means restarting the app with a
different `LUMIO_MINIMAX_HOST` set (typically `https://api.minimaxi.com`
for China deployments).

## 9. Command and event contract

The shape of the wire is small and stable; details in
`src/lib/tauri.ts`, `src/lib/project.ts`, and
`src-tauri/src/minimax/types.rs`.

```ts
interface TokenRemains {
  remainingFraction: number | null;   // [0,1] when known
  label: string;                      // e.g. "76% left" or "Estimating usage…"
  live: boolean;                      // true: live /v1/token_plan/remains
  window?: { start: string; end: string }; // 5h rolling window
}

interface UsageEntry {
  id: string;
  kind: AssetKind;
  costUsd: number;
  currency: BudgetCurrency;
  model: string;
  occurredAt: string;
  label: string;
}

interface ProjectBudget {
  limitUsd: number;
  spentUsd: number;
  hardStop: boolean;
  currency: BudgetCurrency;
}

interface ManualBalance {
  startingBalanceUsd: number;
  currency: BudgetCurrency;
}

async function getTokenRemains(): Promise<TokenRemains>;
async function onTokenRemainsChanged(cb: (r: TokenRemains) => void): Promise<UnlistenFn>;
async function onUsageRecorded(cb: (e: UsageEntry) => void): Promise<UnlistenFn>;

async function budgetGet(projectId: string): Promise<ProjectBudget>;
async function budgetSet(req: BudgetSetRequest): Promise<ProjectBudget>;
async function ledgerGet(projectId: string): Promise<UsageEntry[]>;
async function manualBalanceGet(): Promise<ManualBalance>;
async function manualBalanceSet(startingBalanceUsd: number, currency: BudgetCurrency): Promise<ManualBalance>;
async function minimaxActiveHost(): Promise<string>;
```

Rust side:

```rust
pub struct TokenRemains {
    pub remaining_fraction: Option<f64>,
    pub label: String,
    pub live: bool,
    pub window: Option<UsageWindow>,
}

pub struct UsageEntry { pub id: String, pub kind: AssetKind, pub cost_usd: f64, pub currency: BudgetCurrency, pub model: String, pub occurred_at: String, pub label: String }
pub struct ProjectBudget { pub limit_usd: f64, pub spent_usd: f64, pub hard_stop: bool, pub currency: BudgetCurrency }
pub struct ManualBalance { pub starting_balance_usd: f64, pub currency: BudgetCurrency }

#[tauri::command] pub async fn minimax_token_remains(state) -> Result<TokenRemains, MiniMaxError>
#[tauri::command] pub fn budget_get(project_id, app) -> Result<ProjectBudget, ProjectError>
#[tauri::command] pub fn budget_set(project_id, limit_usd, hard_stop, currency, app) -> Result<ProjectBudget, ProjectError>
#[tauri::command] pub fn ledger_get(project_id, app) -> Result<Vec<UsageEntry>, ProjectError>
#[tauri::command] pub fn manual_balance_get(app) -> Result<ManualBalance, ProjectError>
#[tauri::command] pub fn manual_balance_set(starting_balance_usd, currency, app) -> Result<ManualBalance, ProjectError>
#[tauri::command] pub fn minimax_active_host() -> String
```

Two events on the bus:

- `minimax://token-remains` — payload is a `TokenRemains`. Emitted by
  `emit_remains` after every successful generation and on demand.
- `minimax://usage-recorded` — payload is a `UsageEntry`. Emitted by
  `ledger::record` for every recorded generation. The webview's
  `usage.ts` store subscribes once at module load and increments
  `ledgerSpentUsd` from each event.

The state machine in `usage.ts` is intentionally tiny: `hasApiKey`,
`remains`, `ledgerSpentUsd`, plus actions `refresh`, `markNoKey`,
`addLedgerEntry`, `resetLedger`. Errors during refresh are swallowed
(`} catch {}`) so the last known good value stays in place — the badge
degrades to `Estimating usage…` *because the value is null*, not because
a thrown error was rendered.

## 10. Error-code handling: 1008 and 2056

`src-tauri/src/minimax/error.rs` defines a single `MiniMaxError` enum
serialized as `{ kind, message }`. `BaseResp::ok_or_error()`
(`src-tauri/src/minimax/types.rs`) maps a non-zero `status_code` to
`MiniMaxError::Api { code, message }`, which the webview receives on every
failing command. The two codes that matter for billing are documented in
`docs/03-minimax-api-reference.md#error-codes`:

| Code | Meaning                                  | What the code actually does today                                                                 |
| ---- | ---------------------------------------- | -------------------------------------------------------------------------------------------------- |
| 1008 | insufficient balance (pay-as-you-go)     | Propagates as `MiniMaxError::Api { code: 1008, message }` to the webview. **No special case.** No retry, no toast variant, no proactive re-poll. The local ledger entry was already recorded against the pre-call cost estimate; the user reconciles against the MiniMax console. |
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
window, so the badge and the toast agree on what just happened. The
event name and the badge's `window` display are already in place; only
the proactive re-poll is missing.

## 11. What is and is not implemented

To keep this doc honest about state:

- **Implemented now.** `balance::fetch` with the Token Plan → Coding Plan
  endpoint fallback + global→China region retry, defensive
  `data.model_remains[]` / `current_interval_remaining_percent` parsing and
  epoch→RFC 3339 window surfacing;
  `minimax_token_remains` command with the `Err → estimating` fallback;
  `TokenRemains` + `UsageWindow` types; `getTokenRemains` and the
  `onTokenRemainsChanged` event contract; `emit_remains` pushing a fresh
  `TokenRemains` after every successful generation; `minimax://usage-recorded`
  emit from `ledger::record` after every recorded generation;
  `useUsage` store with the dual `remains` + `ledgerSpentUsd` state;
  the `TokenBadge` component with the five visual states (noKey /
  estimating / local-estimate / live percent / low-quota at <0.15); the
  `Refresh balance` action; `ProjectBudget` with `limitUsd`, `spentUsd`,
  `hardStop`, `currency`, hard-stop guard in `budget::debit`;
  `ManualBalance` for pay-as-you-go starting balance; `pricing::cost_for`
  with USD table and USD→EUR/JPY conversion; `minimax_active_host`
  surfacing the `LUMIO_MINIMAX_HOST`-resolved base URL; the Settings
  page binding all of the above (`budgetGet` / `budgetSet` /
  `ledgerGet` / `manualBalanceGet` / `manualBalanceSet` /
  `minimaxActiveHost`).
- **Designed but not built.** Background polling of
  `/v1/token_plan/remains`; non-USD aggregation in the badge's
  `ledgerSpentUsd` (the reducer drops non-USD entries today); live FX
  rates for `USD_TO_EUR` / `USD_TO_JPY` (they are hardcoded constants);
  1008/2056-specific toast copy; proactive re-poll on 2056; per-call cost
  toasts inside the generation dialog (the pre-call confirmation is
  shipped but no toast is shown at completion). Each of these sits on
  top of plumbing that already exists (the event names, the badge's
  `window` field, the `addLedgerEntry` reducer); this doc describes the
  **seams** so the next maintainer can wire them up without
  re-discovering the contract.

## See also

- [00 — Overview](00-overview.md) — quota awareness called out as a core capability.
- [02 — Integration Boundary](02-integration-boundary.md) — why `minimax_token_remains` is a Rust command, not a webview `fetch`.
- [03 — MiniMax API Reference](03-minimax-api-reference.md) — `Account & Usage` and `Error Codes` sections are the upstream sources for this doc.
- [04 — Data Model](04-data-model.md) — `Project.budget`, `Project.usageLedger`, and `UsageEntry` schema live here.
- [05 — Movie Pipeline](05-movie-pipeline.md) — every pipeline step is a MiniMax call; this is where ledger debits originate.