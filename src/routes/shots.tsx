import { useEffect, useState } from "react";
import { NoProject } from "@/components/no-project";
import { compileCharacterShotBrief } from "@/lib/lookdev-brief";
import { useTranslation } from "react-i18next";
import { convertFileSrc } from "@tauri-apps/api/core";
import { Film, ImageIcon, Link2, Loader2, Trash2, User, Video } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { ImageLightbox } from "@/components/image-lightbox";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useProjects } from "@/stores/projects";
import { useJobs } from "@/stores/jobs";
import { allShots, updateShotInProject } from "@/lib/screenplay";
import { onVideoTaskChanged, type VideoTask } from "@/lib/tauri";
import { generateAndPersistImage } from "@/lib/assets";
import {
  buildShotPrompt,
  effectiveMode,
  findScene,
  generateShotClip,
  previousShot,
  type ShotProgress,
} from "@/lib/video";
import type {
  Character,
  Project,
  Shot,
  ShotChaining,
  ShotMode,
  ShotStatus,
} from "@/lib/project";
import { errorMessage } from "@/lib/errors";

const PROGRESS_LABEL: Record<ShotProgress, string> = {
  queued: "screenplay.status.queued",
  generating: "screenplay.status.generating",
  downloading: "video.downloading",
};

const MODES: ShotMode[] = ["t2v", "i2v", "fl2v", "s2v"];
const CHAINS: ShotChaining[] = ["none", "i2v", "fl2v"];

/** Shots workspace: generate a video clip per shot (docs/05 §4). */
/**
 * Module-level subscription to `minimax://video-task` events. Maps an
 * event to the matching shot row in the open project, updates shot
 * status / clipAssetId, and persists. Mounted by `ShotsPage`.
 */
function useVideoTaskSubscription() {
  const mutate = useProjects((s) => s.mutateCurrent);
  const persist = useProjects((s) => s.persistCurrent);
  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | null = null;
    (async () => {
      try {
        const handle = await onVideoTaskChanged((task) => {
          if (cancelled) return;
          const status = map_video_status(task.status);
          if (!status) return;
          mutate((p) => {
            const proj = p;
            let found = false;
            for (const act of proj.screenplay.acts) {
              for (const scene of act.scenes) {
                for (const shot of scene.shots) {
                  if (shot.taskId === task.taskId) {
                    shot.status = status;
                    if (status === "ready" && task.assetId) {
                      shot.clipAssetId = task.assetId;
                    }
                    found = true;
                  }
                }
              }
            }
            if (!found) return proj;
            return { ...proj };
          });
          void persist();
        });
        unlisten = handle;
      } catch {
        // Tauri backend unavailable — silent no-op.
      }
    })();
    return () => {
      cancelled = true;
      if (unlisten) unlisten();
    };
  }, [mutate, persist]);
}

function map_video_status(s: VideoTask["status"]): ShotStatus | null {
  switch (s) {
    case "Preparing":
    case "Queueing":
      return "queued";
    case "Processing":
      return "generating";
    case "Success":
      return "ready";
    case "Fail":
      return "failed";
  }
}

/**
 * Fallback sync: walk the background-jobs catalog for any video job whose
 * `taskId` matches a shot in the current project, and reflect its status
 * onto the shot row. Complements `useVideoTaskSubscription`: events fired
 * while the user is on a different route are recovered on return.
 */
function useVideoJobCatalogSync() {
  const mutate = useProjects((s) => s.mutateCurrent);
  const persist = useProjects((s) => s.persistCurrent);
  const jobsState = useJobs((s) => s);
  // Re-derive on every catalog mutation. The selector returns a tuple
  // shaped so React's referential equality collapses no-op runs.
  const videoJobs: import("@/lib/tauri").Job[] = jobsState.order
    .map((id: string) => jobsState.byId[id])
    .filter((j): j is import("@/lib/tauri").Job => !!j && j.kind === "video" && !!j.refs.taskId);
  useEffect(() => {
    if (videoJobs.length === 0) return;
    mutate((p) => {
      let touched = false;
      for (const job of videoJobs) {
        const taskId = job.refs.taskId!;
        const status = catalog_status_to_shot(job.status);
        if (!status) continue;
        for (const act of p.screenplay.acts) {
          for (const scene of act.scenes) {
            for (const shot of scene.shots) {
              if (shot.taskId !== taskId) continue;
              if (shot.status === status) continue;
              shot.status = status;
              if (status === "ready" && job.result.assetId) {
                shot.clipAssetId = job.result.assetId;
              }
              touched = true;
            }
          }
        }
      }
      return touched ? { ...p } : p;
    });
    void persist();
  }, [videoJobs, mutate, persist]);
}

