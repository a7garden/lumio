// Public re-exports include items consumed only by callers outside this
// module (e.g. `worker::start` from `project/orchestrator.rs`,
// `JOB_EVENT` from the catalog's own `app.emit` site). The compiler can't
// see those callers, so we silence the dead-code diagnostic at the
// module level.
//!
//! Background-jobs subsystem (docs/18).
//!
//! Provides a single, process-wide tracker for every long-running generation
//! the webview can observe. The webview subscribes to one Tauri event
//! (`minimax://job`) and mirrors the result in a Zustand store, so a
//! generation kicked off in one route is visible from any other route
//! (and survives a navigation or app restart).
//!
//! Layout:
//! - [`model`]    — `Job` / `JobKind` / `JobStatus` / `JobRefs` / `JobResult`
//! - [`persist`]  — `$APPDATA/lumio/jobs.json` atomic read/write
//! - [`cancel`]   — per-job `CancellationToken` registry
//! - [`catalog`]  — in-memory state, emit, debounced persist, recovery
//! - [`worker`]   — thin orchestrator-side helpers (`start`, `progress`,
//!                  `complete`, `fail`, `poll_cancelled`)
//!
//! The catalog is a `tauri::State<Arc<Catalog>>`. See [`lib::run`] for
//! bootstrap and the command surface in [`crate::commands`] for the public
//! API.
//!
//! The catalog is a `tauri::State<Arc<Catalog>>`. See [`lib::run`] for
//! bootstrap and the command surface in [`crate::commands`] for the public
//! API.
// Some re-exports are consumed only outside this module; see file header.
#![allow(unused_imports)]

pub mod cancel;
pub mod catalog;
pub mod model;
pub mod persist;
pub mod worker;

pub use catalog::{Catalog, JobHandle, JOB_EVENT};
pub use model::{Job, JobKind, JobRefs, JobResult, JobStatus};
pub use worker::{complete, fail, poll_cancelled, progress, start};
