import { useEffect } from "react";
import { NavLink, Outlet } from "react-router-dom";
import { useTranslation } from "react-i18next";
import {
  Images,
  Film,
  LayoutDashboard,
  Palette,
  Loader2,
  ListMusic,
  Mic,
  MonitorPlay,
  ScrollText,
  Settings,
  Video,
} from "lucide-react";
import { TokenBadge } from "@/components/header/token-badge";
import { ThemeToggle } from "@/components/header/theme-toggle";
import { LanguageSwitcher } from "@/components/header/language-switcher";
import { ProjectSwitcher } from "@/components/header/project-switcher";
import { NotificationBell } from "@/components/notification/notification-center";
import { JobToast } from "@/components/notification/job-toast";
import { useJobs } from "@/stores/jobs";
import { useProjects } from "@/stores/projects";
import { cn } from "@/lib/utils";
/**
 * Pipeline phases. These only make sense in the context of an open project, so
 * when none is selected they render as inert, muted placeholders (discovery
 * without navigation) while each route's own `<NoProject/>` remains as a safety
 * net for direct hash access.
 */
const PIPELINE = [
  { to: "/style", icon: Palette, key: "nav.style" },
  { to: "/references", icon: Images, key: "nav.references" },
  { to: "/screenplay", icon: ScrollText, key: "nav.screenplay" },
  { to: "/shots", icon: Video, key: "nav.shots" },
  { to: "/timeline", icon: Film, key: "nav.timeline" },
  { to: "/voices", icon: Mic, key: "nav.voices" },
  { to: "/music", icon: ListMusic, key: "nav.music" },
  { to: "/render", icon: MonitorPlay, key: "nav.render" },
] as const;

function linkClass(active: boolean) {
  return cn(
    "flex items-center gap-2.5 rounded-md px-3 py-2 text-sm font-medium transition-colors",
    active
      ? "bg-sidebar-accent text-sidebar-foreground"
      : "text-muted-foreground hover:bg-sidebar-accent/60 hover:text-sidebar-foreground",
  );
}

/** Top-level application chrome: sidebar navigation + header bar. */
export function AppShell() {
  const { t } = useTranslation();
  const bootstrap = useProjects((s) => s.bootstrap);
  const hasProject = useProjects((s) => s.current !== null);
  const booting = useProjects((s) => s.booting);
  const hydrateJobs = useJobs((s) => s.hydrate);

  // Load the project list and restore the last-opened project on app start.
  useEffect(() => {
    void bootstrap();
    void hydrateJobs();
  }, [bootstrap, hydrateJobs]);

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
        <nav className="flex flex-1 flex-col gap-0.5 overflow-y-auto p-2">
          <NavLink to="/" end className={({ isActive }) => linkClass(isActive)}>
            <LayoutDashboard className="h-4 w-4" />
            {t("nav.dashboard")}
          </NavLink>

          <div className="mt-3 px-3 text-[11px] font-medium uppercase tracking-wide text-muted-foreground/70">
            {t("nav.pipeline")}
          </div>

          {PIPELINE.map(({ to, icon: Icon, key }) =>
            hasProject ? (
              <NavLink key={to} to={to} className={({ isActive }) => linkClass(isActive)}>
                <Icon className="h-4 w-4" />
                {t(key)}
              </NavLink>
            ) : (
              <div
                key={to}
                aria-disabled
                title={t("nav.pipelineLocked")}
                className="flex cursor-not-allowed items-center gap-2.5 rounded-md px-3 py-2 text-sm font-medium text-muted-foreground/40"
              >
                <Icon className="h-4 w-4" />
                {t(key)}
              </div>
            ),
          )}

          <div className="flex-1" />

          <NavLink
            to="/settings"
            className={({ isActive }) => linkClass(isActive)}
          >
            <Settings className="h-4 w-4" />
            {t("nav.settings")}
          </NavLink>
        </nav>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 shrink-0 items-center justify-between gap-2 border-b border-border px-3">
          <ProjectSwitcher />
          <div className="flex items-center gap-2">
            <NotificationBell />
            <LanguageSwitcher />
            <ThemeToggle />
            <TokenBadge />
          </div>
        </header>
        <main className="flex-1 overflow-auto p-6">
          {booting ? (
            <div className="flex h-full items-center justify-center">
              <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
            </div>
          ) : (
            <Outlet />
          )}
        </main>
      </div>
      <JobToast />
    </div>
  );
}
