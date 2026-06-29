import { useTranslation } from "react-i18next";
import { Moon, Sun } from "lucide-react";
import { useSettings } from "@/stores/settings";
import { Button } from "@/components/ui/button";

/** Cycles between light and dark themes. */
export function ThemeToggle() {
  const { t } = useTranslation();
  const theme = useSettings((s) => s.theme);
  const toggleTheme = useSettings((s) => s.toggleTheme);

  return (
    <Button
      variant="ghost"
      size="icon"
      onClick={toggleTheme}
      aria-label={t("theme.toggle")}
      title={t("theme.toggle")}
    >
      {theme === "dark" ? <Sun /> : <Moon />}
    </Button>
  );
}
