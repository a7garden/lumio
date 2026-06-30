import type { StylePreset } from "@/lib/project";

/**
 * Curated one-tap style presets (the badge row in `/style` and the new-project
 * dialog). Each `direction` is a partial `VisualDirection` applied over
 * `DEFAULT_VISUAL_DIRECTION` via `applyPreset`. Labels are i18n keys under the
 * `style.preset.*` namespace.
 */
export const STYLE_PRESETS: StylePreset[] = [
  {
    id: "cinematic-live-action",
    labelKey: "style.preset.cinematicLiveAction",
    direction: {
      medium: "live-action",
      realism: 0.85,
      cinematography: ["anamorphic", "shallow depth of field"],
      palette: { warmth: 0, saturation: 0.6, scheme: "natural" },
      lighting: "naturalistic",
      filmGrain: 0.2,
      mood: ["cinematic"],
    },
  },
  {
    id: "neo-noir",
    labelKey: "style.preset.neoNoir",
    direction: {
      medium: "noir-bw",
      realism: 0.8,
      cinematography: ["anamorphic", "shallow depth of field"],
      palette: { warmth: -0.3, saturation: 0.1, scheme: "monochrome" },
      lighting: "low-key",
      filmGrain: 0.5,
      mood: ["neo-noir", "tense"],
    },
  },
  {
    id: "anime-cel",
    labelKey: "style.preset.animeCel",
    direction: {
      medium: "2d-anime",
      realism: 0.2,
      cinematography: ["shallow depth of field"],
      palette: { warmth: 0.1, saturation: 0.8, scheme: "high-contrast" },
      lighting: "high-key",
      filmGrain: 0,
      mood: ["animated", "expressive"],
    },
  },
  {
    id: "3d-animation",
    labelKey: "style.preset.threeDAnimation",
    direction: {
      medium: "3d-animation",
      realism: 0.4,
      cinematography: ["shallow depth of field"],
      palette: { warmth: 0.1, saturation: 0.7, scheme: "natural" },
      lighting: "high-key",
      filmGrain: 0,
      mood: ["animated", "warm"],
    },
  },
  {
    id: "watercolor-storybook",
    labelKey: "style.preset.watercolorStorybook",
    direction: {
      medium: "watercolor",
      realism: 0.1,
      cinematography: [],
      palette: { warmth: 0.2, saturation: 0.5, scheme: "pastel" },
      lighting: "naturalistic",
      filmGrain: 0.1,
      mood: ["dreamy", "soft"],
    },
  },
  {
    id: "concept-art",
    labelKey: "style.preset.conceptArt",
    direction: {
      medium: "concept-art",
      realism: 0.7,
      cinematography: ["shallow depth of field"],
      palette: { warmth: 0, saturation: 0.7, scheme: "high-contrast" },
      lighting: "moody",
      filmGrain: 0.1,
      mood: ["epic", "atmospheric"],
    },
  },
  {
    id: "retro-vhs",
    labelKey: "style.preset.retroVhs",
    direction: {
      medium: "live-action",
      realism: 0.6,
      cinematography: ["handheld"],
      palette: { warmth: 0.4, saturation: 0.5, scheme: "duotone" },
      lighting: "naturalistic",
      filmGrain: 0.7,
      era: "1980s",
      mood: ["nostalgic", "lo-fi"],
    },
  },
  {
    id: "claymation",
    labelKey: "style.preset.claymation",
    direction: {
      medium: "stop-motion",
      realism: 0.3,
      cinematography: ["shallow depth of field"],
      palette: { warmth: 0.2, saturation: 0.6, scheme: "natural" },
      lighting: "naturalistic",
      filmGrain: 0.3,
      mood: ["handcrafted", "warm"],
    },
  },
];