function catalog_status_to_shot(s: import("@/lib/tauri").JobStatus): ShotStatus | null {
  switch (s) {
    case "queued":
      return "queued";
    case "running":
      return "generating";
    case "succeeded":
      return "ready";
    case "failed":
    case "cancelled":
      return "failed";
  }
  return null;
}

export function ShotsPage() {
  useVideoTaskSubscription();
  useVideoJobCatalogSync();
  const current = useProjects((s) => s.current);
  const { t } = useTranslation();
  if (!current) return <NoProject titleKey="video.noProjectTitle" descriptionKey="video.noProjectDescription" />;

  const shots = allShots(current.screenplay);
  return (
    <div className="mx-auto max-w-4xl">
      <div className="flex items-center gap-3">
        <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-accent text-accent-foreground">
          <Film className="h-5 w-5" />
        </div>
        <div>
          <h1 className="text-xl font-semibold">{t("video.title")}</h1>
          <p className="text-sm text-muted-foreground">{t("video.subtitle")}</p>
        </div>
      </div>

      {shots.length === 0 ? (
        <div className="mt-6 rounded-lg border border-dashed border-border p-10 text-center text-sm text-muted-foreground">
          {t("video.empty")}
        </div>
      ) : (
        <div className="mt-6 flex flex-col gap-3">
          {shots.map((shot) => (
            <ShotVideoCard key={shot.id} project={current} shot={shot} />
          ))}
        </div>
      )}
    </div>
  );
}

