import { create } from "zustand";
import {
  jobsRegister,
  jobsProgress,
  jobsComplete,
  jobsFail,
  jobsCancel,
  writePartial,
  type Job,
  type JobRefs,
} from "@/lib/tauri";
import { useProjects } from "@/stores/projects";
import {
  expandOutline,
  expandCharacter,
  expandAct,
  expandMusicBrief,
  mergeCharacters,
  type ExpandOutlineParams,
  type ExtractedCharacter,
} from "@/lib/screenplay";
import type {
  Outline,
  Act,
  MusicBrief,
  Locale,
  AspectRatio,
} from "@/lib/project";

/**
 * Pipeline expansion store (doc 19). Survives route navigation because it
 * lives at module scope, not inside a component. The screenplay page reads
 * from this store instead of local `useState` so the user can navigate away
 * and come back to a running pipeline.
 */

// ─── Types ──────────────────────────────────────────────────────────────────

export type StageStatus = "idle" | "queued" | "running" | "succeeded" | "failed";

export interface StageSlot<T> {
  status: StageStatus;
  data?: T;
  error?: string;
  jobId?: string;
}

export type Phase = "idle" | "outline" | "characters" | "acts" | "music" | "done";

export interface ExpandParams {
  scenario: string;
  locale: Locale;
  aspectRatio: AspectRatio;
  length: "short" | "feature";
  mood: string;
}

export interface ExpandState {
  activeProjectId: string | null;

  stages: {
    outline: StageSlot<Outline>;
    characters: Record<string, StageSlot<ExtractedCharacter>>;
    acts: Record<string, StageSlot<Act>>;
    music: StageSlot<MusicBrief>;
  };

  outlineBuffer: string;
  actBuffers: Record<string, string>;

  phase: Phase;
  error: string | null;
  cancelled: boolean;

  start: (params: ExpandParams) => Promise<void>;
  cancel: () => void;
  reset: () => void;
}

// ─── Helpers ────────────────────────────────────────────────────────────────

function emptyStages() {
  return {
    outline: { status: "idle" as StageStatus },
    characters: {},
    acts: {},
    music: { status: "idle" as StageStatus },
  };
}

/** Register a catalog job and return its id. */
async function registerJob(
  projectId: string,
  label: string,
  refs: JobRefs,
): Promise<string> {
  const job: Job = {
    id: "",
    kind: "screenplay",
    titleKey: "jobs.kind.screenplay",
    titleArgs: { label },
    status: "queued",
    progress: null,
    startedAt: new Date().toISOString(),
    finishedAt: null,
    refs: { projectId, ...refs },
    result: {},
  };
  const registered = await jobsRegister(job);
  return registered.id;
}

/** Encode a JSON object as UTF-8 bytes for `writePartial`. */
function jsonBytes(obj: unknown): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(obj, null, 2));
}

// ─── Store ──────────────────────────────────────────────────────────────────

