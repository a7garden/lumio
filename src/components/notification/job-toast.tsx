import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { CheckCircle2, XCircle, X } from "lucide-react";

import { useJobs } from "@/stores/jobs";
import { viewTargetFor, type Job } from "@/lib/jobs";
import { cn } from "@/lib/utils";

/**
 * One-shot toast stack for terminal job events.
 *
 * Subscribes to the catalog store and, for every job that just flipped
 * to `succeeded` or `failed`, surfaces a brief toast at the bottom-right.
 * Successes are intentionally quiet (per docs/18: a quick `check` icon,
 * 4s, no "View" CTA) — failures get a longer window and a **View** action
 * to deep-link to the source.
 *
 * Mounted once in `<AppShell />` so it lives across navigation.
 */
export function JobToast() {
  const { t } = useTranslation();
  // Track which (id, status) pairs we've already announced. The store is
  // the source of truth, so we diff against the last-seen snapshot in a
  // ref-like fashion via the component state.
  const [toasts, setToasts] = useState<Toast[]>([]);
  // Build a stable projection of the (id → terminal-status) map.
  // Selecting the raw maps and memoise the derived record so the
  // `getSnapshot` reference is stable between renders, otherwise
  // `useSyncExternalStore` keeps re-rendering forever.
  const byId = useJobs((s) => s.byId);
  const order = useJobs((s) => s.order);
  const seen = useMemo(() => {
    const m: Record<string, JobStatus> = {};
    for (const id of order) {
      const j = byId[id];
      if (j && (j.status === "succeeded" || j.status === "failed")) {
        m[id] = j.status;
      }
    }
    return m;
  }, [byId, order]);

  useEffect(() => {
    setToasts((prev) => {
      const next: Toast[] = [...prev];
      for (const [id, status] of Object.entries(seen)) {
        if (next.some((t) => t.id === id && t.status === status)) continue;
        const job = useJobs.getState().byId[id];
        if (!job) continue;
        next.push({
          id,
          status,
          // TTL: 4s for success, 8s for failure.
          ttl: status === "failed" ? 8000 : 4000,
          job,
        });
      }
      return next;
    });
  }, [seen]);

  // Auto-dismiss ticking.
  useEffect(() => {
    if (toasts.length === 0) return;
    const handle = window.setInterval(() => {
      setToasts((prev) =>
        prev
          .map((t) => ({ ...t, ttl: t.ttl - 250 }))
          .filter((t) => t.ttl > 0),
      );
    }, 250);
    return () => window.clearInterval(handle);
  }, [toasts.length]);

  if (toasts.length === 0) return null;

  return (
    <div
      className="pointer-events-none fixed bottom-4 right-4 z-[60] flex flex-col gap-2"
      role="status"
      aria-live="polite"
    >
      {toasts.map((toast) => (
        <ToastCard
          key={`${toast.id}:${toast.status}`}
          toast={toast}
          onDismiss={() =>
            setToasts((prev) =>
              prev.filter((t) => !(t.id === toast.id && t.status === toast.status)),
            )
          }
          t={t}
        />
      ))}
    </div>
  );
}

interface Toast {
  id: string;
  status: JobStatus;
  ttl: number;
  job: Job;
}

type JobStatus = "succeeded" | "failed";

function ToastCard({
  toast,
  onDismiss,
  t,
}: {
  toast: Toast;
  onDismiss: () => void;
  t: (k: string, opts?: Record<string, unknown>) => string;
}) {
  const navigate = useNavigate();
  const isError = toast.status === "failed";
  const Icon = isError ? XCircle : CheckCircle2;
  const titleKey = isError ? "jobs.toast.failedTitle" : "jobs.status.succeeded";
  return (
    <div
      className={cn(
        "pointer-events-auto flex w-80 items-start gap-3 rounded-lg border bg-popover p-3 text-popover-foreground shadow-lg",
        isError ? "border-destructive/40" : "border-success/30",
      )}
    >
      <Icon
        className={cn(
          "mt-0.5 h-4 w-4 shrink-0",
          isError ? "text-destructive" : "text-success",
        )}
      />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium">{t(titleKey)}</p>
        <p className="truncate text-xs text-muted-foreground">
          {t(toast.job.titleKey, toast.job.titleArgs ?? {})}
          {toast.job.errorMessage ? ` · ${toast.job.errorMessage}` : ""}
        </p>
        <div className="mt-1.5 flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              const target = viewTargetFor(toast.job);
              navigate(target.path);
              onDismiss();
            }}
            className="text-xs text-primary hover:underline"
          >
            {t("jobs.action.view")}
          </button>
        </div>
      </div>
      <button
        type="button"
        onClick={onDismiss}
        aria-label="Dismiss"
        className="rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
