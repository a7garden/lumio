# 17 — Versioning & Asset Store

> **Rule: a Lumio film is a versioned document tree.** Text and structure live
> in git (via `git2` / libgit2); generated binaries live in a separate content-addressed
> store outside git, tracked by a manifest. The two layers are coupled only by
> `Asset.id` — a SHA-256 of the blob's bytes. This is the git-annex pattern,
> implemented in-process, with no external server and no bundled CLI. (`gix`
> was specified at design time; `git2` / libgit2 was substituted at
> implementation time for its simpler commit/checkout API — see §git2
> dependency below.)

This document specifies the persistence layer that replaces the single-file
`project.json` model described in [04 — Data Model](04-data-model.md). It is the
authority on layout, write ownership, atomicity, and version history; the data
*shapes* are still owned by `04`.

## Goals & non-goals

**Goals**

- Every meaningful change to a film is recoverable. "Undo to before I did X" is
  a first-class operation, not a side effect of autosave.
- Generated images, audio, and video are stored exactly once per unique byte
  content, are integrity-checked by their very name, and never bloat the version
  history.
- The whole thing works offline, on one machine, with no account and no server.
- The Rust backend remains the sole writer to disk; the webview keeps going
  through `invoke()` (see [02 — Integration Boundary](02-integration-boundary.md)).

**Non-goals**

- Multi-user collaboration or remote sync. Local-first by design.
- Branching/merging across machines. History is per-device.
- Versioning the binaries themselves frame-by-frame. A blob is immutable; a new
  generation is a new blob, and the *manifest* is what the history tracks.

## Why this design (alternatives considered)

A film project is unusual: a small amount of frequently-edited text (scenario,
screenplay, shot prompts) and a large amount of rarely-changed, very large
binary (video clips, audio tracks). Most version-control systems optimize one
side or the other.

| Option | Verdict |
| --- | --- |
| **Plain git, binaries included** | Rejected. Git keeps every blob forever in `.git/objects`. A video-heavy project bloats irreversibly; `git gc` cannot reclaim referenced blobs, and history-rewrite (hard via `git2`) is the only exit. A single 1080p feature would push the repo into the gigabytes. |
| **git LFS** | Rejected. LFS assumes a remote LFS server (GitHub, GitLab, self-hosted). That fights the local-first/offline constraint and reintroduces an account + network dependency. |
| **git-annex (the tool)** | Pattern adopted, tool not bundled. git-annex is Haskell; shipping its CLI as a sidecar adds a heavy external dependency. We reproduce its *pattern* (git tracks text + manifest; binaries live in a content store) in-process. |
| **DVC** | Rejected. Python runtime, oriented to ML pipelines, presumes a remote cache. Too heavy and off-target. |
| **Perforce / Helix Core** | Rejected. The film-industry standard, but centralized and commercial. Wrong shape for a local-first desktop app. |
| **Pure custom CAS + snapshot tree** | Rejected as primary. This is ultimately a reimplementation of git's own object model (content-addressed blobs + tree snapshots). We would reinvent diff, log, checkout, authorship. `git2` already provides these — we use it for the text layer and add only one thing: a binary store git cannot see. |

**Resolution:** `git2` (libgit2 Rust bindings) for the text/structure/manifest layer (the heavy lifting:
diff, log, checkout, commit graph); a custom content-addressed blob store for
binaries, hidden from git via `.gitignore`. The two communicate only through the
SHA-256 `Asset.id` recorded in the manifest.

## Architecture at a glance

```
$APPDATA/lumio/
├─ projects/
│  └─ <projectId>/
│     ├─ .git/                 # git2-managed; text/structure/manifest only
│     ├─ .gitignore            # single line: `blobs/`
│     ├─ project.toml          # meta: name, locale, aspectRatio, budget
│     ├─ scenario.md           # the original free-text idea (human-editable)
│     ├─ screenplay.json       # act → scene → shot tree
│     ├─ lookdev.json          # characters + references
│     ├─ timeline.json         # clip placement
│     ├─ voices.json
│     ├─ ledger.json           # per-generation cost ledger
│     ├─ manifest.json         # assetId(=sha256) → {path, mime, kind, source, costUsd, createdAt}
│     └─ blobs/                # content-addressed, OUTSIDE git
│        └─ ab/cdef0123...mp4  # first 2 hex chars / remaining 62 + ext
├─ secrets.toml                # API key (unchanged; see docs/02)
└─ settings.json               # non-secret preferences (unchanged)
```

