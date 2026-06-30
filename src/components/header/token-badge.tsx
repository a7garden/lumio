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
 * Reflects the freshest known remaining quota (live Token Plan value or a
 * local estimate). See docs/12-billing-and-usage.md and src/stores/usage.ts.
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

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          className={cn(isLow && "border-destructive text-destructive")}
        >
          <Coins />
          {fraction === null ? (
            ledgerSpentUsd > 0 ? (
              `~$${ledgerSpentUsd.toFixed(2)} spent`
            ) : (
              t("header.tokenBadge.estimating")
            )
          ) : (
            t("header.tokenBadge.remaining", { percent: Math.round(fraction * 100) })
          )}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        <DropdownMenuLabel>
          {remains?.live ? t("header.tokenBadge.tokenPlan") : t("header.tokenBadge.estimating")}
        </DropdownMenuLabel>
        {remains?.window && (
          <div className="px-2 pb-1 text-xs text-muted-foreground">
            {t("header.tokenBadge.windowLabel", {
              start: new Date(remains.window.start).toLocaleTimeString(),
              end: new Date(remains.window.end).toLocaleTimeString(),
            })}
          </div>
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
