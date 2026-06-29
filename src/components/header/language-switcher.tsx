import { useTranslation } from "react-i18next";
import { Languages, Check } from "lucide-react";
import { useSettings } from "@/stores/settings";
import { SUPPORTED_LANGUAGES, type AppLanguage } from "@/i18n";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

const LABELS: Record<AppLanguage, string> = {
  en: "language.en",
  ko: "language.ko",
};

/** Switches the UI language between the supported locales. */
export function LanguageSwitcher() {
  const { t } = useTranslation();
  const language = useSettings((s) => s.language);
  const setLanguage = useSettings((s) => s.setLanguage);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" aria-label={t("language.label")}>
          <Languages />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {SUPPORTED_LANGUAGES.map((lang) => (
          <DropdownMenuItem
            key={lang}
            onClick={() => void setLanguage(lang)}
            className="justify-between"
          >
            {t(LABELS[lang])}
            {language === lang && <Check />}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
