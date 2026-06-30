/**
 * Pipeline progress for the sidebar. Derives a step state from the
 * persisted project tree, optionally informed by the live expand-phase
 * (session-only, see doc 20).
 */
import type { Project } from "@/lib/project";
import type { ExpandState } from "@/stores/expand";

export type StepKind = "done" | "active" | "pending";
export interface StepState { kind: StepKind; detail?: string }
export interface PipelineProgress { steps(phase: ExpandState["phase"]): StepState[] }

export function computeProjectProgress(p: Project): PipelineProgress {
  const hasSynopsis = p.scenario.trim().length > 0;
  const acts = p.screenplay.acts;
  const actsCount = acts.length;
  const shotsTotal = acts.reduce((n, a) => n + a.scenes.reduce((m, s) => m + s.shots.length, 0), 0);
  const clipsTotal = p.timeline.tracks.reduce((n, tr) => n + tr.clips.length, 0);
  const voicesTotal = p.voices.length;
  const musicCuesTotal = p.musicBrief
    ? 1 + p.musicBrief.perAct.length
    : 0;
  const hasChars = p.lookDev.characters.length > 0;

  return {
    steps(phase) {
      const expanding = phase !== "idle" && phase !== "done";
      const isStage = (s: string) => phase === s;

      const styleDone    = !!p.stylePresetId || Object.keys(p.presets ?? {}).length > 0;
      const refDone      = hasChars;
      const screenDone   = actsCount > 0;
      const shotsDone    = shotsTotal > 0;
      const timelineDone = clipsTotal > 0;
      const voicesDone   = voicesTotal > 0;
      const musicDone    = musicCuesTotal > 0;
      const renderDone   = p.renderJobs.some((j) => j.status === "done");

      const screenplayActive = isStage("outline") || isStage("characters") || isStage("acts") || isStage("music");
      const screenplayInline: StepState = screenDone
        ? (screenplayActive ? { kind: "active", detail: "Regenerating" } : { kind: "done" })
        : (hasSynopsis || screenplayActive ? { kind: "active", detail: hasSynopsis ? "Ready to generate" : "Needs synopsis" } : { kind: "pending" });

      return [
        { kind: styleDone    ? "done" : "pending" },
        { kind: refDone      ? "done" : "pending" },
        screenplayInline,
        { kind: shotsDone    ? "done" : (expanding && isStage("acts") ? "active" : "pending") },
        { kind: timelineDone ? "done" : "pending" },
        { kind: voicesDone   ? "done" : "pending" },
        { kind: musicDone    ? "done" : (expanding && isStage("music") ? "active" : "pending") },
        { kind: renderDone   ? "done" : "pending" },
      ];
    },
  };
}
