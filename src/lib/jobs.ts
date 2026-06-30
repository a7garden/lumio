// Job-level helpers shared between the bell UI, the toast layer, and the
// per-page integrations. Centralized here so adding a new job kind means
// changing one place: the `viewTarget` map + the kind's title.
//
// The catalog itself lives in Rust (see docs/18); this module is a thin
// wrapper that adds the bits the webview cares about: where to navigate
// when the user clicks **View**, and how to retry a failed job.

import {
  jobsActive,
  jobsCancel,
  jobsClearHistory,
  jobsDismiss,
  jobsList,
  onJobChanged,
  type Job,
} from "@/lib/tauri";
export type { Job, JobKind, JobStatus } from "@/lib/tauri";

/**
 * Where the bell's **View** action should take the user when clicked.
 * `focusId` is the optional row id the destination page should scroll to
 * or expand (shot id, act id, etc.).
 */
export interface JobViewTarget {
  path: string;
  focusId?: string;
}

const VIDEO_PATH = "/shots";
const SCREENPLAY_PATH = "/screenplay";
const RENDER_PATH = "/render";

/** Map a `Job.kind` to the route that owns its artifact. */
export function viewTargetFor(job: Job): JobViewTarget {
  switch (job.kind) {
    case "video":
      return { path: VIDEO_PATH, focusId: job.refs.shotId };
    case "image":
      return { path: "/references", focusId: job.refs.shotId };
    case "speech":
      return { path: "/voices", focusId: job.refs.shotId };
    case "music":
    case "lyrics":
      return { path: "/music" };
    case "screenplay":
      return { path: SCREENPLAY_PATH, focusId: job.refs.actId };
    case "render":
      return { path: RENDER_PATH };
  }
}

/** True when the job should appear in the active tab / bell badge. */
export function isActive(job: Job): boolean {
  return job.status === "queued" || job.status === "running";
}

/** True when the job is past and the user has not dismissed it. */
export function isUnreadTerminal(job: Job): boolean {
  return (
    !job.dismissed &&
    (job.status === "succeeded" ||
      job.status === "failed" ||
      job.status === "cancelled")
  );
}

// --- Re-exports -------------------------------------------------------------

export {
  jobsActive,
  jobsCancel,
  jobsClearHistory,
  jobsDismiss,
  jobsList,
  onJobChanged,
};