export const useExpand = create<ExpandState>((set, get) => ({
  activeProjectId: null,
  stages: emptyStages(),
  outlineBuffer: "",
  actBuffers: {},
  phase: "idle",
  error: null,
  cancelled: false,

  reset: () => {
    set({
      activeProjectId: null,
      stages: emptyStages(),
      outlineBuffer: "",
      actBuffers: {},
      phase: "idle",
      error: null,
      cancelled: false,
    });
  },

  cancel: () => {
    set({ cancelled: true, phase: "idle" });
    // Signal cancel on all running jobs.
    const { stages } = get();
    for (const slot of [stages.outline, stages.music, ...Object.values(stages.characters), ...Object.values(stages.acts)]) {
      if (slot.jobId && (slot.status === "running" || slot.status === "queued")) {
        jobsCancel(slot.jobId).catch(() => {});
      }
    }
  },

  start: async (params) => {
    const project = useProjects.getState().current;
    if (!project) return;
    // Prevent double-start.
    if (get().phase !== "idle" && get().phase !== "done") return;

    const projectId = project.id;

    // Project-switch cleanup: reset if switching to a different project.
    if (get().activeProjectId && get().activeProjectId !== projectId) {
      get().reset();
    }

    // Resume: check existing project state for completed stages.
    const existingOutline = project.outline;
    const existingChars = project.lookDev.characters;
    const existingActs = project.screenplay.acts;
    const existingMusic = project.musicBrief;

    set({
      activeProjectId: projectId,
      stages: emptyStages(),
      outlineBuffer: "",
      actBuffers: {},
      phase: "outline",
      error: null,
      cancelled: false,
    });

    const checkCancelled = () => {
      if (get().cancelled) throw new Error("Pipeline cancelled by user.");
    };

    try {
      // ── Stage 0: Outline ──────────────────────────────────────────────
      let outline: Outline;
      if (existingOutline && existingOutline.acts.length > 0 && existingOutline.length === params.length) {
        // Resume: outline already exists for the same length.
        outline = existingOutline;
        set((s) => ({
          stages: { ...s.stages, outline: { status: "succeeded", data: outline } },
          phase: "characters",
        }));
      } else {
        const outlineJobId = await registerJob(projectId, "outline", {});
        set((s) => ({ stages: { ...s.stages, outline: { status: "running", jobId: outlineJobId } } }));
        jobsProgress(outlineJobId, 0).catch(() =>{});

        const existingNames = existingChars.map((c) => c.name);
        const outlineParams: ExpandOutlineParams = {
          projectId,
          scenario: params.scenario,
          locale: params.locale,
          aspectRatio: params.aspectRatio,
          mood: params.mood,
          length: params.length,
          existingCharacterNames: existingNames.length > 0 ? existingNames : undefined,
          onDelta: (_d, acc) => set({ outlineBuffer: acc }),
        };

        outline = await expandOutline(outlineParams);
        checkCancelled();

        // Persist outline.json + merge into project tree.
        await writePartial(projectId, "outline.json", jsonBytes(outline));
        useProjects.getState().mutateCurrent((p) => ({ ...p, outline }));

        jobsComplete(outlineJobId).catch(() =>{});
        set((s) => ({
          stages: { ...s.stages, outline: { status: "succeeded", data: outline, jobId: outlineJobId } },
          outlineBuffer: "",
          phase: "characters",
        }));
      }

      // ── Stage 1: Characters (parallel fan-out) ────────────────────────
      const roster = outline.characters;
      const charSlots: Record<string, StageSlot<ExtractedCharacter>> = {};
      for (const c of roster) {
        charSlots[c.id] = { status: "queued" };
      }
      set((s) => ({ stages: { ...s.stages, characters: charSlots } }));

      const charResults = await Promise.allSettled(
        roster.map(async (entry) => {
          checkCancelled();
          // Resume: skip characters that already have appearance filled.
          const existing = existingChars.find((c) => c.id === entry.id || c.name === entry.name);
          if (existing && existing.appearance) {
            const extracted: ExtractedCharacter = {
              id: existing.id,
              name: existing.name,
              role: existing.role,
              appearance: existing.appearance,
              personality: existing.personality,
              wardrobe: existing.wardrobe,
            };
            set((s) => ({
              stages: { ...s.stages, characters: { ...s.stages.characters, [entry.id]: { status: "succeeded", data: extracted } } },
            }));
            return extracted;
          }
          const charJobId = await registerJob(projectId, `character: ${entry.name}`, {});
          set((s) => ({
            stages: { ...s.stages, characters: { ...s.stages.characters, [entry.id]: { status: "running", jobId: charJobId } } },
          }));
          jobsProgress(charJobId, 0).catch(() => {});

          const extracted = await expandCharacter({
            projectId,
            locale: params.locale,
            premise: outline.premise,
            character: entry,
            mood: params.mood,
          });
          checkCancelled();


          jobsComplete(charJobId).catch(() => {});
          set((s) => ({
            stages: { ...s.stages, characters: { ...s.stages.characters, [entry.id]: { status: "succeeded", data: extracted, jobId: charJobId } } },
          }));
          return extracted;
        }),
      );

      // Collect successful character cards.
      const cards: ExtractedCharacter[] = [];
      for (let i = 0; i < charResults.length; i++) {
        const r = charResults[i];
        if (r.status === "fulfilled") {
          cards.push(r.value);
        } else {
          const entry = roster[i];
          const msg = r.reason instanceof Error ? r.reason.message : String(r.reason);
          set((s) => ({
            stages: { ...s.stages, characters: { ...s.stages.characters, [entry.id]: { ...s.stages.characters[entry.id], status: "failed", error: msg } } },
          }));
          jobsFail(get().stages.characters[entry.id]?.jobId ?? "", msg).catch(() => {});
        }
      }

      // Merge characters into project tree.
      if (cards.length > 0) {
        useProjects.getState().mutateCurrent((p) => ({
          ...p,
          lookDev: { ...p.lookDev, characters: mergeCharacters(p.lookDev.characters, cards) },
        }));
      }
      await useProjects.getState().persistCurrent();
      set({ phase: "acts" });

      // ── Stage 2: Acts (parallel fan-out) ──────────────────────────────
      const projectChars = useProjects.getState().current?.lookDev.characters ?? [];
      const actSkeletons = outline.acts;
      const actSlots: Record<string, StageSlot<Act>> = {};
      for (const a of actSkeletons) {
        actSlots[a.id] = { status: "queued" };
      }
      set((s) => ({ stages: { ...s.stages, acts: actSlots } }));

      const actResults = await Promise.allSettled(
        actSkeletons.map(async (skeleton) => {
          checkCancelled();
          // Resume: skip acts that already have scenes with shots.
          const existingAct = existingActs.find((a) => a.id === skeleton.id);
          if (existingAct && existingAct.scenes.length > 0 && existingAct.scenes.some((s) => s.shots.length > 0)) {
            set((s) => ({
              stages: { ...s.stages, acts: { ...s.stages.acts, [skeleton.id]: { status: "succeeded", data: existingAct } } },
            }));
            return { act: existingAct, characters: [] };
          }
          const actJobId = await registerJob(projectId, `act: ${skeleton.title}`, { actId: skeleton.id });
          set((s) => ({
            stages: { ...s.stages, acts: { ...s.stages.acts, [skeleton.id]: { status: "running", jobId: actJobId } } },
            actBuffers: { ...s.actBuffers, [skeleton.id]: "" },
          }));
          jobsProgress(actJobId, 0).catch(() => {});

          const result = await expandAct({
            projectId,
            locale: params.locale,
            premise: outline.premise,
            characters: projectChars,
            act: skeleton,
            onDelta: (_d, acc) => set((s) => ({ actBuffers: { ...s.actBuffers, [skeleton.id]: acc } })),
          });
          checkCancelled();

          // Write screenplay/acts/<id>.json.
          await writePartial(projectId, `screenplay/acts/${skeleton.id}.json`, jsonBytes(result.act));

          jobsComplete(actJobId).catch(() => {});
          set((s) => ({
            stages: { ...s.stages, acts: { ...s.stages.acts, [skeleton.id]: { status: "succeeded", data: result.act, jobId: actJobId } } },
            actBuffers: { ...s.actBuffers, [skeleton.id]: "" },
          }));
          return result;
        }),
      );

      // Collect successful acts.
      const fleshedActs: Act[] = [];
      for (let i = 0; i < actResults.length; i++) {
        const r = actResults[i];
        if (r.status === "fulfilled") {
          fleshedActs.push(r.value.act);
          // Merge any new characters.
          if (r.value.characters.length > 0) {
            useProjects.getState().mutateCurrent((p) => ({
              ...p,
              lookDev: { ...p.lookDev, characters: mergeCharacters(p.lookDev.characters, r.value.characters) },
            }));
          }
        } else {
          const skeleton = actSkeletons[i];
          const msg = r.reason instanceof Error ? r.reason.message : String(r.reason);
          set((s) => ({
            stages: { ...s.stages, acts: { ...s.stages.acts, [skeleton.id]: { ...s.stages.acts[skeleton.id], status: "failed", error: msg } } },
          }));
        }
      }

      // Merge acts into screenplay tree (order by outline).
      const orderedActs = outline.acts
        .map((sk) => fleshedActs.find((a) => a.id === sk.id))
        .filter((a): a is Act => a !== undefined);
      useProjects.getState().mutateCurrent((p) => ({
        ...p,
        screenplay: { ...p.screenplay, acts: orderedActs },
      }));
      await useProjects.getState().persistCurrent();
      set({ phase: "music" });

      // ── Stage 3: Music brief ──────────────────────────────────────────
      checkCancelled();
      if (existingMusic) {
        // Resume: music brief already exists.
        set((s) => ({
          stages: { ...s.stages, music: { status: "succeeded", data: existingMusic } },
          phase: "done",
        }));
      } else {
        const musicJobId = await registerJob(projectId, "music brief", {});
        set((s) => ({ stages: { ...s.stages, music: { status: "running", jobId: musicJobId } } }));
        jobsProgress(musicJobId, 0).catch(() => {});

        const brief = await expandMusicBrief({
          projectId,
          locale: params.locale,
          premise: outline.premise,
          acts: orderedActs,
          mood: params.mood,
        });
        checkCancelled();

        // Write music_brief.json + merge into project tree.
        await writePartial(projectId, "music_brief.json", jsonBytes(brief));
        useProjects.getState().mutateCurrent((p) => ({ ...p, musicBrief: brief }));

        jobsComplete(musicJobId).catch(() => {});
        set((s) => ({
          stages: { ...s.stages, music: { status: "succeeded", data: brief, jobId: musicJobId } },
          phase: "done",
        }));
      }

      // Final persist.
      await useProjects.getState().persistCurrent();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      // Fail any still-running catalog jobs so the bell doesn't show perpetual spinners.
      const { stages } = get();
      const allSlots = [
        stages.outline,
        stages.music,
        ...Object.values(stages.characters),
        ...Object.values(stages.acts),
      ];
      for (const slot of allSlots) {
        if (slot.jobId && (slot.status === "running" || slot.status === "queued")) {
          jobsFail(slot.jobId, msg).catch(() => {});
        }
      }
      set({ error: msg, phase: "idle" });
    }
  },
}));
