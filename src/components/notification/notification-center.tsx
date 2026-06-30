import { useEffect, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import {
  Bell,
  Check,
  ExternalLink,
  History,
  Loader2,
  Trash2,
  X,
  XCircle,
} from "lucide-react";

import { useJobs, selectActive, selectHistory } from "@/stores/jobs";
// NOTE: array-returning selectors allocate on every call. With Zustand v5,
// `useSyncExternalStore` (under the hood) compares snapshots via
// `Object.is`, so a fresh array on every call triggers the
// "getSnapshot should be cached" / "Maximum update depth" infinite loop.
// `useShallow` does an element-wise equality check instead.
import { viewTargetFor, type Job } from "@/lib/jobs";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";

/**
 * Header bell button. Shows the active count; click opens the
 * `<NotificationCenter />` popover. Always mounted in the header so the
 * count survives navigation and project switches.
 */
export function NotificationBell() {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  // Stable, O(n) count selector — see `selectActiveCount` in the store.
  const count = useJobs((s) => {
    let n = 0;
    for (const id of s.order) {
      const j = s.byId[id];
      if (j && !j.dismissed && (j.status === "queued" || j.status === "running")) n++;
    }
    return n;
  });

  // Close on outside click. Pointerdown fires before the navigate handler
  // on the row buttons, so the user always sees the panel close after a
  // click-through.
  useEffect(() => {
    if (!open) return;
    function onDown(e: PointerEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    window.addEventListener("pointerdown", onDown);
    return () => window.removeEventListener("pointerdown", onDown);
  }, [open]);

  return (
    <div ref={containerRef} className="relative">
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={() => setOpen((v) => !v)}
        aria-label={t("notification.title")}
        aria-expanded={open}
        className={cn(
          "relative h-9 w-9 rounded-md p-0 text-muted-foreground",
          open && "bg-accent text-accent-foreground",
        )}
      >
        <Bell className="h-4 w-4" />
        {count > 0 && (
          <span
            aria-hidden
            className="absolute -right-0.5 -top-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold leading-none text-primary-foreground"
          >
            {count > 99 ? "99+" : count}
          </span>
        )}
      </Button>
      {open && (
        <div className="absolute right-0 top-11 z-50 w-[360px] max-w-[90vw] rounded-lg border border-border bg-popover text-popover-foreground shadow-lg">
          <NotificationCenter onNavigate={() => setOpen(false)} />
        </div>
      )}
    </div>
  );
}

/** The popover body. Always rendered while the bell is open. */
function NotificationCenter({ onNavigate }: { onNavigate: () => void }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [tab, setTab] = useState<"active" | "history">("active");
  // `useShallow` collapses re-renders when the active array is
  // content-equal to the previous one (length + per-index identity).
  const active = useJobs(useShallow(selectActive));
  const history = useJobs(useShallow((s) => selectHistory(s, 50)));
  const clearHistory = useJobs((s) => s.clearHistory);

  return (
    <div className="flex max-h-[480px] flex-col">
      <div className="flex items-center justify-between border-b border-border px-3 py-2">
        <h2 className="text-sm font-semibold">{t("notification.title")}</h2>
        {tab === "history" && history.length > 0 && (
          <button
            type="button"
            onClick={() => void clearHistory()}
            className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
          >
            <Trash2 className="h-3 w-3" />
            {t("jobs.action.clearHistory")}
          </button>
        )}
      </div>
      <div className="flex border-b border-border text-xs">
        <TabButton active={tab === "active"} onClick={() => setTab("active")}>
          {t("notification.tabs.active")}
          {active.length > 0 && (
            <span className="ml-1 rounded-full bg-primary/15 px-1.5 text-[10px] font-medium text-primary">
              {active.length}
            </span>
          )}
        </TabButton>
        <TabButton active={tab === "history"} onClick={() => setTab("history")}>
          <History className="mr-1 inline h-3 w-3" />
          {t("notification.tabs.history")}
        </TabButton>
      </div>
      <div className="flex-1 overflow-y-auto">
        {tab === "active" ? (
          active.length === 0 ? (
            <p className="px-3 py-6 text-center text-xs text-muted-foreground">
              {t("jobs.empty.active")}
            </p>
          ) : (
            <ul className="divide-y divide-border">
              {active.map((j) => (
                <li key={j.id}>
                  <JobListItem
                    job={j}
                    onView={() => {
                      const target = viewTargetFor(j);
                      navigate(target.path);
                      onNavigate();
                    }}
                  />
                </li>
              ))}
            </ul>
          )
        ) : history.length === 0 ? (
          <p className="px-3 py-6 text-center text-xs text-muted-foreground">
            {t("jobs.empty.history")}
          </p>
        ) : (
          <ul className="divide-y divide-border">
            {history.map((j) => (
              <li key={j.id}>
                <JobListItem
                  job={j}
                  onView={() => {
                    const target = viewTargetFor(j);
                    navigate(target.path);
                    onNavigate();
                  }}
                />
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function TabButton({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "flex-1 px-3 py-2 font-medium transition-colors",
        active
          ? "text-foreground"
          : "text-muted-foreground hover:text-foreground",
      )}
    >
      {children}
    </button>
  );
}

/** A single row in the active or history list. */
function JobListItem({ job, onView }: { job: Job; onView: () => void }) {
  const { t } = useTranslation();
  const cancel = useJobs((s) => s.cancel);
  const dismiss = useJobs((s) => s.dismiss);
  const isActive = job.status === "queued" || job.status === "running";
  const StatusIcon =
    job.status === "failed"
      ? XCircle
      : job.status === "succeeded"
        ? Check
        : job.status === "cancelled"
          ? X
          : Loader2;
  const title = t(job.titleKey, job.titleArgs ?? {});
  return (
    <div className="flex flex-col gap-1 px-3 py-2 text-sm">
      <div className="flex items-start gap-2">
        <StatusIcon
          className={cn(
            "mt-0.5 h-3.5 w-3.5 shrink-0",
            job.status === "failed" || job.status === "cancelled"
              ? "text-muted-foreground"
              : job.status === "succeeded"
                ? "text-success"
                : "animate-spin text-primary",
          )}
        />
        <div className="min-w-0 flex-1">
          <p className="truncate font-medium">{title}</p>
          <p className="text-[11px] text-muted-foreground">
            {t(`jobs.status.${job.status}`)}
            {job.errorMessage ? ` · ${job.errorMessage}` : ""}
          </p>
        </div>
      </div>
      {isActive && typeof job.progress === "number" && job.progress > 0 && (
        <div className="h-1 w-full overflow-hidden rounded-full bg-muted">
          <div
            className="h-full bg-primary transition-[width]"
            style={{ width: `${Math.round(job.progress * 100)}%` }}
          />
        </div>
      )}
      <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
        {isActive && (
          <button
            type="button"
            onClick={() => void cancel(job.id)}
            className="rounded-md border border-border px-2 py-0.5 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            {t("jobs.action.cancel")}
          </button>
        )}
        {job.status === "failed" && (
          <button
            type="button"
            onClick={() => {
              // Retry is page-specific: the page knows the originating
              // command. The bell surfaces the job, the page performs
              // the action — for v1, opening the destination page is
              // the closest equivalent.
              onView();
            }}
            className="rounded-md border border-border px-2 py-0.5 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            {t("jobs.action.retry")}
          </button>
        )}
        <button
          type="button"
          onClick={onView}
          className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-0.5 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          <ExternalLink className="h-3 w-3" />
          {t("jobs.action.view")}
        </button>
        {!isActive && !job.dismissed && (
          <button
            type="button"
            onClick={() => void dismiss(job.id)}
            className="ml-auto rounded-md px-2 py-0.5 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            {t("jobs.action.dismiss")}
          </button>
        )}
      </div>
    </div>
  );
}
