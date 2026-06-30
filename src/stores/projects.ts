import { create } from "zustand";
import {
  createProject as createProjectCmd,
  deleteProject as deleteProjectCmd,
  listProjects,
  openProject as openProjectCmd,
  saveProject as saveProjectCmd,
  type CreateProjectRequest,
  type Project,
  type ProjectSummary,
} from "@/lib/project";

/**
 * localStorage key for the most recently opened project id. Restored on boot
 * so the app re-enters the project the user left off in — keeps "project at the
 * center" meaningful across restarts. Mirrors the direct-localStorage pattern
 * used by the settings store.
 */
const LAST_PROJECT_KEY = "lumio.lastProject";

/**
 * Project domain store. `list` holds the dashboard summaries; `current` is the
 * fully-opened project tree the pipeline phases mutate. Mutations go through
 * `mutateCurrent` (immutably update the in-memory tree) followed by
 * `persistCurrent` (write through to disk). This keeps the UI snappy while
 * making saves explicit — generation triggers a persist, plain edits may batch.
 */
interface ProjectsState {
  list: ProjectSummary[];
  current: Project | null;
  loading: boolean;
  error: string | null;
  booting: boolean;

  loadList: () => Promise<void>;
  /** Load the list, then restore the last-opened project (if it still exists). */
  bootstrap: () => Promise<void>;
  open: (id: string) => Promise<void>;
  create: (req: CreateProjectRequest) => Promise<Project>;
  remove: (id: string) => Promise<void>;
  close: () => void;

  /** Immutably update the current project tree (does NOT persist). */
  mutateCurrent: (updater: (project: Project) => Project) => void;
  /** Replace the current project entirely (e.g. after merging a save response). */
  setCurrent: (project: Project) => void;
  /** Persist the current tree to disk; updates the stored `updatedAt`. */
  persistCurrent: () => Promise<void>;
}

export const useProjects = create<ProjectsState>((set, get) => ({
  list: [],
  current: null,
  loading: false,
  error: null,
  booting: true,

  async loadList() {
    set({ loading: true, error: null });
    try {
      const list = await listProjects();
      set({ list, loading: false });
    } catch (e) {
      set({ loading: false, error: String(e) });
    }
  },

  async bootstrap() {
    set({ booting: true });
    try {
      await get().loadList();
      const lastId = localStorage.getItem(LAST_PROJECT_KEY);
      // Only restore if the id is still present in the list; a deleted project
      // id in storage is silently dropped rather than throwing.
      if (lastId && get().list.some((p) => p.id === lastId)) {
        await get().open(lastId);
      }
    } finally {
      // Releases the boot gate. `booting` starts true so the very first paint
      // shows the neutral loading state instead of flashing the no-project CTA
      // before the last-project restore resolves.
      set({ booting: false });
    }
  },

  async open(id) {
    set({ loading: true, error: null });
    try {
      // Best-effort persist the outgoing project so a pending edit (e.g. a
      // half-typed scenario) isn't lost when switching via the header switcher.
      const outgoing = get().current;
      if (outgoing) {
        try {
          await saveProjectCmd(outgoing);
        } catch {
          /* ignore — switching must not be blocked by a save failure */
        }
      }
      const current = await openProjectCmd(id);
      set({ current, loading: false });
      localStorage.setItem(LAST_PROJECT_KEY, id);
    } catch (e) {
      set({ loading: false, error: String(e) });
    }
  },

  async create(req) {
    const project = await createProjectCmd(req);
    // Optimistically refresh the dashboard list and select the new project.
    await get().loadList();
    set({ current: project });
    localStorage.setItem(LAST_PROJECT_KEY, project.id);
    return project;
  },

  async remove(id) {
    await deleteProjectCmd(id);
    if (get().current?.id === id) {
      set({ current: null });
      localStorage.removeItem(LAST_PROJECT_KEY);
    }
    await get().loadList();
  },

  close() {
    set({ current: null });
    localStorage.removeItem(LAST_PROJECT_KEY);
  },

  mutateCurrent(updater) {
    const current = get().current;
    if (!current) return;
    set({ current: updater(current) });
  },

  setCurrent(project) {
    set({ current: project });
  },

  async persistCurrent() {
    const current = get().current;
    if (!current) return;
    try {
      const saved = await saveProjectCmd(current);
      set({ current: saved });
      await get().loadList();
    } catch (e) {
      set({ error: String(e) });
    }
  },
}));