Note this **supersedes** the "Persistence layout" in `04-data-model.md`, which
describes a single `project.json`. That layout was the original design; the
codebase currently implements the single-file form. This document is the target:
split files + version control + a blob store. The split is undertaken *because*
of versioning — a single JSON produces unreadable diffs and rewrites the whole
tree on every savepoint.

## Asset store: content-addressed blobs

### SHA-256 as identity

Today `asset.rs:90` names each asset `Uuid::new_v4()`. That guarantees
uniqueness but nothing else: two identical downloads occupy two files, and a
name carries no integrity information.

We switch the asset id to **the SHA-256 of the blob's bytes**. Consequences:

- **Automatic dedup.** Re-running a generation that yields identical bytes
  (cache hit, retry, a re-imported clip) writes nothing new — the target path
  already exists. The manifest simply gains another reference to the same id.
- **Integrity by construction.** The filename *is* the checksum. A corrupt or
  tampered blob is detected on any `stat`: re-hash the file, compare to its name.
- **Append-only.** Blobs are never modified or renamed. A regeneration produces
  a new hash → a new blob; the old one stays until no manifest references it.

```rust
// asset.rs (after)
use sha256::digest;

let hash = digest(&bytes);                       // == Asset.id
let id = hash.clone();
let path = blobs_dir(app, &project_id)?
    .join(&hash[..2])                            // sharding: ab/
    .join(format!("{}.{}", &hash[2..], ext));    //        cdef...mp4
fs::create_dir_all(path.parent().unwrap())?;
if !path.exists() {                              // dedup: write once
    fs::write(&path, &bytes)?;
}
```

The two-hex-char shard (`ab/`) keeps any single directory from filling with
tens of thousands of entries — the same trick git's loose-object store uses.

### The manifest

`manifest.json` is git's window into the blob store. It is a flat map from
`Asset.id` to the full `Asset` record (path, mime, kind, dimensions, duration,
`costUsd`, `source`, `createdAt`). Every field of `Asset` in `04-data-model.md`
moves here; the `assets[]` array leaves `project.json` (and its successors).

Because the manifest is plain JSON tracked by git, history shows exactly which
asset was *added when* — and, on checkout, which assets the chosen savepoint
references. The blobs themselves never move.

### Garbage collection (later)

