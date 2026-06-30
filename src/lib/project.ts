import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

/**
 * Lumio project domain contract. Mirrors the Rust structs in
 * `src-tauri/src/project/model.rs` field-for-field (camelCase). The project is
 * the top-level container for a film; every pipeline phase reads and mutates
 * subtrees of it. See `docs/04-data-model.md`.
 */

// --- Enums (string-literal unions; the wire shape is lowercase) -------------

export type Locale = "en" | "ko";
export type AspectRatio = "16:9" | "9:16" | "2.39:1";
export type ShotMode = "t2v" | "i2v" | "fl2v" | "s2v";
export type ShotChaining = "none" | "i2v" | "fl2v";
export type ShotStatus = "draft" | "queued" | "generating" | "ready" | "failed";
export type Resolution = "720P" | "768P" | "1080P";
export type TimeOfDay = "day" | "night" | "dawn" | "dusk";
export type AssetKind = "image" | "video" | "audio-speech" | "audio-music" | "sfx";
export type TrackKind = "video" | "dialogue" | "music" | "sfx";
export type VoiceOrigin = "system" | "cloned" | "designed";
export type RenderJobStatus = "queued" | "rendering" | "done" | "failed";
export type ReferenceKind = "location" | "prop" | "mood";
export type TransitionKind = "none" | "fade" | "dip-to-black" | "crossfade";
export type RenderResolution = "720p" | "1080p" | "4k";
export type RenderCodec = "h264" | "h265" | "vp9";
export type BudgetCurrency = "USD" | "EUR" | "JPY";
export type Language = "en" | "ko" | "zh" | "ja" | "es";
export type RenderMedium =
  | "live-action"
  | "3d-animation"
  | "2d-anime"
  | "2d-cartoon"
  | "watercolor"
  | "oil-painting"
  | "concept-art"
  | "stop-motion"
  | "pixel-art"
  | "noir-bw";

export type PaletteScheme =
  | "natural"
  | "teal-orange"
  | "monochrome"
  | "duotone"
  | "pastel"
  | "high-contrast";

export type LightingTag =
  | "naturalistic"
  | "high-key"
  | "low-key"
  | "neon"
  | "golden-hour"
  | "moody";

/**
 * Project-wide visual direction. The single source of aesthetic truth that
 * every generator (screenplay mood, per-shot style line, image briefs,
 * character faces) compiles from — see `src/lib/style.ts`. Set at project
 * creation, editable any time from `/style`.
 */
export interface VisualDirection {
  medium: RenderMedium;
  /** 0 = stylized … 1 = photorealistic (meaningful only for some mediums). */
  realism: number;
  cinematography: string[];
  palette: {
    /** -1 cool … +1 warm. */
    warmth: number;
    /** 0 muted … 1 vibrant. */
    saturation: number;
    scheme: PaletteScheme;
  };
  lighting: LightingTag;
  mood: string[];
  era?: string;
  /** 0 clean … 1 heavy grain. */
  filmGrain: number;
  /** Optional free-text appended verbatim to the compiled style. */
  freeform?: string;
}

/** A one-tap badge that applies a partial direction over the defaults. */
export interface StylePreset {
  id: string;
  labelKey: string;
  direction: Partial<VisualDirection>;
}

// --- Entities ---------------------------------------------------------------

export interface Project {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  locale: Locale;
  aspectRatio: AspectRatio;
  visualDirection: VisualDirection;
  stylePresetId?: string;
  scenario: string;
  screenplay: Screenplay;
  lookDev: LookDev;
  timeline: Timeline;
  voices: Voice[];
  renderJobs: RenderJob[];
  assets: Asset[];
  outline?: Outline;
  musicBrief?: MusicBrief;
  presets?: GenerationPresets;
}

export interface TextPresets {
  model?: string;
  temperature?: number;
  maxTokens?: number;
  topP?: number;
  presencePenalty?: number;
  frequencyPenalty?: number;
}

export interface VideoPresets {
  model?: string;
  duration?: 6 | 10;
  resolution?: "720P" | "768P" | "1080P";
  promptOptimizer?: boolean;
  fastPretreatment?: boolean;
}

export interface SpeechPresets {
  model?: string;
  speed?: number;
  pitch?: number;
  vol?: number;
  englishNormalization?: boolean;
}

export interface ImagePresets {
  aspectRatio?: string;
  count?: number;
}

export interface MusicPresets {
  model?: string;
  instrumental?: boolean;
}

/** Combined presets persisted per project. Loaded by `loadProjectPresets`. */
export interface GenerationPresets {
  text?: TextPresets;
  image?: ImagePresets;
  video?: VideoPresets;
  music?: MusicPresets;
  speech?: SpeechPresets;
}


