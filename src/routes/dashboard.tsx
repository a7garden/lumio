import { useTranslation } from "react-i18next";
import { Sparkles } from "lucide-react";
import { useUsage } from "@/stores/usage";

/** Landing view: project overview and quick-start. */
export function DashboardPage() {
  const { t } = useTranslation();
  const hasApiKey = useUsage((s) => s.hasApiKey);

  return (
    <div className="mx-auto max-w-4xl">
      <div className="flex items-center gap-3">
        <Sparkles className="h-6 w-6 text-primary" />
        <h1 className="text-2xl font-semibold">{t("app.name")}</h1>
      </div>
      <p className="mt-1 text-muted-foreground">{t("app.tagline")}</p>

      <div className="mt-8 grid gap-4 sm:grid-cols-2">
        <div className="rounded-lg border border-border bg-card p-5">
          <h2 className="text-sm font-semibold text-card-foreground">MiniMax</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Hailuo video, image-01, speech &amp; music-2.6, orchestrated by M3.
          </p>
        </div>
        <div className="rounded-lg border border-border bg-card p-5">
          <h2 className="text-sm font-semibold text-card-foreground">
            {hasApiKey ? "Ready" : "Set up"}
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {hasApiKey
              ? "Your API key is configured — start a new project."
              : "Add your MiniMax API key in Settings to begin."}
          </p>
        </div>
      </div>
    </div>
  );
}
