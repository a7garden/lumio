# 20 — Synopsis-First Workflow

> Fixes the visible label collision (`scenario` the seed vs `screenplay`
> the output both rendering as "시나리오") and restructures the Screenplay
> page into a single state-machine view where *writing the synopsis* and
> *generating the screenplay* are the same gesture. **Code symbols and the
> on-disk `scenario.md` file are deliberately left unchanged** — the user
> never sees them, and renaming them carries real migration/VCS cost for
> zero user value. The expansion pipeline (doc 19) is untouched.

## Why

Two problems hide the core workflow from the user.

1. **Label collision, not a code-symbol problem.** English distinguishes
   `scenario` (the seed the human writes) from `screenplay` (the structured
   tree M3 produces). Korean does not: `ko.json` renders **both** as
   "시나리오" — `nav.screenplay`, `project.form.scenario`,
   `screenplay.scenarioTitle`. The thing the human writes is a **synopsis**,
   not an "outline" or a "scenario". This is purely a UI-string defect; the
   internal field name is irrelevant to the user.

2. **Split flow.** The seed is entered in the *New Project* dialog
   (`src/components/new-project-dialog.tsx:118`), but the expansion action
   lives on a *different* screen — the Screenplay page's side button
   (`src/routes/screenplay.tsx:88`). "Write → Generate → agent fills the
   rest" is split across two surfaces, so neither reads as the primary
   action. The dialog also makes the synopsis mandatory, leaving no way to
   create an empty project and draft the synopsis in context.

The "agent fills everything" path already exists. `useExpand.start`
(`src/stores/expand.ts:152`) runs the full
`outline → characters → acts → music` pipeline (doc 19) and survives
navigation. This doc does **not** touch that pipeline.

## Decisions

1. **Fix the labels, keep the symbols.** Change i18n string values **and**
   keys (`scenario*` → `synopsis*`) so the seed reads "Synopsis / 시놉시스"
   and the nav step reads "Screenplay / 각본". i18n keys are in-repo only —
   no disk, no migration, no VCS impact — so renaming them keeps the code
   honest at trivial cost. The `Project.scenario` field, the Rust `scenario`
   field, and the `scenario.md` partial file **stay as-is**; a code comment
   documents that the symbol denotes the synopsis seed.
2. **Screenplay page is the entry point.** The page becomes a state
   machine. Writing the synopsis and pressing **Generate screenplay** are
   one gesture on one screen. The New Project dialog drops the mandatory
   synopsis (becomes optional prefill) and only collects metadata.

### Why not rename the field/file too

Considered and rejected. Renaming `Project.scenario` / `scenario.md` would:
require a disk migration with dual-read for every legacy project; break the
filename the VCS savepoint layer (`src-tauri/src/project/vcs.rs:184`)
tracks across history; force a coordinated Rust+TS contract change
(AGENTS.md "Types are the contract"). Every one of those costs is invisible
to the user, who only ever sees the i18n label. Label-only achieves the
actual goal with zero migration risk.

## Glossary

| Code symbol (unchanged) | UI label (EN) | UI label (KO) | Meaning |
|---|---|---|---|
| `Project.scenario` | Synopsis | 시놉시스 | Free-text story the human writes. The seed. |
| `Project.screenplay` | Screenplay | 각본 | Structured `acts → scenes → shots` tree M3 produces. |
| `Project.outline` | Outline | 아웃라인 | Intermediate: premise + character roster + act skeletons. |
| — | ~~scenario~~ / ~~시나리오 개요~~ | — | Retired as a label. The `scenario` *symbol* stays. |

`nav.screenplay` → "Screenplay" / "각본" (the step shows the structured
output, not the seed).

## Screenplay page: state machine

The page derives a single `view` state from project + expand-store data
and renders one layout per state. No more parallel "synopsis card" +
"expand button" + "empty placeholder" sitting at the same depth.

```mermaid
stateDiagram-v2
    [*] --> EMPTY
    [*] --> DRAFT: created with prefilled synopsis
    EMPTY --> DRAFT: user types synopsis
    DRAFT --> EXPANDING: Generate screenplay (explicit press)
    EXPANDING --> READY: all 4 stages done
    EXPANDING --> PARTIAL: ≥1 stage failed
    READY --> EXPANDING: Regenerate / change length
    PARTIAL --> EXPANDING: Resume
    READY --> READY: edit synopsis (screenplay kept)
```

| State | When (artifact-first) | Main area | Synopsis |
|---|---|---|---|
| `EMPTY` | `!synopsis && !screenplay.acts` | hero: "Write the synopsis for this film" + large `Textarea` + `Generate screenplay` (disabled while empty) | inline, primary |
| `DRAFT` | `synopsis && !screenplay.acts && !expanding` | synopsis card + length select (short / feature) + `Generate screenplay` primary CTA | inline, primary |
| `EXPANDING` | `phase ∈ {outline, characters, acts, music}` (session-only) | pipeline progress card (the 4 stages, live draft) | collapsed |
| `READY` | `screenplay.acts.length > 0 && !expanding` | structured tree (`ActSection` per act) | collapsed summary card, editable on expand |
| `PARTIAL` | `phase === done && anyStageFailed` (session-only) | failed-stage callout + `Resume` / `Start over` | collapsed |

