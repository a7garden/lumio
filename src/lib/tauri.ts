import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type { Asset } from "@/lib/project";

/**
 * Frontend ↔ Rust command + event contract.
 *
 * ALL MiniMax API access is mediated by the Rust backend (see
 * docs/02-integration-boundary.md). The webview never holds the API key and
 * never opens a network socket to MiniMax directly. Each function here is a
 * thin `invoke()` wrapper around a `#[tauri::command]`.
 *
 * Types mirror the Rust structs in `src-tauri/src/minimax/types.rs`.
 */

// --- Account / API key -------------------------------------------------------

export interface ApiKeyStatus {
  hasKey: boolean;
  /** Masked prefix, e.g. "sk-…3f2a", for display only. */
  masked?: string;
}

export async function getApiKeyStatus(): Promise<ApiKeyStatus> {
  return invoke("minimax_api_key_status");
}

export async function setApiKey(key: string): Promise<ApiKeyStatus> {
  return invoke("minimax_set_api_key", { key });
}

export async function clearApiKey(): Promise<void> {
  return invoke("minimax_clear_api_key");
}

// --- Token balance / usage (header badge) -----------------------------------

/**
 * Live remaining quota. Primary source: Token Plan `/v1/token_plan/remains`.
 * When unavailable (pay-as-you-go key, offline), the Rust side falls back to a
 * locally-estimated figure derived from cumulative response `usage` deltas.
 * See docs/12-billing-and-usage.md.
 */
export interface TokenRemains {
  /** Remaining quota as a fraction in [0,1]; null when unknown. */
  remainingFraction: number | null;
  /** Short badge label, e.g. "76% left" or "Quota API: auth failed". */
  label: string;
  /** Primary lane label with name and counts, e.g. "Text Generation · 7650 / 10000 left". */
  primaryLabel: string;
  /** Plan name from the API (e.g. "Plus", "Max") or null. */
  planName: string | null;
  /** Whether the figure came from the live API (true) or local estimate (false). */
  live: boolean;
  /** 5-hour rolling window coverage, when available. */
  window?: { start: string; end: string };
  /** All service lanes from the multi-service API response. */
  services: ServiceUsage[];
  /** Set when the live fetch failed; surfaces the reason on the badge. */
  error?: string;
}

export interface ServiceUsage {
  /** Display name for this service (e.g. "Text Generation", "Video"). */
  label: string;
  /** Window type: "5 hours", "Today", "Weekly". */
  windowType: string;
  /** Formatted time range string. */
  timeRange: string;
  /** Tokens/requests used in this window. */
  usage: number;
  /** Total limit for this window. */
  limit: number;
  /** Percent used, in [0, 100]. */
  percent: number;
  /** When this window resets. */
  resetsAt?: { start: string; end: string };
  /** Human-readable reset description. */
  resetDescription: string;
  /** True when this lane is unlimited. */
  isUnlimited: boolean;
}

export async function getTokenRemains(): Promise<TokenRemains> {
  return invoke("minimax_token_remains");
}

/** Subscribe to push updates of token usage/balance for the header badge. */
export async function onTokenRemainsChanged(
  cb: (r: TokenRemains) => void,
): Promise<UnlistenFn> {
  return listen<TokenRemains>("minimax://token-remains", (e) => cb(e.payload));
}

// --- Text generation (prompt engineering via MiniMax-M3) --------------------

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface TextGenerateRequest {
  model: string;
  messages: ChatMessage[];
  maxTokens?: number;
  temperature?: number;
  /** Nucleus sampling (0–1). */
  topP?: number;
  /** Penalize repeated topics (−2.0 to 2.0). */
  presencePenalty?: number;
  /** Penalize repeated tokens (−2.0 to 2.0). */
  frequencyPenalty?: number;
  /** When true, stream deltas over the `minimax://text-delta` event. */
  stream?: boolean;
}

export async function generateText(req: TextGenerateRequest): Promise<string> {
  return invoke("minimax_generate_text", { req });
}

export interface TextDelta {
  requestId: string;
  delta: string;
  done: boolean;
  /** MiniMax finish reason; "length" signals token-limit truncation. */
  finishReason?: string;
}

export async function onTextDelta(cb: (d: TextDelta) => void): Promise<UnlistenFn> {
  return listen<TextDelta>("minimax://text-delta", (e) => cb(e.payload));
}

// --- Image generation (references + key art) --------------------------------

export interface ImageGenerateRequest {
  prompt: string;
  aspectRatio?: string;
  /** Optional subject-reference image URL for character consistency (i2i). */
  subjectReferenceUrl?: string;
  /** Number of images to return (1–9). */
  count?: number;
}