export interface Screenplay {
  acts: Act[];
  rawExpand?: string;
}

export interface Act {
  id: string;
  title: string;
  summary: string;
  scenes: Scene[];
}

export interface Scene {
  id: string;
  heading: string;
  location: string;
  timeOfDay: TimeOfDay;
  mood: string;
  dialogue: DialogueLine[];
  shots: Shot[];
  lookDevRefs: string[];
  environmentSeedAssetId?: string;
}

export interface DialogueLine {
  id: string;
  characterId: string;
  text: string;
  direction?: string;
  voiceId?: string;
  audioAssetId?: string;
}

export interface Shot {
  id: string;
  sceneId: string;
  index: number;
  shotType: string;
  description: string;
  prompt: string;
  cameraCommands: string[];
  mode: ShotMode;
  chaining: ShotChaining;
  keyFrameAssetId?: string;
  lastFrameAssetId?: string;
  subjectRefAssetId?: string;
  duration: 6 | 10;
  resolution: Resolution;
  taskId?: string;
  clipAssetId?: string;
  status: ShotStatus;
}

// --- Pipeline types (doc 19) -----------------------------------------------

/** Stage 0 output: story premise, character roster, act skeletons. */
export interface Outline {
  premise: string;
  characters: CharacterRoster[];
  acts: ActSkeleton[];
  length: "short" | "feature";
}

/** Character stub in the outline — id/name/role only, no appearance. */
export interface CharacterRoster {
  id: string;
  name: string;
  role: string;
}

/** Act skeleton in the outline — scenes have no shots or dialogue yet. */
export interface ActSkeleton {
  id: string;
  title: string;
  summary: string;
  scenes: SceneSkeleton[];
}

/** Scene skeleton — heading/location/mood only, no shots or dialogue. */
export interface SceneSkeleton {
  id: string;
  heading: string;
  location: string;
  timeOfDay: TimeOfDay;
  mood: string;
}

/** Stage 3 output: a music cue sheet with per-act motifs. */
export interface MusicBrief {
  global: MusicCue;
  perAct: ActMusicCue[];
}

/** A single music cue — mood, tempo, genre, motif. */
export interface MusicCue {
  mood: string;
  suggestedBpm?: number;
  genre: string;
  motif: string;
}

/** Per-act music cue entry. */
export interface ActMusicCue {
  actId: string;
  cue: MusicCue;
}

export interface LookDev {
  characters: Character[];
  locations: Reference[];
  props: Reference[];
  moodBoard: Reference[];
}

export interface Character {
  id: string;
  name: string;
  /** Freeform note (back-compat; structured fields below drive generation). */
  description: string;
  /** Dramatic role — protagonist, antagonist, supporting… */
  role?: string;
  /** Physical description — drives face generation. */
  appearance?: string;
  personality?: string;
  wardrobe?: string;
  /** OKLCH anchor for the card UI + palette tie-in. */
  accentColor?: string;
  /** Canonical face image (drives s2v consistency across shots). */
  subjectRefAssetId?: string;
  voiceId?: string;
  /** Asset ids — variations / expressions. */
  altImages: string[];
  /** Whether the card was extracted by M3 during expansion or made by hand. */
  source?: "extracted" | "manual";
}

export interface Reference {
  id: string;
  kind: ReferenceKind;
  prompt: string;
  assetIds: string[];
  aspectRatio: string;
}

export interface Asset {
  id: string;
  kind: AssetKind;
  path: string;
  mime: string;
  width?: number;
  height?: number;
  durationMs?: number;
  costUsd?: number;
  currency?: BudgetCurrency;
  miniMaxFileId?: string;
  /** User-editable display name; absent = timestamp label (docs/19 §10.1). */
  name?: string;
  source: AssetSource;
  createdAt: string;
}

export interface AssetSource {
  endpoint: string;
  model: string;
  fileId?: string;
  prompt?: string;
  taskId?: string;
  /** When set, this image asset is the visual cover for the
   *  `audio-music` asset with this id (docs/19 §10.2). */
  coverForMusicAssetId?: string;
}

/** Find the visual cover image for a music asset, if one exists. */
export function coverForMusic(
  assets: Asset[],
  musicAssetId: string,
): Asset | undefined {
  return assets.find(
    (a) => a.kind === "image" && a.source.coverForMusicAssetId === musicAssetId,
  );
}

export interface Timeline {
  tracks: Track[];
  durationMs: number;
  fps: number;
}

