import { useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import {
  ChevronRight,
  Clapperboard,
  Film,
  FolderOpen,
  Images,
  ListMusic,
  Mic,
  MonitorPlay,
  Music4,
  Plus,
  ScrollText,
  Sparkles,
  Video,
  Volume2,
  Wand2,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { NewProjectDialog } from "@/components/new-project-dialog";
import { useProjects } from "@/stores/projects";
import { useUsage } from "@/stores/usage";
import {
  deriveProjectStats,
  lightingLabelKey,
  mediumLabelKey,
  schemeLabelKey,
  type Project,
  type ProjectSummary,
  type RenderJobStatus,
  type ShotStatus,
} from "@/lib/project";

/** Quick-entry tiles into the pipeline phases (only meaningful with a project). */
const PHASES = [
  { to: "/references", icon: Images, key: "nav.references" },
  { to: "/screenplay", icon: ScrollText, key: "nav.screenplay" },
  { to: "/shots", icon: Video, key: "nav.shots" },
  { to: "/timeline", icon: Film, key: "nav.timeline" },
  { to: "/voices", icon: Mic, key: "nav.voices" },
  { to: "/music", icon: ListMusic, key: "nav.music" },
  { to: "/render", icon: MonitorPlay, key: "nav.render" },
] as const;

/**
 * Stacked-bar segment order: completion first, then in-flight, then backlog /
 * failure. Drives both the proportional bar and the legend so the eye reads
 * progress left-to-right.
 */
const SHOT_STATUS_ORDER: ShotStatus[] = [
  "ready",
  "generating",
  "queued",
  "failed",
  "draft",
];

/** Tailwind bg class per shot status — semantic OKLCH tokens, no raw color. */
const SHOT_STATUS_BAR: Record<ShotStatus, string> = {
  ready: "bg-success",
  generating: "bg-primary",
  queued: "bg-warning",
  failed: "bg-destructive",
  draft: "bg-muted-foreground/25",
};

const RENDER_STATUS_VARIANT: Record<RenderJobStatus, "success" | "warning" | "destructive" | "secondary"> = {
  done: "success",
  rendering: "warning",
  queued: "secondary",
  failed: "destructive",
};

/** ms → m:ss (or h:mm:ss past an hour). Zero/negative → "0:00". */
function formatRuntime(ms: number): string {
  if (!ms || ms <= 0) return "0:00";
  const totalSec = Math.round(ms / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const ss = s.toString().padStart(2, "0");
  return h > 0 ? `${h}:${m.toString().padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

/**
 * Home view. Project-centric: when a project is open it surfaces a real
 * production overview computed from the project tree (shot-pipeline status,
 * content/media counts, runtime) plus a quick-launch rail; otherwise
 * it offers the most recent projects as quick picks and a path into /projects.
 */
export function DashboardPage() {
  const current = useProjects((s) => s.current);
  const booting = useProjects((s) => s.booting);

  if (booting) return null;
  return current ? <ProjectOpenDashboard project={current} /> : <NoProjectDashboard />;
}

// --- Project open -----------------------------------------------------------

function ProjectOpenDashboard({ project }: { project: Project }) {
  const { t } = useTranslation();
  const stats = useMemo(() => deriveProjectStats(project), [project]);

  return (
    <div className="mx-auto max-w-5xl">
      {/* Title row: name + aspect + medium + recency. */}
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="text-2xl font-semibold">
          {project.name || t("project.untitled")}
        </h1>
        <Badge variant="outline">{project.aspectRatio}</Badge>
        <Badge variant="outline">{t(mediumLabelKey(project.visualDirection.medium))}</Badge>
      </div>
      <p className="mt-1 text-xs text-muted-foreground">
        {t("dashboard.updated", { date: new Date(project.updatedAt).toLocaleString() })}
      </p>

      {project.scenario ? (
        <p className="mt-3 line-clamp-3 text-sm text-muted-foreground">
          {project.scenario}
        </p>
      ) : (
        <p className="mt-3 text-sm italic text-muted-foreground">
          {t("dashboard.noScenario")}
        </p>
      )}

      {/* Production overview grid. */}
      <h2 className="mt-8 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
        {t("dashboard.overview")}
      </h2>
      <div className="mt-3 grid gap-3 lg:grid-cols-2">
        <ShotPipelineCard stats={stats} />
        <ContentCard stats={stats} />
        <MediaCard stats={stats} />
      </div>

      <VisualDirectionCard project={project} />

      {/* Quick-launch rail into the pipeline phases. */}
      <h2 className="mt-8 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
        {t("dashboard.quickLaunch")}
      </h2>
      <div className="mt-3 grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
        {PHASES.map(({ to, icon: Icon, key }) => (
          <Button
            key={to}
            asChild
            variant="outline"
            className="h-auto justify-start py-3 font-normal"
          >
            <Link to={to}>
              <Icon className="h-4 w-4 text-primary" />
              <span className="flex-1 text-left">{t(key)}</span>
              <ChevronRight className="h-4 w-4 opacity-40" />
            </Link>
          </Button>
        ))}
      </div>
    </div>
  );
}

/** Proportional stacked bar of shot statuses + a per-status legend. */
function ShotPipelineCard({
  stats,
}: {
  stats: ReturnType<typeof deriveProjectStats>;
}) {
  const { t } = useTranslation();
  const { totalShots, readyShots, shotsByStatus } = stats;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-sm">
          <Video className="h-4 w-4 text-primary" />
          {t("dashboard.shotPipeline")}
        </CardTitle>
        <CardDescription>
          {totalShots > 0
            ? t("dashboard.shotPipelineReady", { ready: readyShots, total: totalShots })
            : t("dashboard.shotPipelineEmpty")}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {totalShots > 0 ? (
          <>
            {/* Stacked status bar: each segment widths to its share of total shots. */}
            <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-secondary">
              {SHOT_STATUS_ORDER.map((status) => {
                const count = shotsByStatus[status];
                if (count === 0) return null;
                const pct = (count / totalShots) * 100;
                return (
                  <div
                    key={status}
                    className={SHOT_STATUS_BAR[status]}
                    style={{ width: `${pct}%` }}
                    title={`${t(`screenplay.status.${status}`)} · ${count}`}
                  />
                );
              })}
            </div>
            <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 sm:grid-cols-3">
              {SHOT_STATUS_ORDER.map((status) => (
                <div key={status} className="flex items-center gap-1.5 text-xs">
                  <span className={`h-2 w-2 rounded-full ${SHOT_STATUS_BAR[status]}`} />
                  <span className="text-muted-foreground">{t(`screenplay.status.${status}`)}</span>
                  <span className="ml-auto font-medium tabular-nums">{shotsByStatus[status]}</span>
                </div>
              ))}
            </div>
          </>
        ) : (
          <Button asChild size="sm" variant="outline">
            <Link to="/screenplay">{t("nav.screenplay")}</Link>
          </Button>
        )}
      </CardContent>
    </Card>
  );
}

/** Stat tiles for screenplay content + cast. */
function ContentCard({
  stats,
}: {
  stats: ReturnType<typeof deriveProjectStats>;
}) {
  const { t } = useTranslation();
  const tiles = [
    { icon: ScrollText, label: t("dashboard.scenes"), value: stats.sceneCount, to: "/screenplay" },
    { icon: Volume2, label: t("dashboard.dialogue"), value: stats.dialogueLineCount, to: "/screenplay" },
    { icon: Wand2, label: t("dashboard.characters"), value: stats.characterCount, to: "/references" },
    { icon: Mic, label: t("dashboard.voices"), value: stats.voiceCount, to: "/voices" },
  ];
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-sm">
          <ScrollText className="h-4 w-4 text-primary" />
          {t("dashboard.content")}
        </CardTitle>
      </CardHeader>
      <CardContent>
        <div className="grid grid-cols-2 gap-3">
          {tiles.map(({ icon: Icon, label, value, to }) => (
            <Link
              key={label}
              to={to}
              className="flex items-center gap-2.5 rounded-md border border-border bg-background/40 px-3 py-2 transition-colors hover:border-primary/50"
            >
              <Icon className="h-4 w-4 text-muted-foreground" />
              <div className="min-w-0">
                <div className="text-lg font-semibold leading-none tabular-nums">{value}</div>
                <div className="truncate text-xs text-muted-foreground">{label}</div>
              </div>
            </Link>
          ))}
        </div>
      </CardContent>
    </Card>
  );
}

/** Media library breakdown + runtime + last render. */
function MediaCard({
  stats,
}: {
  stats: ReturnType<typeof deriveProjectStats>;
}) {
  const { t } = useTranslation();
  const last = stats.lastRenderJob;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-sm">
          <Images className="h-4 w-4 text-primary" />
          {t("dashboard.media")}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-xs sm:grid-cols-3">
          <MediaCount icon={Images} label={t("dashboard.images")} value={stats.assetsByKind.image} />
          <MediaCount icon={Video} label={t("dashboard.videoClips")} value={stats.assetsByKind.video} />
          <MediaCount icon={Volume2} label={t("dashboard.speech")} value={stats.assetsByKind["audio-speech"]} />
          <MediaCount icon={Music4} label={t("dashboard.music")} value={stats.assetsByKind["audio-music"]} />
          <MediaCount icon={Sparkles} label={t("dashboard.sfx")} value={stats.assetsByKind.sfx} />
          <MediaCount icon={Film} label={t("dashboard.clips", { count: stats.timelineClipCount })} value={stats.timelineClipCount} />
        </div>
        <div className="flex items-center justify-between border-t border-border pt-3 text-xs">
          <span className="text-muted-foreground">{t("dashboard.runtime")}</span>
          <span className="font-medium tabular-nums">{formatRuntime(stats.runtimeMs)}</span>
        </div>
        {last && (
          <div className="flex items-center justify-between border-t border-border pt-3 text-xs">
            <span className="text-muted-foreground">{t("dashboard.lastRender")}</span>
            <Badge variant={RENDER_STATUS_VARIANT[last.status]}>
              {t(`dashboard.renderStatus.${last.status}`)}
            </Badge>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function MediaCount({
  icon: Icon,
  label,
  value,
}: {
  icon: typeof Images;
  label: string;
  value: number;
}) {
  return (
    <div className="flex items-center gap-1.5">
      <Icon className="h-3.5 w-3.5 text-muted-foreground" />
      <span className="text-muted-foreground">{label}</span>
      <span className="ml-auto font-medium tabular-nums">{value}</span>
    </div>
  );
}


/** Read-only visual-direction summary — badges for the compiled aesthetic. */
function VisualDirectionCard({ project }: { project: Project }) {
  const { t } = useTranslation();
  const v = project.visualDirection;
  return (
    <Card className="mt-3">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-sm">
          <Sparkles className="h-4 w-4 text-primary" />
          {t("dashboard.visualDirection")}
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-wrap gap-1.5">
        <Badge variant="secondary">{t(mediumLabelKey(v.medium))}</Badge>
        <Badge variant="outline">{t(schemeLabelKey(v.palette.scheme))}</Badge>
        <Badge variant="outline">{t(lightingLabelKey(v.lighting))}</Badge>
        {v.mood.map((m) => (
          <Badge key={m} variant="outline" className="text-muted-foreground">{m}</Badge>
        ))}
        <Button asChild size="sm" variant="ghost" className="ml-auto h-7 px-2 text-xs">
          <Link to="/style">
            {t("style.title")}
            <ChevronRight className="h-3.5 w-3.5" />
          </Link>
        </Button>
      </CardContent>
    </Card>
  );
}

// --- No project -------------------------------------------------------------

function NoProjectDashboard() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const hasApiKey = useUsage((s) => s.hasApiKey);
  const list = useProjects((s) => s.list);
  const open = useProjects((s) => s.open);
  const [dialogOpen, setDialogOpen] = useState(false);

  // Most-recent first by updatedAt; surface the top two as quick picks.
  const recent = useMemo(
    () =>
      [...list]
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .slice(0, 2),
    [list],
  );

  async function handleOpen(id: string) {
    await open(id);
    navigate("/");
  }

  return (
    <div className="mx-auto max-w-5xl">
      <div>
        <h1 className="text-2xl font-semibold">{t("app.name")}</h1>
        <p className="mt-1 text-muted-foreground">{t("app.tagline")}</p>
      </div>

      <div className="mt-8 grid gap-3 lg:grid-cols-3">
        {/* Start a project — primary CTA. */}
        <Card className="lg:col-span-1">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-sm">
              <Plus className="h-4 w-4 text-primary" />
              {t("dashboard.startProject")}
            </CardTitle>
            <CardDescription>{t("dashboard.startProjectDescription")}</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-wrap gap-2">
            <Button size="sm" onClick={() => setDialogOpen(true)}>
              <Plus />
              {t("project.switcher.new")}
            </Button>
            <Button asChild size="sm" variant="outline">
              <Link to="/projects">
                <FolderOpen />
                {t("project.switcher.manage")}
              </Link>
            </Button>
          </CardContent>
        </Card>

        {/* API-key readiness — collapses to a thin status line when ready. */}
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-sm">
              {hasApiKey ? t("dashboard.ready") : t("dashboard.setUp")}
            </CardTitle>
            <CardDescription>
              {hasApiKey
                ? t("dashboard.readyDescription")
                : t("dashboard.setUpDescription")}
            </CardDescription>
          </CardHeader>
          {!hasApiKey && (
            <CardContent>
              <Button asChild size="sm" variant="outline">
                <Link to="/settings">{t("nav.settings")}</Link>
              </Button>
            </CardContent>
          )}
        </Card>

        {/* Recent projects — quick-pick, with a path to full management. */}
        {recent.length > 0 ? (
          <Card className="lg:col-span-1">
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-sm">
                <Clapperboard className="h-4 w-4 text-primary" />
                {t("dashboard.recentProjects")}
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-2">
              {recent.map((p) => (
                <RecentProjectRow key={p.id} project={p} onOpen={() => handleOpen(p.id)} />
              ))}
              <Button asChild size="sm" variant="ghost" className="h-7 w-full justify-between px-2 text-xs">
                <Link to="/projects">
                  {t("dashboard.manageAll")}
                  <ChevronRight className="h-3.5 w-3.5" />
                </Link>
              </Button>
            </CardContent>
          </Card>
        ) : (
          <Card className="flex items-center justify-center bg-muted/30 lg:col-span-1">
            <CardContent className="p-5 text-center text-sm text-muted-foreground">
              {t("dashboard.recentProjectsEmpty")}
            </CardContent>
          </Card>
        )}
      </div>

      <NewProjectDialog open={dialogOpen} onOpenChange={setDialogOpen} />
    </div>
  );
}

function RecentProjectRow({
  project,
  onOpen,
}: {
  project: ProjectSummary;
  onOpen: () => void;
}) {
  const { t } = useTranslation();
  return (
    <button
      onClick={onOpen}
      className="flex w-full items-center gap-2.5 rounded-md border border-border bg-background/40 px-3 py-2 text-left transition-colors hover:border-primary/50"
    >
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-medium">
          {project.name || t("project.untitled")}
        </div>
        <div className="truncate text-xs text-muted-foreground">
          {project.scenario || t("project.noScenario")}
        </div>
      </div>
      <Badge variant="outline" className="shrink-0">{project.aspectRatio}</Badge>
    </button>
  );
}
