import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { History, Loader2, RotateCcw } from "lucide-react";
import { useProjects } from "@/stores/projects";
import { savepointLog, type Savepoint } from "@/lib/project";
import { restore as restoreSavepoint } from "@/lib/savepoints";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

/** History route — list savepoints (newest first) and offer a per-row
 *  restore action. Restore is user-initiated by design (docs/17 §Atomicity).
 */
export function HistoryPage() {
  const { t, i18n } = useTranslation();
  const current = useProjects((s) => s.current);
  const reopen = useProjects((s) => s.open);
  const [savepoints, setSavepoints] = useState<Savepoint[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!current) return;
    try {
      setError(null);
      const log = await savepointLog(current.id);
      setSavepoints(log);
    } catch (e) {
      setError(errMessage(e));
      setSavepoints([]);
    }
  }, [current]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const handleRestore = useCallback(
    async (id: string) => {
      if (!current) return;
      setBusyId(id);
      setError(null);
      try {
        await restoreSavepoint(current.id, id);
        // Re-open the project so store_open loads the post-checkout partials
        // back into the in-memory Project store.
        await reopen(current.id);
        await refresh();
      } catch (e) {
        setError(t("history.restoreFailed", { error: errMessage(e) }));
      } finally {
        setBusyId(null);
      }
    },
    [current, refresh, reopen, t],
  );

  if (!current) {
    return (
      <div className="mx-auto max-w-4xl">
        <Card>
          <CardHeader>
            <CardTitle>{t("nav.history")}</CardTitle>
            <CardDescription>{t("nav.pipelineLocked")}</CardDescription>
          </CardHeader>
        </Card>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-3xl">
      <div className="flex items-center gap-3">
        <History className="h-6 w-6 text-muted-foreground" />
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">
            {t("history.title")}
          </h1>
          <p className="text-sm text-muted-foreground">{t("history.subtitle")}</p>
        </div>
      </div>

      {error && (
        <p className="mt-4 text-sm text-destructive" role="alert">
          {error}
        </p>
      )}

      <div className="mt-6">
        {savepoints === null ? (
          <Card>
            <CardContent className="flex items-center gap-2 py-6 text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" />
              <span>{t("common.loading")}</span>
            </CardContent>
          </Card>
        ) : savepoints.length === 0 ? (
          <Card>
            <CardContent className="py-6 text-sm text-muted-foreground">
              {t("history.empty")}
            </CardContent>
          </Card>
        ) : (
          <ul className="flex flex-col gap-2">
            {savepoints.map((sp, idx) => (
              <li key={sp.id}>
                <Card>
                  <CardContent className="flex items-start gap-3 py-4">
                    <div className="flex-1 min-w-0">
                      <div className="flex flex-wrap items-baseline gap-2">
                        <span className="font-medium">{sp.label}</span>
                        {idx === 0 && (
                          <span className="rounded-full bg-primary/15 px-2 py-0.5 text-xs text-primary">
                            {t("history.currentBadge")}
                          </span>
                        )}
                      </div>
                      <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
                        <span>
                          {t("history.committedAt")}:{" "}
                          <time dateTime={sp.time}>
                            {formatTime(sp.time, i18n.language)}
                          </time>
                        </span>
                        <span className="font-mono">
                          {t("history.commitHash")}: {sp.id.slice(0, 7)}
                        </span>
                      </div>
                    </div>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={busyId === sp.id || idx === 0}
                      onClick={() => handleRestore(sp.id)}
                      title={
                        idx === 0
                          ? t("history.currentBadge")
                          : t("history.restore")
                      }
                    >
                      {busyId === sp.id ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <RotateCcw className="h-4 w-4" />
                      )}
                      <span className="ml-1.5">{t("history.restore")}</span>
                    </Button>
                  </CardContent>
                </Card>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function errMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function formatTime(iso: string, lang: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  try {
    return d.toLocaleString(lang);
  } catch {
    return iso;
  }
}