export interface Track {
  id: string;
  kind: TrackKind;
  clips: Clip[];
  locked?: boolean;
  muted?: boolean;
  volume?: number;
}

export interface Clip {
  id: string;
  assetId: string;
  trackId: string;
  startMs: number;
  inMs: number;
  outMs: number;
  transitionIn?: Transition;
  transitionOut?: Transition;
}

export interface Transition {
  kind: TransitionKind;
  durationMs: number;
}

export interface Voice {
  id: string;
  label: string;
  language: string;
  origin: VoiceOrigin;
  fileId?: string;
  characterId?: string;
  sampleAssetId?: string;
  designPrompt?: string;
}

export interface RenderJob {
  id: string;
  startedAt: string;
  finishedAt?: string;
  status: RenderJobStatus;
  outputPath?: string;
  ffmpegLog?: string;
  options: RenderOptions;
}

export interface RenderOptions {
  resolution: RenderResolution;
  fps: number;
  format: string;
  codec: RenderCodec;
  bitrateKbps?: number;
  twoPass: boolean;
}

// --- Savepoints (docs/17 §Commit policy) -----------------------------------

export interface Savepoint {
  id: string;
  label: string;
  time: string;
}

/** Commit a new savepoint — explicit user action or milestone trigger. */
export async function commitSavepoint(
  projectId: string,
  label: string,
): Promise<string> {
  return invoke<string>("commit_savepoint", { projectId, label });
}

/** Walk HEAD's ancestor chain newest-first. */
export async function savepointLog(projectId: string): Promise<Savepoint[]> {
  return invoke<Savepoint[]>("savepoint_log", { projectId });
}

/** Restore the working tree to a chosen savepoint. Per project, never deletes blobs. */
export async function restoreSavepoint(
  projectId: string,
  commitId: string,
): Promise<void> {
  await invoke<void>("restore_savepoint", { projectId, commitId });
}

export interface UsageEntry {
  id: string;
  kind: AssetKind;
  costUsd: number;
  currency: BudgetCurrency;
  model: string;
  occurredAt: string;
  label: string;
}

export interface ProjectSummary {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  locale: Locale;
  aspectRatio: AspectRatio;
  scenario: string;
  shotCount: number;
}

// --- Command wrappers -------------------------------------------------------

export interface CreateProjectRequest {
  name: string;
  locale: Locale;
  aspectRatio: AspectRatio;
  scenario: string;
  visualDirection: VisualDirection;
}

export async function createProject(req: CreateProjectRequest): Promise<Project> {
  return invoke<Project>("project_create", {
    name: req.name,
    locale: req.locale,
    aspectRatio: req.aspectRatio,
    scenario: req.scenario,
    visualDirection: req.visualDirection,
  });
}

export async function listProjects(): Promise<ProjectSummary[]> {
  return invoke<ProjectSummary[]>("project_list");
}

export async function openProject(id: string): Promise<Project> {
  return invoke<Project>("project_open", { id });
}

export async function saveProject(project: Project): Promise<Project> {
  return invoke<Project>("project_save", { project });
}

export async function deleteProject(id: string): Promise<void> {
  return invoke<void>("project_delete", { id });
}

export async function getProjectAssetsDir(id: string): Promise<string> {
  return invoke<string>("project_assets_dir", { id });
}

export interface SaveImageAssetRequest {
  projectId: string;
  dataUrl: string;
  source: AssetSource;
}

export interface SaveUrlAssetRequest {
  projectId: string;
  url: string;
  kind: AssetKind;
  source: AssetSource;
}

export interface SaveLocalAssetRequest {
  projectId: string;
  sourcePath: string;
  kind: AssetKind;
  source: AssetSource;
}

/** Persist a base64 image (from `image_generation`) into the project store. */
export async function saveImageAsset(req: SaveImageAssetRequest): Promise<Asset> {
  return invoke<Asset>("asset_save_image", {
    projectId: req.projectId,
    dataUrl: req.dataUrl,
    source: req.source,
  });
}

/** Download a resolved MiniMax file URL (video / audio) into the project store. */
export async function saveAssetFromUrl(req: SaveUrlAssetRequest): Promise<Asset> {
  return invoke<Asset>("asset_save_from_url", {
    projectId: req.projectId,
    url: req.url,
    kind: req.kind,
    source: req.source,
  });
}

/** Copy a local temp file (e.g. speech MP3) into the project asset store. */
export async function saveLocalAsset(req: SaveLocalAssetRequest): Promise<Asset> {
  return invoke<Asset>("asset_save_local", {
    projectId: req.projectId,
    sourcePath: req.sourcePath,
    kind: req.kind,
    source: req.source,
  });
}

