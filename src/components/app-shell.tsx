import { useEffect, useMemo } from "react";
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
import { useExpand } from "@/stores/expand";
import { cn } from "@/lib/utils";
import { computeProjectProgress, type PipelineProgress, type StepState } from "@/lib/project-progress";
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
function PipelineStepBadge({ state }: { state: StepState }) {
  const styles: Record<StepState["kind"], { ring: string; glyph: string; label: string }> = {
    done:    { ring: "border-success/40 bg-success/10 text-success",                 glyph: "✓", label: "Done" },
    active:  { ring: "border-primary/50 bg-primary/15 text-primary",                 glyph: "•", label: "Active" },
    pending: { ring: "border-border bg-transparent text-muted-foreground/50",         glyph: "○", label: "Pending" },
  };
  const s = styles[state.kind];
  return (
    <span
      aria-label={s.label}
      title={state.detail ?? s.label}
      className={cn("inline-flex h-5 min-w-[20px] items-center justify-center rounded-full border px-1.5 text-[10px] font-medium", s.ring)}
    >
      {s.glyph}
    </span>
  );
}

/** Top-level application chrome: sidebar navigation + header bar. */
export function AppShell() {
  const { t } = useTranslation();
  const bootstrap = useProjects((s) => s.bootstrap);
  const current = useProjects((s) => s.current);
  const hasProject = current !== null;
  const booting = useProjects((s) => s.booting);
  const hydrateJobs = useJobs((s) => s.hydrate);
  const expandPhase = useExpand((s) => s.phase);
  const progress: PipelineProgress | null = useMemo(
    () => (current ? computeProjectProgress(current) : null),
    [current],
  );
  const stepStates: StepState[] | null = useMemo(
    () => (progress ? progress.steps(expandPhase) : null),
    [progress, expandPhase],
  );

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

          {PIPELINE.map(({ to, icon: Icon, key }, i) => {
            const step = stepStates?.[i];
            return hasProject ? (
              <NavLink key={to} to={to} className={({ isActive }) => linkClass(isActive)}>
                <Icon className="h-4 w-4" />
                <span className="flex-1">{t(key)}</span>
                {step ? <PipelineStepBadge state={step} /> : null}
              </NavLink>
            ) : (
              <div
                key={to}
                aria-disabled
                title={t("nav.pipelineLocked")}
                className="flex cursor-not-allowed items-center gap-2.5 rounded-md px-3 py-2 text-sm font-medium text-muted-foreground/40"
              >
                <Icon className="h-4 w-4" />
                <span className="flex-1">{t(key)}</span>
              </div>
            );
          })}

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
