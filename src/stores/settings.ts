import { create } from "zustand";
import { changeLanguage, type AppLanguage } from "@/i18n";

export type ThemeMode = "dark" | "light";

const THEME_KEY = "lumio.theme";

function resolveInitialTheme(): ThemeMode {
  const stored = localStorage.getItem(THEME_KEY);
  if (stored === "dark" || stored === "light") return stored;
  // Lumio is dark-first; default to dark unless the user explicitly prefers
  // light at the OS level.
  return window.matchMedia?.("(prefers-color-scheme: light)").matches ? "light" : "dark";
}

function applyTheme(mode: ThemeMode) {
  const root = document.documentElement;
  root.classList.toggle("dark", mode === "dark");
  root.classList.toggle("light", mode === "light");
}

interface SettingsState {
  theme: ThemeMode;
  language: AppLanguage;
  setTheme: (mode: ThemeMode) => void;
  toggleTheme: () => void;
  setLanguage: (lang: AppLanguage) => void;
  hydrate: () => void;
}

export const useSettings = create<SettingsState>((set, get) => ({
  theme: resolveInitialTheme(),
  language: (localStorage.getItem("lumio.lang") as AppLanguage) ?? "en",

  setTheme(mode) {
    localStorage.setItem(THEME_KEY, mode);
    applyTheme(mode);
    set({ theme: mode });
  },

  toggleTheme() {
    get().setTheme(get().theme === "dark" ? "light" : "dark");
  },

  async setLanguage(lang) {
    await changeLanguage(lang);
    set({ language: lang });
  },

  // Re-apply the theme class on first mount (the <html> class may be stale if
  // React hydrated after the initial inline class).
  hydrate() {
    applyTheme(get().theme);
  },
}));

// Apply immediately at module load so there is no flash of the wrong theme.
applyTheme(resolveInitialTheme());