export interface GeneratedImage {
  /** Local asset id once persisted by the backend. */
  assetId: string;
  /** Object URL or base64 data URL for immediate preview. */
  preview: string;
  width: number;
  height: number;
}

export async function generateImages(req: ImageGenerateRequest): Promise<GeneratedImage[]> {
  return invoke("minimax_generate_images", { req });
}

// --- Video generation --------------------------------------------------------

export type VideoMode = "t2v" | "i2v" | "fl2v" | "s2v";

export interface VideoGenerateRequest {
  mode: VideoMode;
  model: string;
  prompt: string;
  duration?: 6 | 10;
  resolution?: "720P" | "768P" | "1080P";
  /** i2v / fl2v first frame (LOCAL asset id; uploaded + resolved to a URL
   *  server-side by the video command). */
  firstFrameAssetId?: string;
  /** fl2v last frame (local asset id). */
  lastFrameAssetId?: string;
  /** s2v subject reference face (local asset id). */
  subjectReferenceAssetId?: string;
  promptOptimizer?: boolean;
  /** Enable fast pretreatment (Hailuo only). Trades quality for speed. */
  fastPretreatment?: boolean;
}

export interface VideoTask {
  taskId: string;
  /** Set when emitted from the orchestrator; absent on the
   *  single-shot `minimax_video_task` query reply. */
  projectId?: string;
  status: "Preparing" | "Queueing" | "Processing" | "Success" | "Fail";
  assetId?: string;
  errorMessage?: string;
}

export async function generateVideo(
  projectId: string,
  req: VideoGenerateRequest,
): Promise<string> {
  return invoke("minimax_generate_video", { projectId, req });
}

export async function getVideoTask(taskId: string): Promise<VideoTask> {
  return invoke("minimax_video_task", { taskId });
}
export async function trackVideoTask(
  projectId: string,
  taskId: string,
  prompt: string,
  model: string,
  shotId?: string,
  actId?: string,
  sceneId?: string,
): Promise<string> {
  return invoke<string>("minimax_track_video_task", {
    projectId,
    taskId,
    prompt,
    model,
    shotId,
    actId,
    sceneId,
  });
}

// --- Generic catalog drivers (webview-driven jobs, docs/18) ---------------
//
// These let the webview register / progress / complete a job directly,
// used for kinds whose work is not polled by the backend (e.g. a
// streaming screenplay expansion whose upstream is a frontend SSE
// listener). The backend still owns the catalog state and the on-disk
// log.

/** Register a new job. The catalog fills in `startedAt`; the returned
 *  object is the canonical record. */
export async function jobsRegister(job: Job): Promise<Job> {
  return invoke<Job>("jobs_register", { job });
}

export async function jobsProgress(id: string, progress: number): Promise<Job | null> {
  return invoke<Job | null>("jobs_progress", { id, progress });
}

export async function jobsComplete(id: string, result?: JobResult): Promise<Job | null> {
  return invoke<Job | null>("jobs_complete", { id, result: result ?? null });
}

export async function jobsFail(id: string, message: string): Promise<Job | null> {
  return invoke<Job | null>("jobs_fail", { id, message });
}

/** Write a single partial file atomically (doc 19 pipeline). */
export async function writePartial(
  projectId: string,
  name: string,
  bytes: Uint8Array,
): Promise<void> {
  return invoke<void>("write_partial", { projectId, name, bytes: Array.from(bytes) });
}
export async function onVideoTaskChanged(cb: (t: VideoTask) => void): Promise<UnlistenFn> {
  return listen<VideoTask>("minimax://video-task", (e) => cb(e.payload));
}
// --- Speech (dialogue) -------------------------------------------------------

export interface SpeechRequest {
  text: string;
  voiceId: string;
  model?: string;
  speed?: number;
  pitch?: number;
  /** Volume multiplier (0–2, default 1). */
  vol?: number;
  /** Normalize English text (abbreviations, numbers). */
  englishNormalization?: boolean;
  /** Use the async (long-form, ≤1M chars) pipeline instead of the WS stream. */
  longForm?: boolean;
}

export async function generateSpeech(req: SpeechRequest): Promise<string> {
  // Returns a temp file path; the orchestration layer relocates it into the
  // project asset store (docs/02-integration-boundary.md#asset-resolution).
  return invoke("minimax_generate_speech", { req });
}

export async function onSpeechProgress(
  cb: (p: { taskId: string; progress: number }) => void,
): Promise<UnlistenFn> {
  return listen("minimax://speech-progress", (e) => cb(e.payload as never));
}