function ShotVideoCard({ project, shot }: { project: Project; shot: Shot }) {
  const { t } = useTranslation();
  const mutate = useProjects((s) => s.mutateCurrent);
  const persist = useProjects((s) => s.persistCurrent);
  const [prompt, setPrompt] = useState(shot.prompt || buildShotPrompt(shot));
  const [progress, setProgress] = useState<ShotProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [frameBusy, setFrameBusy] = useState<"key" | "last" | null>(null);

  const prevShot = previousShot(project, shot);
  const scene = findScene(project, shot.sceneId);
  const character = shot.subjectRefAssetId
    ? project.lookDev.characters.find((c) => c.subjectRefAssetId === shot.subjectRefAssetId)
    : undefined;
  const mode = effectiveMode(shot, {
    prevShot,
    sceneEnvSeedAssetId: scene?.environmentSeedAssetId,
  });
  const busy = progress !== null;
  const clip = shot.clipAssetId
    ? project.assets.find((a) => a.id === shot.clipAssetId)
    : undefined;

  function patch(p: Partial<Shot>) {
    mutate((proj) => updateShotInProject(proj, shot.id, p));
  }

  async function commit(p: Partial<Shot>) {
    patch(p);
    await persist();
  }

  // Track generation progress per shot. The backend pushes events for
  // each status transition via `onVideoTaskChanged`; we apply the new
  // state to the shot row and persist project.json. Subscribed once per
  // mount via the module-level helper `subscribeShotVideoTasks`.
  async function generate() {
    setError(null);
    setProgress("queued");
    try {
      patch({ prompt, status: "queued" });
      await persist();

      const result = await generateShotClip(project.id, shot, {
        project,
        prompt,
        onProgress: setProgress,
        // Chaining extracts a frame mid-generation; flush it to the on-disk
        // store so the backend can resolve it.
        onAssetsCreated: async (assets) => {
          mutate((p) => ({ ...p, assets: [...p.assets, ...assets] }));
          await persist();
        },
      });

      const { taskId, newAssets } = result;
      // Persist taskId on the shot so the event handler can correlate.
      patch({ taskId });
      if (newAssets.length > 0) {
        mutate((p) => ({ ...p, assets: [...p.assets, ...newAssets] }));
        await persist();
      }
      // The backend `trackVideoTask` was invoked from inside `generateShotClip`
      // and will now drive the rest of the lifecycle. Re-enable the button
      // immediately; the subscription updates state as events arrive.
      setProgress("generating");
    } catch (err) {
      setError(errorMessage(err));
      patch({ status: "failed" });
      setProgress(null);
    }
  }

  async function generateKeyFrame() {
    setFrameBusy("key");
    setError(null);
    try {
      const p = keyFramePrompt(shot, scene, project.aspectRatio, character);
      const asset = await generateAndPersistImage(project.id, p, {
        endpoint: "/v1/image_generation",
        model: "image-01",
      }, { aspectRatio: project.aspectRatio });
      await commit({ keyFrameAssetId: asset.id, mode: shot.mode === "t2v" ? "i2v" : shot.mode });
      mutate((proj) => ({ ...proj, assets: [...proj.assets, asset] }));
      await persist();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setFrameBusy(null);
    }
  }

  async function generateLastFrame() {
    setFrameBusy("last");
    setError(null);
    try {
      const p = `${keyFramePrompt(shot, scene, project.aspectRatio, character)} End pose, final frame.`;
      const asset = await generateAndPersistImage(project.id, p, {
        endpoint: "/v1/image_generation",
        model: "image-01",
      }, { aspectRatio: project.aspectRatio });
      await commit({ lastFrameAssetId: asset.id });
      mutate((proj) => ({ ...proj, assets: [...proj.assets, asset] }));
      await persist();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setFrameBusy(null);
    }
  }

  const needsSubject = mode === "s2v" || shot.mode === "s2v";
  const needsKeyFrame = mode === "i2v" || mode === "fl2v" || shot.mode === "i2v" || shot.mode === "fl2v";
  const needsLastFrame = mode === "fl2v" || shot.mode === "fl2v";

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex items-center justify-between gap-2">
          <CardTitle className="flex items-center gap-2 text-sm">
            {shot.shotType && <Badge variant="outline">{shot.shotType}</Badge>}
            <span className="text-muted-foreground">
              {t("video.shot")} {shot.index}
            </span>
          </CardTitle>
          <div className="flex items-center gap-1.5">
            <Badge variant="secondary">{t(`screenplay.mode.${mode}`)}</Badge>
            {shot.chaining !== "none" && (
              <Badge variant="outline" className="gap-1">
                <Link2 className="h-3 w-3" />
                {t(`video.chaining.${shot.chaining}`)}
              </Badge>
            )}
            <Badge variant={shot.status === "ready" ? "success" : "outline"}>
              {t(`screenplay.status.${shot.status}`)}
            </Badge>
          </div>
        </div>
        <CardDescription className="line-clamp-2">{shot.description}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {clip && (
          <video
            src={convertFileSrc(clip.path)}
            controls
            className="w-full rounded-md border border-border"
          />
        )}

        <div className="grid gap-3 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`mode-${shot.id}`}>{t("video.mode")}</Label>
            <Select
              value={shot.mode}
              onValueChange={(v) => void commit({ mode: v as ShotMode })}
            >
              <SelectTrigger id={`mode-${shot.id}`}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {MODES.map((m) => (
                  <SelectItem key={m} value={m}>
                    {t(`screenplay.mode.${m}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`chain-${shot.id}`}>{t("video.chaining.label")}</Label>
            <Select
              value={shot.chaining}
              onValueChange={(v) => void commit({ chaining: v as ShotChaining })}
              disabled={!prevShot?.clipAssetId && shot.chaining === "none"}
            >
              <SelectTrigger id={`chain-${shot.id}`}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {CHAINS.map((c) => (
                  <SelectItem key={c} value={c} disabled={c !== "none" && !prevShot?.clipAssetId}>
                    {t(`video.chaining.${c}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {shot.chaining !== "none" && !prevShot?.clipAssetId && (
              <p className="text-xs text-muted-foreground">{t("video.chaining.noPrevClip")}</p>
            )}
          </div>
        </div>

        {needsSubject && (
          <SubjectRefPicker project={project} shot={shot} onChange={(id) => void commit({ subjectRefAssetId: id })} />
        )}

        {needsKeyFrame && (
          <FrameField
            label={t("video.keyFrame")}
            assetId={shot.keyFrameAssetId}
            project={project}
            busy={frameBusy === "key"}
            onGenerate={generateKeyFrame}
            onClear={() => void commit({ keyFrameAssetId: undefined })}
            onPick={(id) => void commit({ keyFrameAssetId: id })}
            t={t}
          />
        )}

        {needsLastFrame && (
          <FrameField
            label={t("video.lastFrame")}
            assetId={shot.lastFrameAssetId}
            project={project}
            busy={frameBusy === "last"}
            onGenerate={generateLastFrame}
            onClear={() => void commit({ lastFrameAssetId: undefined })}
            onPick={(id) => void commit({ lastFrameAssetId: id })}
            t={t}
          />
        )}

        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`prompt-${shot.id}`}>{t("video.prompt")}</Label>
          <Textarea
            id={`prompt-${shot.id}`}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            rows={3}
            disabled={busy}
          />
        </div>

        {error && <p className="text-sm text-destructive">{error}</p>}

        <div className="flex items-center justify-between">
          <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
            {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {busy ? t(PROGRESS_LABEL[progress!]) : `${shot.resolution} · ${shot.duration}s`}
          </span>
          <Button onClick={generate} disabled={busy || !prompt.trim()}>
            {busy ? null : <Video className="h-4 w-4" />}
            {busy ? t("common.loading") : t("video.generate")}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

function keyFramePrompt(
  shot: Shot,
  scene: { location: string; timeOfDay: string; mood: string } | undefined,
  aspectRatio: string,
  character?: Character,
): string {
  const ctx = scene ? `${scene.location}, ${scene.timeOfDay}, ${scene.mood}.` : "";
  const charClause = character ? `${compileCharacterShotBrief(character)} ` : "";
  return `${charClause}${shot.description}. ${ctx} Cinematic key frame, ${aspectRatio}.`.trim();
}

/** Pick a character whose canonical face drives s2v subject consistency. */
function SubjectRefPicker({
  project,
  shot,
  onChange,
}: {
  project: Project;
  shot: Shot;
  onChange: (subjectRefAssetId: string) => void;
}) {
  const { t } = useTranslation();
  const castable = project.lookDev.characters.filter((c) => c.subjectRefAssetId);
  if (castable.length === 0) {
    return <p className="text-xs text-muted-foreground">{t("video.noCharacters")}</p>;
  }
  const selected = project.lookDev.characters.find((c) => c.subjectRefAssetId === shot.subjectRefAssetId);
  return (
    <div className="flex flex-col gap-1.5">
      <Label>{t("video.subjectRef")}</Label>
      <div className="flex items-center gap-2">
        {selected?.subjectRefAssetId &&
          (() => {
            const a = project.assets.find((x) => x.id === selected.subjectRefAssetId);
            return a ? (
              <img
                src={convertFileSrc(a.path)}
                alt={selected.name}
                className="h-9 w-9 rounded border border-border object-cover"
              />
            ) : (
              <div className="flex h-9 w-9 items-center justify-center rounded border border-dashed border-border">
                <User className="h-4 w-4 text-muted-foreground" />
              </div>
            );
          })()}
        <Select
          value={shot.subjectRefAssetId ?? ""}
          onValueChange={(id) => {
            const ch = castable.find((c) => c.subjectRefAssetId === id);
            if (ch?.subjectRefAssetId) onChange(ch.subjectRefAssetId);
          }}
        >
          <SelectTrigger className="min-w-0 flex-1">
            <SelectValue placeholder={t("video.subjectRefPlaceholder")} />
          </SelectTrigger>
          <SelectContent>
            {castable.map((c) => (
              <SelectItem key={c.id} value={c.subjectRefAssetId!}>
                {c.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    </div>
  );
}

/** A first/last frame reference: generate, pick from existing images, or clear. */
function FrameField({
  label,
  assetId,
  project,
  busy,
  onGenerate,
  onClear,
  onPick,
  t,
}: {
  label: string;
  assetId?: string;
  project: Project;
  busy: boolean;
  onGenerate: () => void;
  onClear: () => void;
  onPick: (assetId: string) => void;
  t: (k: string) => string;
}) {
  const asset = assetId ? project.assets.find((a) => a.id === assetId) : undefined;
  const images = project.assets.filter((a) => a.kind === "image");
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between">
        <Label>{label}</Label>
        {asset && (
          <Button variant="ghost" size="sm" className="h-7 gap-1 px-2 text-xs" onClick={onClear}>
            <Trash2 className="h-3 w-3" />
            {t("video.clear")}
          </Button>
        )}
      </div>
      <div className="flex items-center gap-2">
        {asset ? (
          <ImageLightbox src={convertFileSrc(asset.path)} alt={label}>
            <img
              src={convertFileSrc(asset.path)}
              alt={label}
              className="h-12 w-20 rounded border border-border object-cover"
            />
          </ImageLightbox>
        ) : (
          <div className="flex h-12 w-20 items-center justify-center rounded border border-dashed border-border">
            <ImageIcon className="h-4 w-4 text-muted-foreground" />
          </div>
        )}
        <Button variant="outline" size="sm" onClick={onGenerate} disabled={busy}>
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <ImageIcon className="h-4 w-4" />}
          {t("video.generateFrame")}
        </Button>
        {images.length > 0 && (
          <Select value={assetId ?? ""} onValueChange={onPick}>
            <SelectTrigger className="min-w-0 flex-1">
              <SelectValue placeholder={t("video.pickFrame")} />
            </SelectTrigger>
            <SelectContent>
              {images.map((a) => (
                <SelectItem key={a.id} value={a.id}>
                  {a.id.slice(0, 8)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
      </div>
    </div>
  );
}

