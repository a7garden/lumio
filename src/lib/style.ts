import type {
  LightingTag,
  PaletteScheme,
  RenderMedium,
  VisualDirection,
} from "@/lib/project";

/**
 * Visual-direction → prompt-string compiler.
 *
 * One `VisualDirection` object is the single source of aesthetic truth. This
 * module turns it into three prompt fragments consumed across the pipeline:
 *
 *  - `compileStyleSuffix(vd)` — ≤ ~110 chars, appended to each per-shot video
 *    prompt as the reserved `style:` line (docs/06 §2 budgets 100 chars for it).
 *  - `compileStyleBrief(vd)`  — a longer phrase prepended to every image-gen
 *    prompt (character faces, key frames, location refs) so stills share the
 *    film's medium/light/grade.
 *  - `compileMoodHint(vd)`    — fed to the screenplay-expansion `mood:` line so
 *    M3 drafts scenes whose tone matches the direction.
 *
 * Grounded in `docs/06-prompt-engineering.md` (style line) and the Hailuo
 * prompt vocabulary.
 */

/** Cinematic live-action starting point for new projects. */
export const DEFAULT_VISUAL_DIRECTION: VisualDirection = {
  medium: "live-action",
  realism: 0.8,
  cinematography: ["anamorphic", "shallow depth of field"],
  palette: { warmth: 0, saturation: 0.6, scheme: "natural" },
  lighting: "naturalistic",
  mood: [],
  filmGrain: 0.2,
};

const MEDIUM_DESCRIPTOR: Record<RenderMedium, string> = {
  "live-action": "live-action",
  "3d-animation": "3D animation",
  "2d-anime": "anime, cel-shaded",
  "2d-cartoon": "2D cartoon, flat shading",
  watercolor: "watercolor",
  "oil-painting": "oil painting",
  "concept-art": "digital concept art",
  "stop-motion": "stop-motion",
  "pixel-art": "pixel art",
  "noir-bw": "black-and-white film noir",
};

const LIGHTING_DESCRIPTOR: Record<LightingTag, string> = {
  naturalistic: "natural lighting",
  "high-key": "high-key lighting",
  "low-key": "low-key lighting",
  neon: "neon lighting",
  "golden-hour": "golden-hour lighting",
  moody: "moody lighting",
};

const SCHEME_WORD: Record<PaletteScheme, string | null> = {
  natural: null,
  "teal-orange": "teal-orange grade",
  monochrome: "monochrome",
  duotone: "duotone",
  pastel: "pastel tones",
  "high-contrast": "high contrast",
};

function clamp(n: number, lo = 0, hi = 1): number {
  return Math.max(lo, Math.min(hi, n));
}

/** Realism only means something for mediums that can be photoreal. */
function realismWord(vd: VisualDirection): string | null {
  const photorealMediums: RenderMedium[] = [
    "live-action",
    "concept-art",
    "noir-bw",
  ];
  if (!photorealMediums.includes(vd.medium)) return null;
  const r = clamp(vd.realism);
  if (r > 0.66) return "photorealistic";
  if (r < 0.33) return "stylized";
  return null;
}

function paletteWords(vd: VisualDirection): string[] {
  const out: string[] = [];
  const scheme = SCHEME_WORD[vd.palette.scheme];
  if (scheme) out.push(scheme);
  if (vd.palette.warmth > 0.4) out.push("warm tones");
  else if (vd.palette.warmth < -0.4) out.push("cool tones");
  const sat = clamp(vd.palette.saturation);
  if (sat > 0.66) out.push("vibrant");
  else if (sat < 0.33) out.push("muted");
  return out;
}

/** Truncate a comma-joined phrase to `max` chars on the last full clause. */
function capWords(words: string[], max: number): string {
  const out: string[] = [];
  let len = 0;
  for (const w of words) {
    const add = w.length + (out.length ? 2 : 0);
    if (len + add > max) break;
    out.push(w);
    len += add;
  }
  return out.join(", ");
}

/**
 * Compact style suffix for the per-shot video `style:` line.
 * Keeps the docs/06 ~100-char budget; never invents camera verbs.
 */
export function compileStyleSuffix(vd: VisualDirection): string {
  const words: string[] = [MEDIUM_DESCRIPTOR[vd.medium]];
  const r = realismWord(vd);
  if (r) words.push(r);
  // Cinematography vocab is already prompt-ready; take the first two.
  words.push(...vd.cinematography.slice(0, 2));
  words.push(LIGHTING_DESCRIPTOR[vd.lighting]);
  words.push(...paletteWords(vd));
  if (clamp(vd.filmGrain) > 0.5) words.push("film grain");
  if (vd.era) words.push(vd.era);
  if (vd.freeform?.trim()) words.push(vd.freeform.trim());
  return capWords(words, 110);
}

/**
 * Longer brief prepended to image-generation prompts so character faces, key
 * frames, and location refs share the film's look. No length cap.
 */
export function compileStyleBrief(vd: VisualDirection): string {
  const parts: string[] = [MEDIUM_DESCRIPTOR[vd.medium], "visual style"];
  const r = realismWord(vd);
  if (r) parts.push(r);
  if (vd.cinematography.length) parts.push(vd.cinematography.join(", "));
  parts.push(LIGHTING_DESCRIPTOR[vd.lighting]);
  parts.push(...paletteWords(vd));
  if (clamp(vd.filmGrain) > 0.5) parts.push("subtle film grain");
  if (vd.era) parts.push(`${vd.era} era`);
  if (vd.freeform?.trim()) parts.push(vd.freeform.trim());
  return parts.join(", ");
}

/** Tone hint for the screenplay-expansion `mood:` line (docs/06 user prompt). */
export function compileMoodHint(vd: VisualDirection): string {
  const tone: string[] = [];
  if (vd.medium === "noir-bw") tone.push("noir");
  if (vd.medium === "2d-anime" || vd.medium === "2d-cartoon") tone.push("animated");
  tone.push(...vd.mood);
  if (vd.era) tone.push(vd.era);
  return tone.filter(Boolean).join(", ");
}

/** Deep-merge a preset's partial direction over the defaults (non-destructive). */
export function applyPreset(
  base: VisualDirection,
  preset: Partial<VisualDirection>,
): VisualDirection {
  return {
    ...base,
    ...preset,
    palette: { ...base.palette, ...preset.palette },
    cinematography: preset.cinematography ?? base.cinematography,
    mood: preset.mood ?? base.mood,
  };
}
