import { compileCharacterShotBrief } from "@/lib/lookdev-brief";
import { generateVideo, trackVideoTask, type VideoTask } from "@/lib/tauri";
import { saveLocalAsset, videoExtractLastFrame, type Asset, type AssetSource, type Project, type Scene, type Shot, type ShotMode } from "@/lib/project";
import { compileStyleSuffix } from "@/lib/style";
import { loadProjectPresets } from "@/lib/presets";

/**
 * Per-shot video orchestration. The Rust backend owns the task lifecycle
 * (poll + retrieve file + persist + emit `minimax://video-task` events).
 * The frontend dispatches the generation, kicks off the backend poller,
 * and lets the unified `useVideoTaskSubscription` (in this file) update
 * the project's shot row on each event.
 *
 * See `docs/05 §4`, `docs/07`, `docs/08`.
 */

export type ShotProgress = "queued" | "generating" | "downloading";

/** Per-shot request model mirroring `VideoGenerateRequest` + scene context. */
export interface GenerateShotClipOptions {
  /** Required for chaining + environment-seed resolution. */
  project: Project;
  /** Fired on every status transition. Optional. */
  onProgress?: (p: ShotProgress) => void;
  /** Flush newly-created reference assets (e.g. an extracted chaining frame)
   *  to the on-disk project store so the backend can resolve them by id.
   *  Called BEFORE the generation request is sent. */
  onAssetsCreated?: (assets: Asset[]) => Promise<void>;
  /** Override the prompt (defaults to `shot.prompt`). */
  prompt?: string;
}

export interface GenerateShotClipResult {
  taskId: string;
  /** Newly-created assets (chaining frames) to merge into `project.assets`. */
  newAssets: Asset[];
  /** The mode actually used after chaining/reference resolution. */
  mode: ShotMode;
}

/** Compose a model-ready prompt from description + Hailuo `[command]` syntax. */
export function buildShotPrompt(shot: Shot): string {
  const camera = shot.cameraCommands.map((c) => `[${c}]`).join(" ");
  return [shot.description.trim(), camera].filter(Boolean).join(" ") || shot.description;
}

function modelForMode(mode: ShotMode): string {
  return mode === "s2v" ? "S2V-01" : "MiniMax-Hailuo-2.3";
}

/** The shot that immediately precedes `shot` in screenplay order, if any. */
export function previousShot(project: Project, shot: Shot): Shot | undefined {
  // Inline the helper to avoid a cross-module import cycle (screenplay.ts
  // exports `allShots`).
  const flat: Shot[] = [];
  for (const act of project.screenplay.acts) {
    for (const scene of act.scenes) {
      for (const s of scene.shots) flat.push(s);
    }
  }
  const idx = flat.findIndex((s) => s.id === shot.id);
  return idx > 0 ? flat[idx - 1] : undefined;
}

/** Find the scene a shot belongs to. */
export function findScene(project: Project, sceneId: string): Scene | undefined {
  for (const act of project.screenplay.acts) {
    const scene = act.scenes.find((s) => s.id === sceneId);
    if (scene) return scene;
  }
  return undefined;
}

export interface EffectiveModeContext {
  prevShot?: Shot;
  sceneEnvSeedAssetId?: string;
}

/**
 * Resolve the effective mode, accounting for chaining. A chained shot
 * derives its first frame from the previous shot's last frame (i2v), or
 * that plus a directed end frame (fl2v). A reference mode degrades to t2v
 * when its required reference is missing and chaining can't supply one.
 */
export function effectiveMode(shot: Shot, ctx: EffectiveModeContext = {}): ShotMode {
  const prev = ctx.prevShot;
  const firstFrameAvailable =
    Boolean(shot.keyFrameAssetId) || Boolean(ctx.sceneEnvSeedAssetId);
  if (shot.chaining === "i2v") {
    return prev?.clipAssetId ? "i2v" : "t2v";
  }
  if (shot.chaining === "fl2v") {
    return prev?.clipAssetId && shot.lastFrameAssetId ? "fl2v" : "t2v";
  }
  switch (shot.mode) {
    case "s2v":
      return shot.subjectRefAssetId ? "s2v" : "t2v";
    case "fl2v":
      return firstFrameAvailable && shot.lastFrameAssetId ? "fl2v" : "t2v";
    case "i2v":
      return firstFrameAvailable ? "i2v" : "t2v";
    default:
      return "t2v";
  }
}

const FRAME_SOURCE: AssetSource = {
  endpoint: "/v1/files/upload",
  model: "ffmpeg:last-frame",
};

/** Resolve the LOCAL asset id for a shot's first frame, extracting the previous
 *  shot's last frame when chaining. Returns any newly-created asset to persist. */
