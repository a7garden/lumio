//! Per-kind worker helpers. These are thin wrappers around the catalog that
//! orchestrators (video, speech, music, render) call instead of hand-rolling
//! `catalog.update(...)` and `catalog.complete(...)` everywhere.
//!
//! Each orchestrator still owns its own HTTP/WS loop; the catalog is a
//! tracker, not a driver. The worker module exists so adding a new job
//! kind doesn't mean copy-pasting the same five method calls in a slightly
//! different order.

use crate::jobs::catalog::{Catalog, JobHandle};
use crate::jobs::model::{Job, JobResult};

/// Mark the job as running. Returns the handle (same as what the caller
/// already has) for fluent chaining.
pub fn start(catalog: &Catalog, handle: &JobHandle) {
    catalog.start(&handle.id);
}

/// Update progress (0.0–1.0). Values outside the range are clamped.
pub fn progress(catalog: &Catalog, handle: &JobHandle, value: f32) {
    catalog.set_progress(&handle.id, value);
}

/// Mark the job succeeded with a result payload.
pub fn complete(catalog: &Catalog, handle: &JobHandle, result: JobResult) {
    catalog.complete(&handle.id, result);
}

/// Mark the job failed.
pub fn fail(catalog: &Catalog, handle: &JobHandle, message: impl Into<String>) {
    catalog.fail(&handle.id, message);
}

/// Helper for orchestrators that want to abort early when the user has
/// signaled cancel. Returns the terminal-state job (so the caller can
/// report it as `cancelled` to the catalog) or `None` if not yet cancelled.
pub fn poll_cancelled(catalog: &Catalog, handle: &JobHandle) -> Option<Job> {
    if handle.is_cancelled() {
        catalog.fail(&handle.id, "cancelled")
    } else {
        None
    }
}