Invariant: **expansion is never auto-triggered.** The only way into
`EXPANDING` is an explicit **Generate screenplay** press — this is the
hard requirement from the brief ("생성 버튼 필수"). A dialog-prefilled
synopsis lands the project in `DRAFT`, not `EXPANDING`; the user still
presses Generate. The synopsis editor and the Generate CTA are always in
the same view until a screenplay exists, and the CTA is the only primary
action in `EMPTY` / `DRAFT`.

**Artifact-first derivation.** `useExpand` (`src/stores/expand.ts`) is a
plain Zustand store — no `persist` middleware, no session hydration —
so `phase` resets to `"idle"` on every app start. Therefore `phase`
**gates only `EXPANDING` and (best-effort) `PARTIAL` for the current
session.** `READY` must be derived from the persistent artifact
`screenplay.acts.length > 0`; otherwise opening a project that already
has a screenplay on a fresh session would land in no state. The
`ExpandProgressCard` (`screenplay.tsx:102`) becomes the `EXPANDING`
main area instead of a secondary card.

## New Project dialog

`src/components/new-project-dialog.tsx`:

- Synopsis becomes **optional**. Remove the `scenarioRequired` guard
  (`:76-78`). Keep the field as a prefill: if filled, the new project
  opens straight to `DRAFT`; if empty, it opens to `EMPTY`.
- Point the label at the renamed i18n keys (`project.form.synopsis*`).
- Dialog stays metadata-only in spirit (name, locale, aspect ratio,
  visual style). Synopsis prefill is a convenience, not the act of
  creation.

## Sidebar pipeline status

`src/components/app-shell.tsx` `PIPELINE` is a flat link list today. Add
per-step completion state so the sidebar answers "how far along is this
project" at a glance:

- A step is **done** when its artifact is non-empty (screenplay has acts;
  shots exist; timeline has clips; etc.).
- Steps past the furthest progress render muted/disabled (still clickable
  — `NoProject`-style empty states inside each route are the hard guard).
- `screenplay` step shows a live spinner while `useExpand.phase` is
  mid-pipeline.

## Label plan (i18n only — no schema, no disk change)

String values **and** keys change. Keys are in-repo only, so this is safe.

**Key renames** (both `en.json` and `ko.json`):
- `project.form.scenario` → `project.form.synopsis`
- `project.form.scenarioPlaceholder` → `project.form.synopsisPlaceholder`
- `project.noScenario` → `project.noSynopsis`
- `screenplay.scenarioTitle` → `screenplay.synopsisTitle`
- `screenplay.scenarioDescription` → `screenplay.synopsisDescription`
- `screenplay.scenarioPlaceholder` → `screenplay.synopsisPlaceholder`

**Value fixes** (KO is where the collision bites):
- Seed label: "Synopsis" / "시놉시스" (was "Scenario" / "시나리오").
- `nav.screenplay`: "Screenplay" / **"각본"** (ko was "시나리오").
- `screenplay.subtitle`: "Synopsis → structured screenplay via MiniMax-M3."
- Empty / required strings retitled to "synopsis".

**Callsites** updating the key names (purely `t("…")` arg swaps; field
access stays `project.scenario`):
- `src/components/new-project-dialog.tsx` (`:77`, `:118`, `:120`, `:123`).
- `src/routes/screenplay.tsx` (`:93`, `:94`).
- `src/routes/{dashboard,projects}.tsx` (`project.noScenario` →
  `project.noSynopsis`).

**Optional prose tweak (no schema change):** the LLM prompt builders in
`src/lib/screenplay.ts` (`:161`, `:328`) emit `scenario: ${p.scenario}`.
Switching the prose token to `synopsis:` sharpens the model's mental model
at zero cost — the field symbol stays `scenario`. Include if convenient.

## What stays the same

- **`Project.scenario` (TS) and `scenario: String` (Rust) field names.**
  Documented in a comment as "the synopsis seed". Not renamed.
- **`scenario.md` partial file** and `SCENARIO_FILE` constant. The VCS
  savepoint layer and all on-disk projects are untouched.
- `useExpand` pipeline orchestration (`expand.ts:152-439`): stage order,
  resume logic, job registration, partial writes.
- `expandOutline` / `expandCharacter` / `expandAct` / `expandMusicBrief`
  (`screenplay.ts`): untouched.
- `regenerateAct` / `regenerateScene` / `regenerateShot`: untouched.
- `minimax://*` events, the `jobs/` catalog (doc 18), savepoints.
- `lookDev`, `timeline`, `voices`, `music`, `manifest` partials and schemas.

## Implementation checklist

Labels (zero migration risk):
- [ ] i18n: rename `scenario*` keys → `synopsis*` and fix values in
      `en.json` + `ko.json`; `nav.screenplay` ko → "각본".
- [ ] Update `t("…")` callsites in dialog + screenplay + dashboard +
      projects routes.
- [ ] (optional) prompt prose `scenario:` → `synopsis:` in
      `src/lib/screenplay.ts`.

UX:
- [ ] Screenplay page state machine (`EMPTY/DRAFT/EXPANDING/READY/PARTIAL`).
- [ ] `ExpandProgressCard` promoted to `EXPANDING` main area.
- [ ] New Project dialog: synopsis optional.
- [ ] Sidebar per-step completion state.

Verify:
- [ ] `bun run typecheck`, `bun run build` (no Rust change expected; run
      `cargo check` only if prose tweak lands).
- [ ] `bun run tauri:dev` smoke: new empty project → `EMPTY` → type
      synopsis → `DRAFT` → generate → `EXPANDING` → `READY`; existing
      project with `scenario.md` loads unchanged.