export interface RenderResult {
  outputPath: string;
  log: string;
}

/** Render the project's video clips to a final MP4 via the FFmpeg sidecar. */
export async function renderRun(project: Project): Promise<RenderResult> {
  return invoke<RenderResult>("render_run", { project });
}

// --- File upload (video refs, music cover source, voice clones) ------------

export async function filesUpload(
  path: string,
  purpose: string,
): Promise<number> {
  return invoke<number>("files_upload", { path, purpose });
}

export async function filesRetrieveUrl(fileId: string): Promise<string> {
  return invoke<string>("files_retrieve_url", { fileId });
}

/** Upload a local image asset to MiniMax and return its ~9h download URL.
 *  Used to feed a character face back into image-01 as a `subject_reference`
 *  for on-model variations (look-dev). */
export async function assetResolveUrl(projectId: string, assetId: string): Promise<string> {
  return invoke<string>("asset_resolve_url", { projectId, assetId });
}

// --- Frame extraction (shot chaining) --------------------------------------

export async function videoExtractLastFrame(
  projectId: string,
  clipPath: string,
): Promise<string> {
  return invoke<string>("video_extract_last_frame", {
    projectId,
    clipPath,
  });
}

// --- Voice clone / design --------------------------------------------------

export interface VoiceCloneRequest {
  projectId: string;
  sampleAssetId: string;
  label: string;
  language: string;
}

export interface VoiceDesignRequest {
  label: string;
  designPrompt: string;
  previewText: string;
  language: string;
}

export async function voiceClone(req: VoiceCloneRequest): Promise<Voice> {
  return invoke<Voice>("voice_clone", {
    projectId: req.projectId,
    sampleAssetId: req.sampleAssetId,
    label: req.label,
    language: req.language,
  });
}

export async function voiceDesign(req: VoiceDesignRequest): Promise<Voice> {
  return invoke<Voice>("voice_design", {
    label: req.label,
    designPrompt: req.designPrompt,
    previewText: req.previewText,
    language: req.language,
  });
}

// --- Async long-form speech (≤ 1M chars) ----------------------------------

export async function speechSynthesizeAsync(
  projectId: string,
  text: string,
  voiceId: string,
  model?: string,
): Promise<Asset> {
  return invoke<Asset>("speech_synthesize_async", {
    projectId,
    text,
    voiceId,
    model,
  });
}

// --- Music cover (one-step via preprocess, doc 10) -------------------------

export async function musicCover(
  projectId: string,
  referenceAudioPath: string,
  prompt: string,
  lyrics?: string,
): Promise<Asset> {
  return invoke<Asset>("music_cover", {
    projectId,
    referenceAudioPath,
    prompt,
    lyrics,
  });
}

// --- Generation presets ------------------------------------------------------

export async function presetsGet(
  projectId: string,
): Promise<GenerationPresets | null> {
  return invoke<GenerationPresets | null>("presets_get", { projectId });
}

export async function presetsSet(
  projectId: string,
  presets: GenerationPresets,
): Promise<GenerationPresets> {
  return invoke<GenerationPresets>("presets_set", { projectId, presets });
}

// --- Ledger --------------------------------------------------------------------

export async function ledgerGet(projectId: string): Promise<UsageEntry[]> {
  return invoke<UsageEntry[]>("ledger_get", { projectId });
}

 // --- Host introspection (CN toggle) ----------------------------------------

// --- Host introspection (CN toggle) ----------------------------------------

export async function minimaxActiveHost(): Promise<string> {
  return invoke<string>("minimax_active_host");
}

// --- RenderJob persistence -------------------------------------------------

export async function renderJobRecord(
  projectId: string,
  job: RenderJob,
): Promise<void> {
  return invoke<void>("render_job_record", { projectId, job });
}

// --- Usage event subscription (header badge ledger estimate) --------------

export async function onUsageRecorded(
  cb: (entry: UsageEntry) => void,
): Promise<UnlistenFn> {
  return listen<UsageEntry>("minimax://usage-recorded", (e) => cb(e.payload));
}

// --- Derived project stats (dashboard overview) -----------------------------
// Pure derivation from the in-memory project tree — no I/O, no i18n text. The
// dashboard computes these once per render to surface real production state
// (shot-pipeline status, counts, runtime) instead of a static nav rail.