async function prepareFirstFrameAsset(
  project: Project,
  shot: Shot,
  prevShot?: Shot,
): Promise<{ assetId?: string; newAsset?: Asset }> {
  if (shot.chaining !== "none" && prevShot?.clipAssetId) {
    const prevClip = project.assets.find((a) => a.id === prevShot.clipAssetId);
    if (!prevClip) return {};
    const framePath = await videoExtractLastFrame(project.id, prevClip.path);
    const asset = await saveLocalAsset({
      projectId: project.id,
      sourcePath: framePath,
      kind: "image",
      source: FRAME_SOURCE,
    });
    return { assetId: asset.id, newAsset: asset };
  }
  if (shot.keyFrameAssetId) return { assetId: shot.keyFrameAssetId };
  const scene = findScene(project, shot.sceneId);
  if (scene?.environmentSeedAssetId) return { assetId: scene.environmentSeedAssetId };
  return {};
}

/**
 * Start a video clip generation. Returns synchronously once the task is
 * created; the clip is fetched, persisted, and status-tracked in the
 * backend via `minimax://video-task` events. Callers must listen for
 * those events (e.g. via `subscribeVideoTasks`) to learn when the shot
 * becomes ready.
 */
export async function generateShotClip(
  projectId: string,
  shot: Shot,
  opts: GenerateShotClipOptions,
): Promise<GenerateShotClipResult> {
  const { project, onProgress } = opts;
  const prevShot = previousShot(project, shot);
  const scene = findScene(project, shot.sceneId);
  const mode = effectiveMode(shot, {
    prevShot,
    sceneEnvSeedAssetId: scene?.environmentSeedAssetId,
  });
  const basePrompt = (opts.prompt ?? shot.prompt).trim() || buildShotPrompt(shot);
  // Append the project-wide style line (docs/06 `style:`) so every clip shares
  // the film's medium/grade. Skip if the engineered prompt already embeds it.
  const styleSuffix = compileStyleSuffix(project.visualDirection);
  let prompt =
    styleSuffix && !basePrompt.includes(styleSuffix) ? `${basePrompt} ${styleSuffix}` : basePrompt;
  // Prepend character profile for s2v shots (Phase B).
  if (mode === "s2v" && shot.subjectRefAssetId) {
    const c = project.lookDev.characters.find((ch) => ch.subjectRefAssetId === shot.subjectRefAssetId);
    if (c) {
      const brief = compileCharacterShotBrief(c);
      if (brief) prompt = `${brief} ${prompt}`;
    }
  }
  const presetModel = (await loadProjectPresets(projectId))?.video?.model;
  const model = presetModel ?? modelForMode(mode);
  onProgress?.("queued");

  const newAssets: Asset[] = [];
  let firstFrameAssetId: string | undefined;
  let lastFrameAssetId: string | undefined;
  let subjectReferenceAssetId: string | undefined;

  if (mode === "i2v" || mode === "fl2v") {
    const ff = await prepareFirstFrameAsset(project, shot, prevShot);
    firstFrameAssetId = ff.assetId;
    if (ff.newAsset) newAssets.push(ff.newAsset);
    if (mode === "fl2v") lastFrameAssetId = shot.lastFrameAssetId;
  } else if (mode === "s2v") {
    subjectReferenceAssetId = shot.subjectRefAssetId;
  }
  if (newAssets.length > 0) {
    await opts.onAssetsCreated?.(newAssets);
  }

  const presets = await loadProjectPresets(projectId);
  // 1. Submit the task. The backend resolves reference assets → MiniMax URLs.
  const taskId = await generateVideo(projectId, {
    model,
    mode,
    prompt,
    duration: shot.duration,
    resolution: shot.resolution,
    firstFrameAssetId,
    lastFrameAssetId,
    subjectReferenceAssetId,
    promptOptimizer: presets?.video?.promptOptimizer ?? true,
    fastPretreatment: presets?.video?.fastPretreatment,
  });

  // 2. Start the backend poller (fire-and-forget). The poller downloads
  // + persists the clip and emits `minimax://video-task` events.
  void trackVideoTask(projectId, taskId, prompt, model).catch((err) => {
    console.error("trackVideoTask failed", err);
  });

  onProgress?.("generating");
  return { taskId, newAssets, mode };
}

/**
 * Adapter from the backend `minimax://video-task` event payload
 * (`{taskId, projectId, status, assetId?, errorMessage?}`) to the legacy
 * frontend `VideoTask` shape. Status stays a string, asset id moves,
 * error message moves.
 */
export function eventToVideoTask(event: {
  taskId: string;
  projectId: string;
  status: string;
  assetId?: string;
  errorMessage?: string;
}): VideoTask {
  return {
    taskId: event.taskId,
    projectId: event.projectId,
    status: event.status as VideoTask["status"],
    assetId: event.assetId,
    errorMessage: event.errorMessage,
  };
}
