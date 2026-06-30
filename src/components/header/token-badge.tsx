import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { Coins, RefreshCw, TriangleAlert } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { useUsage } from "@/stores/usage";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

/**
 * Always-visible token/quota badge in the app header.
 *
 * Shows subscription plan quota (live from Token/Coding Plan API) with
 * per-service lanes, or the local ledger estimate as fallback.
 */
export function TokenBadge() {
  const { t } = useTranslation();
  const { hasApiKey, remains, refresh, ledgerSpentUsd } = useUsage();
  const navigate = useNavigate();
  useEffect(() => {
    void refresh();
  }, [refresh]);

  if (!hasApiKey) {
    return (
      <Button variant="outline" size="sm" onClick={() => navigate("/settings")}>
        <TriangleAlert />
        {t("header.tokenBadge.noKey")}
      </Button>
    );
  }

  const fraction = remains?.remainingFraction ?? null;
  const isLow = fraction !== null && fraction < 0.15;
  const live = remains?.live ?? false;
  const planName = remains?.planName;
  const primaryLabel = remains?.primaryLabel;
  const services = remains?.services ?? [];
  const fetchError = remains?.error;

  // Build the badge label text. When the live fetch failed we surface the
  // reason (e.g. "Quota API: invalid credentials") so the user knows *why*
  // the badge is still showing the placeholder instead of a generic
  // "estimating" string.
  const badgeLabel = live
    ? primaryLabel
      ? `${planName ? `${planName} · ` : ""}${primaryLabel}`
      : planName
        ? planName
        : fraction !== null
          ? t("header.tokenBadge.remaining", { percent: Math.round(fraction * 100) })
          : t("header.tokenBadge.estimating")
    : fetchError
      ? t("header.tokenBadge.quotaApiError", { error: fetchError })
      : ledgerSpentUsd > 0
        ? `~$${ledgerSpentUsd.toFixed(2)} spent`
        : t("header.tokenBadge.estimating");

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          className={cn(isLow && "border-destructive text-destructive")}
        >
          <Coins />
          {badgeLabel}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-72">
        <DropdownMenuLabel className="flex flex-col gap-0.5">
          {live ? (
            <>
              {planName && (
                <span className="text-xs font-normal text-muted-foreground">
                  {planName}
                </span>
              )}
              <span>{primaryLabel ?? t("header.tokenBadge.tokenPlan")}</span>
            </>
          ) : fetchError ? (
            <span className="text-destructive">
              {t("header.tokenBadge.quotaApiError", { error: fetchError })}
            </span>
          ) : (
            <span>{t("header.tokenBadge.estimating")}</span>
          )}
        </DropdownMenuLabel>

        {/* Service lanes */}
        {services.length > 0 && (
          <>
            <DropdownMenuSeparator />
            {services.map((svc, i) => (
              <div
                key={i}
                className="flex items-center justify-between px-3 py-1.5 text-xs"
              >
                <div className="flex flex-col gap-0.5 min-w-0 mr-3">
                  <span className="truncate font-medium">{svc.label}</span>
                  <span className="text-muted-foreground text-[10px]">
                    {svc.windowType}
                    {svc.timeRange ? ` · ${svc.timeRange}` : ""}
                  </span>
                </div>
                <div className="flex flex-col items-end gap-0.5 shrink-0">
                  {svc.isUnlimited ? (
                    <span className="text-xs text-muted-foreground">Unlimited</span>
                  ) : (
                    <>
                      <span className="font-mono tabular-nums">
                        {svc.usage.toLocaleString()} / {svc.limit.toLocaleString()}
                      </span>
                      <span className="text-muted-foreground text-[10px]">
                        {svc.resetDescription}
                      </span>
                    </>
                  )}
                </div>
              </div>
            ))}
          </>
        )}

        {/* Ledger fallback when no live data */}
        {!live && ledgerSpentUsd > 0 && (
          <>
            <DropdownMenuSeparator />
            <div className="px-3 py-1.5 text-xs text-muted-foreground">
              {t("header.tokenBadge.ledgerSpent", { amount: ledgerSpentUsd.toFixed(2) })}
            </div>
          </>
        )}

        {/* Window timer */}
        {remains?.window && live && (
          <>
            <DropdownMenuSeparator />
            <div className="px-3 py-1.5 text-xs text-muted-foreground">
              {t("header.tokenBadge.windowLabel", {
                start: new Date(remains.window.start).toLocaleTimeString(),
                end: new Date(remains.window.end).toLocaleTimeString(),
              })}
            </div>
          </>
        )}

        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={() => void refresh()}>
          <RefreshCw />
          {t("header.tokenBadge.refresh")}
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => navigate("/settings")}>
          {t("header.tokenBadge.openSettings")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