/// Shot-status tally + scalar counts for the dashboard.
export interface ProjectStats {
  /** Count of shots per status; every ShotStatus key is present (0 if none). */
  shotsByStatus: Record<ShotStatus, number>;
  totalShots: number;
  readyShots: number;
  sceneCount: number;
  dialogueLineCount: number;
  /** Count of assets per kind; every AssetKind key is present (0 if none). */
  assetsByKind: Record<AssetKind, number>;
  totalAssets: number;
  characterCount: number;
  voiceCount: number;
  timelineClipCount: number;
  timelineTrackCount: number;
  runtimeMs: number;
  budget?: { limitUsd: number; hardStop: boolean; currency: string };
  lastRenderJob: RenderJob | null;
}

const SHOT_STATUS_KEYS: ShotStatus[] = ["draft", "queued", "generating", "ready", "failed"];
const ASSET_KIND_KEYS: AssetKind[] = ["image", "video", "audio-speech", "audio-music", "sfx"];

/// Fold the whole project tree into the dashboard's at-a-glance numbers.
export function deriveProjectStats(project: Project): ProjectStats {
  const shotsByStatus = Object.fromEntries(
    SHOT_STATUS_KEYS.map((k) => [k, 0]),
  ) as Record<ShotStatus, number>;
  const assetsByKind = Object.fromEntries(
    ASSET_KIND_KEYS.map((k) => [k, 0]),
  ) as Record<AssetKind, number>;

  let sceneCount = 0;
  let dialogueLineCount = 0;
  for (const act of project.screenplay.acts) {
    sceneCount += act.scenes.length;
    for (const scene of act.scenes) {
      dialogueLineCount += scene.dialogue.length;
      for (const shot of scene.shots) shotsByStatus[shot.status]++;
    }
  }

  for (const asset of project.assets) assetsByKind[asset.kind]++;

  const timelineClipCount = project.timeline.tracks.reduce(
    (n, track) => n + track.clips.length,
    0,
  );

  const totalShots = SHOT_STATUS_KEYS.reduce((n, k) => n + shotsByStatus[k], 0);
  const totalAssets = ASSET_KIND_KEYS.reduce((n, k) => n + assetsByKind[k], 0);

  return {
    shotsByStatus,
    totalShots,
    readyShots: shotsByStatus.ready,
    sceneCount,
    dialogueLineCount,
    assetsByKind,
    totalAssets,
    characterCount: project.lookDev.characters.length,
    voiceCount: project.voices.length,
    timelineClipCount,
    timelineTrackCount: project.timeline.tracks.length,
    runtimeMs: project.timeline.durationMs,
    lastRenderJob: project.renderJobs.length
      ? project.renderJobs[project.renderJobs.length - 1]
      : null,
  };
}

// --- Visual-direction label keys --------------------------------------------
// Map the kebab-case enum values to the existing `style.*` i18n keys so the
// dashboard never invents a parallel label namespace.

const MEDIUM_LABEL_KEY: Record<RenderMedium, string> = {
  "live-action": "liveAction",
  "3d-animation": "threeDAnimation",
  "2d-anime": "twoDAnime",
  "2d-cartoon": "twoDCartoon",
  watercolor: "watercolor",
  "oil-painting": "oilPainting",
  "concept-art": "conceptArt",
  "stop-motion": "stopMotion",
  "pixel-art": "pixelArt",
  "noir-bw": "noirBw",
};

const SCHEME_LABEL_KEY: Record<PaletteScheme, string> = {
  natural: "natural",
  "teal-orange": "tealOrange",
  monochrome: "monochrome",
  duotone: "duotone",
  pastel: "pastel",
  "high-contrast": "highContrast",
};

/** i18n key for a render medium, e.g. `style.medium.liveAction`. */
export function mediumLabelKey(medium: RenderMedium): string {
  return `style.medium.${MEDIUM_LABEL_KEY[medium]}`;
}

/** i18n key for a palette scheme, e.g. `style.scheme.tealOrange`. */
export function schemeLabelKey(scheme: PaletteScheme): string {
  return `style.scheme.${SCHEME_LABEL_KEY[scheme]}`;
}

/** LightingTag values are kebab (`high-key`) but the `style.lighting.*` keys
 *  are camel (`highKey`) — map explicitly, same as medium/scheme. */
const LIGHTING_LABEL_KEY: Record<LightingTag, string> = {
  naturalistic: "naturalistic",
  "high-key": "highKey",
  "low-key": "lowKey",
  neon: "neon",
  "golden-hour": "goldenHour",
  moody: "moody",
};

/** i18n key for a lighting tag, e.g. `style.lighting.highKey`. */
export function lightingLabelKey(lighting: LightingTag): string {
  return `style.lighting.${LIGHTING_LABEL_KEY[lighting]}`;
}