// --- Music generation --------------------------------------------------------

export interface MusicRequest {
  prompt: string;
  /** Model to use (default "music-2.6"). */
  model?: string;
  lyrics?: string;
  instrumental?: boolean;
}

export async function generateMusic(req: MusicRequest): Promise<string> {
  // Returns a MiniMax audio URL or task id (orchestration resolves + persists
  // a local asset — not yet wired; see docs/10-music-generation.md).
  return invoke("minimax_generate_music", { req });
}

/**
 * Generate lyrics. Pass `seed` to refine existing lyrics instead of
 * drafting from scratch. Backend command:
 * `minimax_generate_lyrics(theme, seed?)` in
 * `src-tauri/src/commands.rs`. Upstream body switches to
 * `mode: "editing"` when `seed` is non-empty (docs/19 §3.2).
 */
export async function generateLyrics(
  theme: string,
  seed?: string,
): Promise<string> {
  return invoke<string>("minimax_generate_lyrics", {
    theme,
    seed: seed ?? null,
  });
}

/**
 * Generate visual cover art for a music asset (docs/19 §7).
 * Returns a new `image` Asset with `source.coverForMusicAssetId` set.
 */
export async function musicVisualCover(
  projectId: string,
  musicAssetId: string,
  prompt: string,
  aspectRatio?: string,
): Promise<Asset> {
  return invoke<Asset>("music_visual_cover", {
    projectId,
    musicAssetId,
    prompt,
    aspectRatio: aspectRatio ?? null,
  });
}

// --- Asset resolution -------------------------------------------------------

/**
 * Resolve a MiniMax `file_id` (e.g. from a completed video task) to a
 * temporary download URL valid ~9h. The orchestration layer fetches this into
 * the local asset store so the timeline references stable local paths.
 */
export async function getFileUrl(fileId: string): Promise<string> {
  return invoke("minimax_file_url", { fileId });
}

// --- Background-jobs catalog (docs/18) -------------------------------------
//
// The backend tracks every long-running generation in an in-memory catalog
// (src-tauri/src/jobs/), persisted to $APPDATA/lumio/jobs.json. The
// webview subscribes to `minimax://job` once at boot and mirrors the
// payload in a Zustand store (src/stores/jobs.ts). The shape mirrors the
// Rust `Job` struct in `src-tauri/src/jobs/model.rs`.

export type JobKind =
  | "video"
  | "image"
  | "speech"
  | "music"
  | "lyrics"
  | "screenplay"
  | "render";

export type JobStatus =
  | "queued"
  | "running"
  | "succeeded"
  | "failed"
  | "cancelled";

export interface JobRefs {
  projectId?: string;
  shotId?: string;
  actId?: string;
  sceneId?: string;
  requestId?: string;
  taskId?: string;
  extra?: Record<string, string>;
}

export interface JobResult {
  assetId?: string;
  outputPath?: string;
  assetKind?: string;
}

export interface Job {
  id: string;
  kind: JobKind;
  /** i18n key, e.g. "jobs.kind.video" */
  titleKey: string;
 /** Interpolation args, e.g. { label: "1.2 WIDE" } */
  titleArgs?: Record<string, string>;
  status: JobStatus;
 /** 0..1 when known. */
  progress: number | null;
  startedAt: string;
  finishedAt: string | null;
  errorMessage?: string;
  refs: JobRefs;
  result: JobResult;
  dismissed?: boolean;
}

/** All jobs, newest first. */
export async function jobsList(): Promise<Job[]> {
  return invoke<Job[]>("jobs_list");
}

/** Subset of `jobsList` where status is `queued` or `running`. */
export async function jobsActive(): Promise<Job[]> {
  return invoke<Job[]>("jobs_active");
}

/** Signal cancel on a job. The worker observes at its next safe boundary. */
export async function jobsCancel(id: string): Promise<Job | null> {
  return invoke<Job | null>("jobs_cancel", { id });
}

/** Hide a terminal job from the bell badge. Preserved in **History**. */
export async function jobsDismiss(id: string): Promise<Job | null> {
  return invoke<Job | null>("jobs_dismiss", { id });
}

/** Trim terminal jobs older than 7 days. Returns the number removed. */
export async function jobsClearHistory(): Promise<number> {
  return invoke<number>("jobs_clear_history");
}

/** Subscribe to push updates. Returns an unlisten function. */
export async function onJobChanged(
  cb: (job: Job) => void,
): Promise<UnlistenFn> {
  return listen<Job>("minimax://job", (e) => cb(e.payload));
}
