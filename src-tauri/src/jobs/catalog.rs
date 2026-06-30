//! The job catalog: an in-memory map of every tracked generation, with
//! cancel tokens, emit, and disk persistence.
//!
//! The catalog is a `tauri::State<Arc<Catalog>>` and is the single writer
//! for the `minimax://job` event. The webview subscribes to that event
//! once at boot and mirrors the result in a Zustand store.
//!
//! Concurrency model: a single `Mutex<BTreeMap<String, Job>>` covers every
//! state mutation. Hot paths (`upsert`, `transition`) take the lock for the
//! duration of the update + emit. Reads (`list`, `get`) also take the lock
//! and clone the relevant slice. Jobs are small (~few hundred bytes) and
//! the catalog is rarely contended (one mutation per poll cycle, per job,
//! every 8–10 s), so a single mutex beats the complexity of a sharded map.
//!
//! Persistence: every mutation calls `persist_async` which spawns a
//! debounced write (500 ms after the last change) so bursts of updates
//! collapse into a single fsync. The spawned task carries only the
//! `AppHandle` and a clone of the in-memory snapshot, so the task does
//! not need to keep an `Arc<Catalog>` alive (the `Arc` lives for the
//! process lifetime via Tauri state). On boot, the file is loaded and
//! any `running` jobs that can't be recovered (e.g. a streaming
//! screenplay job whose upstream SSE connection is gone) are downgraded
//! to `cancelled` with `errorMessage: "app restarted"`.

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};


use super::cancel::CancelRegistry;
use super::model::{Job, JobResult, JobStatus};
use super::persist;

/// Default debounce window. Long enough to coalesce a typical video poll
/// burst (3–5 status flips in quick succession), short enough that the
/// user doesn't notice a lag after dismissing the last active job.
const PERSIST_DEBOUNCE_MS: u64 = 500;

pub const JOB_EVENT: &str = "minimax://job";

/// The catalog. Wrap in `Arc` when handing to Tauri state.
pub struct Catalog {
    app: AppHandle,
    inner: Mutex<Inner>,
    cancel: CancelRegistry,
}

struct Inner {
    jobs: BTreeMap<String, Job>,
    /// True when a debounced save is already scheduled. Avoids stacking
    /// timers on every status flip.
    pending_save: bool,
}

impl Catalog {
    /// Load any existing jobs from disk and downgrade unrecoverable ones
    /// to `cancelled`. The cancel registry stays empty until each worker
    /// calls `register` on its own token.
    pub fn bootstrap(app: AppHandle) -> Arc<Self> {
        let stored = persist::load(&app).unwrap_or_default();
        let jobs = stored
            .into_iter()
            .map(|(id, mut job)| {
                if matches!(job.status, JobStatus::Running | JobStatus::Queued) {
                    // Without the in-process worker attached, we can't resume
                    // these. The webview will surface them in **History** with
                    // a "Retry" button.
                    job.status = JobStatus::Cancelled;
                    job.error_message = Some("app restarted".to_string());
                    job.finished_at = Some(chrono::Utc::now().to_rfc3339());
                }
                (id, job)
            })
            .collect();
        let catalog = Arc::new(Self {
            app: app.clone(),
            inner: Mutex::new(Inner {
                jobs,
                pending_save: false,
            }),
            cancel: CancelRegistry::new(),
        });
        // Persist the downgraded state immediately so a second crash before
        // the next mutation doesn't loop on the same recovery.
        let _ = persist::save(&catalog.app, &catalog.snapshot());
        catalog
    }

    /// Create a queued job, register a cancel token, emit, and return the
    /// id. The caller owns the returned `JobHandle` and is responsible for
    /// calling `transition` / `complete` as the work progresses.
    pub fn create(&self, job: Job) -> JobHandle {
        let id = job.id.clone();
        let token = self.cancel.register(&id);
        {
            let mut inner = self.inner.lock().expect("catalog poisoned");
            inner.jobs.insert(id.clone(), job);
        }
        if let Some(j) = self.get(&id) {
            self.emit(&j);
        }
        self.schedule_persist();
        JobHandle { id, cancel: token }
    }

    /// Look up a job by id. `None` if the catalog has never seen it (or
    /// already trimmed it).
    pub fn get(&self, id: &str) -> Option<Job> {
        self.inner
            .lock()
            .expect("catalog poisoned")
            .jobs
            .get(id)
            .cloned()
    }

    /// All jobs, newest first. The webview's "history" tab; the active tab
    /// filters to `status.is_active()`.
    pub fn list(&self) -> Vec<Job> {
        let mut v: Vec<Job> = self
            .inner
            .lock()
            .expect("catalog poisoned")
            .jobs
            .values()
            .cloned()
            .collect();
        // Newest first by started_at (lexical RFC3339 is monotonic for a
        // given timezone, and we use Utc throughout).
        v.sort_by(|a, b| b.started_at.cmp(&a.started_at));
        v
    }

    /// Subset of `list()` where `status.is_active()`. Cheap, used by the
    /// header bell badge.
    pub fn list_active(&self) -> Vec<Job> {
        self.list()
            .into_iter()
            .filter(|j| j.status.is_active())
            .collect()
    }

    /// Apply a patch under the lock and emit if the state actually changed.
    /// Returns the resulting job so the caller can keep using it without a
    /// second `get` round-trip.
    pub fn update<F>(&self, id: &str, patch: F) -> Option<Job>
    where
        F: FnOnce(&mut Job),
    {
        let updated = {
            let mut inner = self.inner.lock().expect("catalog poisoned");
            let job = inner.jobs.get_mut(id)?;
            patch(job);
            job.clone()
        };
        self.emit(&updated);
        self.schedule_persist();
        Some(updated)
    }

