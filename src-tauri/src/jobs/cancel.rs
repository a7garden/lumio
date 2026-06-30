//! Cooperative cancellation. Each running job holds a `CancellationToken`;
//! the worker checks it at the same points it already polls. The job catalog
//! looks up the token by id, signals it on `jobs_cancel`, and the worker
//! drops out at the next safe boundary.
//!
//! Why cooperative, not `abort()`: MiniMax is a billable, third-party API.
//! Aborting a `reqwest` request mid-flight doesn't refund quota and may
//! leave the upstream in an indeterminate state. The cost of letting the
//! in-flight request finish (a few seconds) and then dropping the result
//! is small, and the persisted state stays clean.
//!
//! The token map is a `Mutex<HashMap<String, CancellationToken>>` rather
//! than a `DashMap` to keep the dependency tree slim — registration and
//! signalling are both rare relative to the polls themselves.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use tokio_util::sync::CancellationToken;

/// Per-catalog token registry. Cheap to clone (Arc inside).
#[derive(Clone, Default)]
pub struct CancelRegistry {
    inner: Arc<Mutex<HashMap<String, CancellationToken>>>,
}

impl CancelRegistry {
    pub fn new() -> Self {
        Self::default()
    }

    /// Register a new job. Returns the token the worker should `.cancelled()`
    /// against at every safe boundary.
    pub fn register(&self, job_id: &str) -> CancellationToken {
        let token = CancellationToken::new();
        self.inner
            .lock()
            .expect("cancel registry poisoned")
            .insert(job_id.to_string(), token.clone());
        token
    }

    /// Signal a job. Returns `true` if the job was found (i.e. was still
    /// tracked). Idempotent: signaling an already-cancelled or
    /// already-completed job is a no-op and returns `false` (the worker
    /// removed the entry on completion).
    pub fn signal(&self, job_id: &str) -> bool {
        let map = self.inner.lock().expect("cancel registry poisoned");
        match map.get(job_id) {
            Some(token) => {
                token.cancel();
                true
            }
            None => false,
        }
    }

    /// Remove a job's token. The worker calls this on terminal states
    /// (`succeeded` / `failed` / `cancelled`) so the registry doesn't grow
    /// without bound.
    pub fn unregister(&self, job_id: &str) {
        self.inner
            .lock()
            .expect("cancel registry poisoned")
            .remove(job_id);
    }

    /// True when the token is signalled. Convenience for the worker; saves
    /// a `.clone()` per check.
    pub fn is_cancelled(&self, job_id: &str) -> bool {
        self.inner
            .lock()
            .expect("cancel registry poisoned")
            .get(job_id)
            .map(|t| t.is_cancelled())
            .unwrap_or(false)
    }
}
