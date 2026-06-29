import { useTranslation } from "react-i18next";
import type { LucideIcon } from "lucide-react";

/**
 * Lightweight placeholder for routes whose UI is specified in the design docs
 * but not yet implemented. Keeps navigation and layout shippable while each
 * workspace (references, screenplay, timeline, …) is built out.
 */
export function PlaceholderPage({
  icon: Icon,
  titleKey,
  descriptionKey,
}: {
  icon: LucideIcon;
  titleKey: string;
  descriptionKey: string;
}) {
  const { t } = useTranslation();
  return (
    <div className="mx-auto max-w-3xl">
      <div className="flex items-center gap-3">
        <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-accent text-accent-foreground">
          <Icon className="h-5 w-5" />
        </div>
        <div>
          <h1 className="text-xl font-semibold">{t(titleKey)}</h1>
          <p className="text-sm text-muted-foreground">{t(descriptionKey)}</p>
        </div>
      </div>
      <div className="mt-8 rounded-lg border border-dashed border-border p-10 text-center text-sm text-muted-foreground">
        {t("common.empty")}
      </div>
    </div>
  );
}