    /// Mark the job as `running` and set an initial progress. No-op if the
    /// job is already past `queued`.
    pub fn start(&self, id: &str) -> Option<Job> {
        self.update(id, |j| {
            if j.status == JobStatus::Queued {
                j.status = JobStatus::Running;
            }
        })
    }

    /// Set progress. Only takes effect on active jobs; a terminal job is
    /// never reverted.
    pub fn set_progress(&self, id: &str, progress: f32) -> Option<Job> {
        let progress = progress.clamp(0.0, 1.0);
        self.update(id, |j| {
            if j.status.is_active() {
                j.progress = Some(progress);
            }
        })
    }

    /// Mark the job succeeded with an optional result. Idempotent: calling
    /// `complete` twice on the same id is safe; the second call is a no-op.
    pub fn complete(&self, id: &str, result: JobResult) -> Option<Job> {
        let job = self.update(id, |j| {
            if j.status.is_terminal() {
                return;
            }
            j.status = JobStatus::Succeeded;
            j.finished_at = Some(chrono::Utc::now().to_rfc3339());
            j.progress = Some(1.0);
            j.result = result;
        })?;
        self.cancel.unregister(id);
        Some(job)
    }

    /// Mark the job failed. Idempotent.
    pub fn fail(&self, id: &str, message: impl Into<String>) -> Option<Job> {
        let msg = message.into();
        let job = self.update(id, |j| {
            if j.status.is_terminal() {
                return;
            }
            j.status = JobStatus::Failed;
            j.finished_at = Some(chrono::Utc::now().to_rfc3339());
            j.error_message = Some(msg);
        })?;
        self.cancel.unregister(id);
        Some(job)
    }

    /// Cancel a job by signaling its token. The worker observes the signal
    /// at its next safe boundary and calls `fail(..., "cancelled")` itself,
    /// so this method just records the user intent. If the worker has
    /// already finished, this is a no-op.
    pub fn cancel(&self, id: &str) -> Option<Job> {
        self.cancel.signal(id);
        self.get(id)
    }

    /// Set `dismissed = true`. Used by the bell **Dismiss** action.
    pub fn dismiss(&self, id: &str) -> Option<Job> {
        self.update(id, |j| j.dismissed = true)
    }

    /// Trim terminal jobs older than the given age. The cap defaults to 7
    /// days in the command; this is a pure in-memory + on-disk operation
    /// (no events emitted).
    pub fn trim_terminal(&self, older_than: Duration) -> usize {
        let cutoff = chrono::Utc::now()
            - chrono::Duration::from_std(older_than).unwrap_or(chrono::Duration::days(7));
        let cutoff_str = cutoff.to_rfc3339();
        let removed: Vec<String> = {
            let mut inner = self.inner.lock().expect("catalog poisoned");
            let to_remove: Vec<String> = inner
                .jobs
                .iter()
                .filter(|(_, j)| {
                    j.status.is_terminal()
                        && j.finished_at
                            .as_deref()
                            .map(|f| f < cutoff_str.as_str())
                            .unwrap_or(false)
                })
                .map(|(id, _)| id.clone())
                .collect();
            for id in &to_remove {
                inner.jobs.remove(id);
            }
            to_remove
        };
        if !removed.is_empty() {
            self.persist_now();
        }
        removed.len()
    }

    fn emit(&self, job: &Job) {
        let _ = self.app.emit(JOB_EVENT, job);
    }

    fn snapshot(&self) -> BTreeMap<String, Job> {
        self.inner
            .lock()
            .expect("catalog poisoned")
            .jobs
            .clone()
    }

    fn schedule_persist(&self) {
        // Take a snapshot under the lock and hand it (not `self`) to the
        // spawned task. The snapshot is cheap (BTreeMap clone of small
        // structs) and lets the task run without an `Arc<Catalog>`.
        let snapshot = self.snapshot();
        let app = self.app.clone();
        {
            let mut inner = self.inner.lock().expect("catalog poisoned");
            if inner.pending_save {
                return;
            }
            inner.pending_save = true;
        }
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_millis(PERSIST_DEBOUNCE_MS)).await;
            if let Err(e) = persist::save(&app, &snapshot) {
                tracing::warn!(error = %e, "jobs.json save failed");
            }
            // Clear the pending flag on the still-running app instance.
            // The `Arc<Catalog>` lives for the process lifetime, so the
            // `try_state` lookup always wins in normal operation.
            if let Some(catalog) = app.try_state::<Arc<Catalog>>() {
                let mut inner = catalog.inner.lock().expect("catalog poisoned");
                inner.pending_save = false;
            }
        });
    }

    /// Synchronous save. Used by the recovery flow (downgrade on boot)
    /// where we want the on-disk state to match the in-memory state
    /// before any UI mounts.
    fn persist_now(&self) {
        let snapshot = self.snapshot();
        if let Err(e) = persist::save(&self.app, &snapshot) {
            tracing::warn!(error = %e, "jobs.json save failed");
        }
    }
}

/// Handle returned by `Catalog::create`. Workers hold it for the lifetime
/// of the job and pass it to `transition_*` helpers. Cheap to clone — the
/// token is reference-counted internally.
#[derive(Clone)]
pub struct JobHandle {
    pub id: String,
    pub cancel: tokio_util::sync::CancellationToken,
}

impl JobHandle {
    /// Convenience: returns true when the user has signaled cancel. Workers
    /// should call this at every safe boundary (between polls, between
    /// progress events, etc.) and return early when it flips.
    pub fn is_cancelled(&self) -> bool {
        self.cancel.is_cancelled()
    }
}
