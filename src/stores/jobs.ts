import { create } from "zustand";

import {
  jobsCancel,
  jobsClearHistory,
  jobsDismiss,
  jobsList,
  onJobChanged,
  type Job,
  type JobStatus,
} from "@/lib/jobs";

/**
 * Background-jobs mirror (docs/18). The Rust catalog is the source of
 * truth; the webview subscribes to `minimax://job` once at boot and
 * mirrors the result here.
 *
 * Why a Zustand store and not React context: per-page progress UIs already
 * use Zustand (`useProjects`, `useUsage`); following the same pattern
 * keeps the data-flow style consistent and avoids re-renders cascading
 * through a context tree.
 *
 * The store is bootstrapped once in `App.tsx`. Until `hydrate()` resolves
 * the bell shows no count and the popover shows the empty state. After
 * hydrate, the subscribe-to-event listener takes over and any further
 * job mutations flow in real time.
 */

interface JobsState {
  byId: Record<string, Job>;
  /** Newest-first ordering. Mirrors the backend's `list()` sort. */
  order: string[];
  /** Set true after the first `hydrate()` resolves. */
  ready: boolean;

  hydrate: () => Promise<void>;
  /** Apply a backend-emitted job payload (full replacement, not a patch). */
  upsert: (job: Job) => void;
  /** Hydrate the full state from the backend (used on app boot). */
  setAll: (jobs: Job[]) => void;

  cancel: (id: string) => Promise<void>;
  dismiss: (id: string) => Promise<void>;
  clearHistory: () => Promise<void>;
}

/** The store. Use the selector helpers below; don't read whole state. */
export const useJobs = create<JobsState>((set, get) => ({
  byId: {},
  order: [],
  ready: false,

  async hydrate() {
    try {
      const list = await jobsList();
      get().setAll(list);
    } catch {
      // Tauri not yet ready or catalog missing; the global subscribe
      // (set up at module load) will populate as soon as events arrive.
    } finally {
      set({ ready: true });
    }
  },

  upsert(job) {
    set((s) => {
      const next = { ...s.byId, [job.id]: job };
      const had = s.order.includes(job.id);
      const order = had ? s.order : [job.id, ...s.order];
      return { byId: next, order };
    });
  },

  setAll(jobs) {
    const byId: Record<string, Job> = {};
    for (const j of jobs) byId[j.id] = j;
    set({ byId, order: jobs.map((j) => j.id) });
  },

  async cancel(id) {
    const updated = await jobsCancel(id);
    if (updated) get().upsert(updated);
  },

  async dismiss(id) {
    const updated = await jobsDismiss(id);
    if (updated) get().upsert(updated);
  },

  async clearHistory() {
    await jobsClearHistory();
    const fresh = await jobsList();
    get().setAll(fresh);
  },
}));

// --- Module-level subscription ---------------------------------------------
// Mirror the `usage` store's pattern: subscribe once at module load, feed
// every payload into the store. Survives route changes because the module
// is evaluated exactly once.
onJobChanged((job) => {
  useJobs.getState().upsert(job);
}).catch(() => {
  /* event bus unavailable before the Tauri backend is ready; ignore */
});

// --- Selectors -------------------------------------------------------------
// Cheap, focused selectors so components can subscribe to slices without
// re-rendering on unrelated changes.

/** All active jobs (queued + running), newest first. */
export function selectActive(state: JobsState): Job[] {
  const out: Job[] = [];
  for (const id of state.order) {
    const j = state.byId[id];
    if (j && (j.status === "queued" || j.status === "running")) out.push(j);
  }
  return out;
}

/** Active jobs the user has not dismissed. Drives the bell badge. */
export function selectActiveUnread(state: JobsState): Job[] {
  return selectActive(state).filter((j) => !j.dismissed);
}

/** Active count for the bell pill. O(1) given `selectActiveUnread`. */
export function selectActiveCount(state: JobsState): number {
  let n = 0;
  for (const id of state.order) {
    const j = state.byId[id];
    if (j && !j.dismissed && (j.status === "queued" || j.status === "running")) n++;
  }
  return n;
}

/** History tab: terminal jobs, newest first. Capped at the last 200 to
 *  keep the popover light. */
export function selectHistory(state: JobsState, limit = 200): Job[] {
  const out: Job[] = [];
  for (const id of state.order) {
    const j = state.byId[id];
    if (
      j &&
      (j.status === "succeeded" ||
        j.status === "failed" ||
        j.status === "cancelled")
    ) {
      out.push(j);
      if (out.length >= limit) break;
    }
  }
  return out;
}

/** Find a job by upstream task id (used to cross-link the legacy
 *  `useVideoTaskSubscription` events). */
export function findJobByTaskId(
  state: JobsState,
  taskId: string,
): Job | undefined {
  for (const id of state.order) {
    const j = state.byId[id];
    if (j && j.refs.taskId === taskId) return j;
  }
  return undefined;
}

/** Find a job by streaming text request id (screenplay). */
export function findJobByRequestId(
  state: JobsState,
  requestId: string,
): Job | undefined {
  for (const id of state.order) {
    const j = state.byId[id];
    if (j && j.refs.requestId === requestId) return j;
  }
  return undefined;
}

/** Convenience: status enum re-export so consumers don't need a second
 *  import for `isActive`-style checks. */
export type { JobStatus };
