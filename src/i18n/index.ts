import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import en from "./locales/en.json";
import ko from "./locales/ko.json";

/**
 * Lumio internationalization.
 *
 * Resources are bundled at build time (no async loading) so the first paint is
 * already localized. The active language is chosen in this priority order:
 *   1. the value persisted by the settings store (`lumio.lang`)
 *   2. the browser/OS language, if it starts with `ko`
 *   3. `en` (fallback)
 *
 * To add a language: drop a locale file in `./locales`, register it here, and
 * add the code to the language switcher. See docs/13-i18n.md.
 */

const STORAGE_KEY = "lumio.lang";

function detectInitialLanguage(): string {
  const stored = localStorage.getItem(STORAGE_KEY);
  if (stored === "en" || stored === "ko") return stored;
  const nav = navigator.language?.toLowerCase() ?? "";
  return nav.startsWith("ko") ? "ko" : "en";
}

export const SUPPORTED_LANGUAGES = ["en", "ko"] as const;
export type AppLanguage = (typeof SUPPORTED_LANGUAGES)[number];

void i18n.use(initReactI18next).init({
  resources: {
    en: { translation: en },
    ko: { translation: ko },
  },
  lng: detectInitialLanguage(),
  fallbackLng: "en",
  interpolation: { escapeValue: false },
  returnNull: false,
});

/** Persist and apply a language change from anywhere in the app. */
export function changeLanguage(lang: AppLanguage): Promise<unknown> {
  localStorage.setItem(STORAGE_KEY, lang);
  document.documentElement.lang = lang;
  return i18n.changeLanguage(lang);
}

document.documentElement.lang = i18n.language;

export default i18n;
