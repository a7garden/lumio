import { generateImages } from "@/lib/tauri";
import { saveImageAsset, type Asset, type AssetSource } from "@/lib/project";
import { loadProjectPresets } from "@/lib/presets";

/**
 * Asset orchestration helpers that bridge generation → local persistence. Each
 * returns a fully-formed `Asset`; the caller links its id into the data model
 * (LookDev reference, Shot.keyFrame, etc.) and persists the project.
 */

export interface ImageGenOptions {
  aspectRatio?: string;
  /** Existing face/subject image URL — drives `image-01` subject consistency. */
  subjectReferenceUrl?: string;
  count?: number;
}

/** Generate images via `image-01` and persist the first as a local asset. */
export async function generateAndPersistImage(
  projectId: string,
  prompt: string,
  source: AssetSource,
  opts: ImageGenOptions = {},
): Promise<Asset> {
  const presets = await loadProjectPresets(projectId);
  const aspectRatio = opts.aspectRatio ?? presets?.image?.aspectRatio;
  const count = opts.count ?? presets?.image?.count ?? 1;
  const images = await generateImages({
    prompt,
    aspectRatio,
    subjectReferenceUrl: opts.subjectReferenceUrl,
    count,
  });
  const first = images[0];
  if (!first) throw new Error("image generation returned no results");
  return saveImageAsset({
    projectId,
    dataUrl: first.preview,
    source: { ...source, prompt },
  });
}
