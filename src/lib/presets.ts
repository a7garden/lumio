import { presetsGet, type GenerationPresets } from "@/lib/project";

/**
 * Simple in-memory cache for project presets, keyed by projectId.
 * Cleared on set; lifetime is the session.
 */
const cache = new Map<string, GenerationPresets | null>();

/**
 * Load generation presets for a project, cached for the session.
 * Returns `null` when no presets have been configured.
 */
export async function loadProjectPresets(
  projectId: string,
): Promise<GenerationPresets | null> {
  if (cache.has(projectId)) return cache.get(projectId)!;
  const p = await presetsGet(projectId);
  cache.set(projectId, p);
  return p;
}

/** Invalidate the cached presets for a project (call after presetsSet). */
export function invalidatePresetsCache(projectId: string) {
  cache.delete(projectId);
}
