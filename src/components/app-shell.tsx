import { NavLink, Outlet } from "react-router-dom";
import { useTranslation } from "react-i18next";
import {
  Clapperboard,
  Images,
  Film,
  LayoutDashboard,
  ListMusic,
  Mic,
  MonitorPlay,
  ScrollText,
  Settings,
} from "lucide-react";
import { TokenBadge } from "@/components/header/token-badge";
import { ThemeToggle } from "@/components/header/theme-toggle";
import { LanguageSwitcher } from "@/components/header/language-switcher";
import { cn } from "@/lib/utils";

const NAV = [
  { to: "/", icon: LayoutDashboard, key: "nav.dashboard" },
  { to: "/projects", icon: Clapperboard, key: "nav.projects" },
  { to: "/references", icon: Images, key: "nav.references" },
  { to: "/screenplay", icon: ScrollText, key: "nav.screenplay" },
  { to: "/timeline", icon: Film, key: "nav.timeline" },
  { to: "/voices", icon: Mic, key: "nav.voices" },
  { to: "/music", icon: ListMusic, key: "nav.music" },
  { to: "/render", icon: MonitorPlay, key: "nav.render" },
  { to: "/settings", icon: Settings, key: "nav.settings" },
] as const;

/** Top-level application chrome: sidebar navigation + header bar. */
export function AppShell() {
  const { t } = useTranslation();

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-background text-foreground">
      <aside className="flex w-56 shrink-0 flex-col border-r border-border bg-sidebar">
        <div className="flex items-center gap-2 px-4 py-4">
          <img src="./lumio.svg" alt="" className="h-7 w-7" />
          <div className="leading-tight">
            <div className="text-sm font-semibold">{t("app.name")}</div>
            <div className="text-[11px] text-muted-foreground">{t("app.tagline")}</div>
          </div>
        </div>
        <nav className="flex flex-1 flex-col gap-0.5 p-2">
          {NAV.map(({ to, icon: Icon, key }) => (
            <NavLink
              key={to}
              to={to}
              end={to === "/"}
              className={({ isActive }) =>
                cn(
                  "flex items-center gap-2.5 rounded-md px-3 py-2 text-sm font-medium transition-colors",
                  isActive
                    ? "bg-sidebar-accent text-sidebar-foreground"
                    : "text-muted-foreground hover:bg-sidebar-accent/60 hover:text-sidebar-foreground",
                )
              }
            >
              <Icon className="h-4 w-4" />
              {t(key)}
            </NavLink>
          ))}
        </nav>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 shrink-0 items-center justify-end gap-2 border-b border-border px-4">
          <LanguageSwitcher />
          <ThemeToggle />
          <TokenBadge />
        </header>
        <main className="flex-1 overflow-auto p-6">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