A blob becomes unreferenced when no manifest reachable from any savepoint still
lists it (e.g. a shot's clip was regenerated and the old asset id dropped). GC
is a walk: enumerate blob hashes, enumerate every manifest in the commit graph,
subtract. Unreferenced blobs are safe to delete. This is a manual/periodic
operation, not on the save path — blobs are cheap to keep, and the
checkout-semantics decision below means we prefer over-retention to
under-retention.

## Project document layout (split files)

The single `project.json` is split by *change frequency* and *writer*:

| File | Contents | Typical writer |
| --- | --- | --- |
| `project.toml` | name, locale, aspectRatio, budget, timestamps | frontend (settings actions) |
| `scenario.md` | the user's free-text idea | frontend (scenario editor) |
| `screenplay.json` | acts/scenes/shots, shot prompts, statuses | frontend (pipeline UI) |
| `lookdev.json` | characters, locations, props, mood board | frontend (look-dev phase) |
| `timeline.json` | tracks and clips | frontend (timeline editor) |
| `voices.json` | assigned/cloned/designed voices | frontend (voice picker) |
| `ledger.json` | per-generation cost entries | backend (`ledger::record`) |
| `manifest.json` | assetId → `Asset` map | backend (`asset::*`) |

Rationale for splitting rather than one document:

- `scenario.md` is markdown so its diff is human-readable and the user can edit
  it outside the app if they want.
- `screenplay.json` changes on every shot add/prompt edit; `timeline.json`
  changes on every clip move. In one file, both churns dirty the same blob and
  the diff is noise. Split, and a savepoint's diff shows *which* concern moved.
- `lookdev.json` and `voices.json` change rarely; isolating them keeps frequent
  saves from touching their history at all.

Each file is written atomically (temp + rename on the same filesystem, which is
atomic under POSIX):

```rust
fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), ProjectError> {
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, bytes)?;
    fs::rename(&tmp, path)?;
    Ok(())
}
```

This is the pattern `store.rs:189` already uses for the single file; we apply it
per partial.

## Write ownership

The current codebase already separates writers: `orchestrator.rs:3-8` makes the
**frontend the sole writer of shot fields**, so the write-through store does not
race a backend write. Splitting files preserves and strengthens this:

- **Frontend** writes `project.toml`, `scenario.md`, `screenplay.json`,
  `lookdev.json`, `timeline.json`, `voices.json` — always through
  `useProjects.persistCurrent` → the `project_save` command.
- **Backend** writes `manifest.json` (when it persists a generated asset) and
  `ledger.json` (when it debits a cost) — never the shot/scene/timeline files.

The two writers converge on *different files*, so there is no write-write race
to arbitrate. The manifest is the only file both sides read; the backend writes
it, the frontend reads it to resolve asset ids for display.

## Savepoints vs frequent writes

Two concepts, deliberately separated:

- **Frequent write** (`persistCurrent`): the existing async, debounced,
  potentially-overlapping write of the frontend's in-memory tree to the partial
  files. Fast UI; not a version boundary.
- **Savepoint** (`vcs::commit_savepoint`): a synchronous, serialized call into
  `git2` (`Repository::commit`) that snapshots the current working tree as a
  commit. The durable boundary.

**Why not auto-commit on every `persistCurrent`?** It is async and can overlap
(`projects.ts:96`). Committing from inside it would snapshot interleaved or
half-applied state. Instead, savepoints are issued only at *meaningful*
milestones (see Commit policy below), at which point any in-flight
`persistCurrent` is flushed first. This matches the user-chosen policy: edits
since the last milestone are *expected* to roll back on a crash — that is
literally "undo to before I did X."

## Atomicity & crash recovery

`store_save` writes every partial file atomically (temp + rename), so each save
is durable on its own. Savepoint commits layer version history *alongside* the
working tree; they do not gate whether a partial is valid. The working tree is
the durable source of truth between savepoints.

For this reason **there is no automatic rollback on `store_open`.** A crash
that interrupts a multi-partial `store_save` is rare (every write is atomic and
independent). If a project is genuinely damaged, it is surfaced to the user as
"this project may be damaged — restore a savepoint?" rather than silently
discarding work by checking out `HEAD`. The working tree is almost always
dirty relative to `HEAD` because `store_save` writes partials without
committing, so a `HEAD`-based automatic rollback would destroy every
uncommitted edit on the next restart — data loss, not crash recovery.

Restoring a savepoint is an explicit user action (history UI, phase 6):
`checkout` overwrites the partials with a chosen commit's tree. The `blobs/`
directory is untouched (see Checkout semantics).

## Commit policy

Savepoints are created automatically at pipeline milestones — never on raw
saves. Each carries a human-readable label that becomes the commit message:

| Trigger | Example label |
| --- | --- |
| Scenario confirmed | `scenario: lock "Rain in Seoul"` |
| Look-dev confirmed | `lookdev: 4 characters, 3 locations locked` |
| Shot generation completed | `shots: +3 clips in Scene 2` |
| Speech synthesized | `speech: 12 lines for Act 1` |
| Render finished | `render: 1080p H.264 export` |

**All savepoints are frontend-initiated.** The orchestrator only emits the
success event (e.g. `minimax://video-task` with `status: "Success"`); it never
commits. The frontend's event handler then updates the shot, calls
`persistCurrent`, and only then issues the `savepoint` command. By that point
the backend has already written `manifest.json` to disk (it does so before
emitting the event), so the single commit captures both the new asset and the
screenplay that references it — coherently. This removes the cross-process
timing hazard entirely: with no backend-initiated commits, no handshake between
the two writers is needed, and a commit can never snapshot a fresh manifest
against a stale screenplay.

The `savepoint` command acquires a per-project mutex, so concurrent triggers
(e.g. two shots finishing near-simultaneously) serialize into two commits
rather than one squashed-but-interleaved snapshot.

## Checkout semantics

"Restore this savepoint" checks out the text/structure/manifest partials at the
chosen commit. **The `blobs/` directory is never touched.**

Consequences:

- A blob referenced by *any* savepoint — past or future — remains on disk.
  Restoring an old savepoint shows the clips it references (they were never
  deleted); restoring back to HEAD shows the current clips (same).
- Blobs that were generated *after* the chosen savepoint are not deleted. They
  are simply unreferenced from that commit's manifest, and will reappear in
  history when the user returns to HEAD or a later savepoint. This trades disk
  for safety: a mistaken rollback never destroys a generated asset. Periodic GC
  (manual) reclaims truly-orphaned blobs.
- This is the git-annex guarantee, restated: history is cheap because it carries
  text + pointers; binaries are content-addressed and append-only.

## git2 dependency

`git2` (libgit2 Rust bindings) provides `init`, `commit`, `log`, and
`checkout`. Local-only: ssh/https transport features are disabled so the build
avoids libssh2/openssl linking.

```toml
# src-tauri/Cargo.toml
git2 = { version = "0.19", default-features = false }
sha256 = "1"               # lightweight digest for asset ids
```

(Pin note: feature flags here are the simple local-only subset; the bundle
uses only `init`/`commit`/`log`/`checkout`/`Repository::open`. Network /
HTTP transport features are intentionally absent.)

## Invariants

- `Asset.id` is the SHA-256 of the blob's bytes; `Asset.path` lives under
  `blobs/<2-hex>/<62-hex>.<ext>`. A blob at a given path is immutable.
- `manifest.json` is the single source of truth for which assets a project
  references. The partials (`screenplay.json`, `timeline.json`, …) reference
  assets **only by id**; they never carry paths or MiniMax URLs.
- Only the backend writes `manifest.json` and `ledger.json`; only the frontend
  writes the other partials. No file is written by both.
- A savepoint commit is the only durable version boundary. Un-committed edits
  are provisional until the next savepoint, but are never automatically
  discarded on `store_open` — the working tree (partials) is always loaded
  as-is.
- `blobs/` is in `.gitignore` and is never added to a commit. History carries
  the manifest, not the media.
- Checkout restores partials to a commit's state; it never deletes or moves
  blobs.

## Implementation phases

Each phase is independently verifiable (`cargo check` + unit tests); phases do
not need to ship together.

1. **Blob store + SHA-256 ids.** Replace `Uuid::new_v4()` in `asset.rs` with
   `sha256::digest`; write into `blobs/<2>/<62>.<ext>` with dedup. Add a unit
   test that identical bytes write once.
2. **`manifest.json`.** Move `assets[]` out of the project tree into a
   per-project manifest written by the backend. Update the TS contract in
   `src/lib/project.ts` to match. Backend-only writes.
3. **Split the partials.** Replace the single-file writer in `store.rs` with
   per-partial `write_atomic`. Keep the single-writer-per-file ownership above.
   This phase has no git yet — it only prepares the tree git will track.
4. **`vcs.rs` + git2.** `init` (repo + `.gitignore`), `commit_savepoint`
   (stage partials + commit), `log` (history as `Savepoint[]`), `checkout`
   (restore partials from a commit). In-lifecycle commit/log/checkout
   round-trip test. No automatic recovery on `store_open` — restore is a
   user action (phase 6).
5. **Savepoint triggers (all frontend-initiated).** Orchestrator success events
   (`minimax://video-task`, speech/render completion) and user confirm actions
   (scenario/look-dev) are handled in the frontend: it updates state, calls
   `persistCurrent`, then issues the `savepoint` command under the per-project
   mutex. The orchestrator emits events only — it never commits.
6. **History UI.** Surface `log` as a timeline; "restore" action calls
   `checkout`. Keeps `blobs/` intact per the checkout semantics above.
