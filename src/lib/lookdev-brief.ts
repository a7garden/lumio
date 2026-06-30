import type { TimeOfDay } from "@/lib/project";

/**
 * Look-dev scaffolding data — curated dimensions that chip-select into
 * Character.appearance or compile into a Location prompt.
 *
 * Each array drives a badge/slider row on the look-dev screen. Labels are i18n
 * keys under `lookDev.scaffolding.*`.
 */

// ── Character appearance dimensions ────────────────────────────────────────

export const AGE_BANDS = [
  { value: "child", labelKey: "lookDev.scaffolding.ageChild" },
  { value: "teen", labelKey: "lookDev.scaffolding.ageTeen" },
  { value: "young-adult", labelKey: "lookDev.scaffolding.ageYoungAdult" },
  { value: "middle-aged", labelKey: "lookDev.scaffolding.ageMiddleAged" },
  { value: "elderly", labelKey: "lookDev.scaffolding.ageElderly" },
] as const;

export const BUILD_TAGS = [
  { value: "slender", labelKey: "lookDev.scaffolding.buildSlender", clause: "slender build" },
  { value: "average", labelKey: "lookDev.scaffolding.buildAverage", clause: "average build" },
  { value: "muscular", labelKey: "lookDev.scaffolding.buildMuscular", clause: "muscular build" },
] as const;

export const GENDER_PRESENTATIONS = [
  { value: "feminine", labelKey: "lookDev.scaffolding.genderFeminine", clause: "feminine features" },
  { value: "androgynous", labelKey: "lookDev.scaffolding.genderAndrogynous", clause: "androgynous features" },
  { value: "masculine", labelKey: "lookDev.scaffolding.genderMasculine", clause: "masculine features" },
] as const;

export const HAIR_LENGTHS = [
  { value: "short", labelKey: "lookDev.scaffolding.hairShort" },
  { value: "mid", labelKey: "lookDev.scaffolding.hairMid" },
  { value: "long", labelKey: "lookDev.scaffolding.hairLong" },
] as const;

export const HAIR_COLORS = [
  { value: "black", labelKey: "lookDev.scaffolding.hairBlack" },
  { value: "brown", labelKey: "lookDev.scaffolding.hairBrown" },
  { value: "blonde", labelKey: "lookDev.scaffolding.hairBlonde" },
  { value: "red", labelKey: "lookDev.scaffolding.hairRed" },
  { value: "grey", labelKey: "lookDev.scaffolding.hairGrey" },
  { value: "white", labelKey: "lookDev.scaffolding.hairWhite" },
] as const;

export const EYE_COLORS = [
  { value: "brown", labelKey: "lookDev.scaffolding.eyesBrown" },
  { value: "blue", labelKey: "lookDev.scaffolding.eyesBlue" },
  { value: "green", labelKey: "lookDev.scaffolding.eyesGreen" },
  { value: "grey", labelKey: "lookDev.scaffolding.eyesGrey" },
  { value: "hazel", labelKey: "lookDev.scaffolding.eyesHazel" },
  { value: "amber", labelKey: "lookDev.scaffolding.eyesAmber" },
] as const;

export const FEATURE_CHIPS = [
  { value: "beard", labelKey: "lookDev.scaffolding.featureBeard", clause: "beard" },
  { value: "scar", labelKey: "lookDev.scaffolding.featureScar", clause: "scar" },
  { value: "tattoo", labelKey: "lookDev.scaffolding.featureTattoo", clause: "tattoo" },
  { value: "freckles", labelKey: "lookDev.scaffolding.featureFreckles", clause: "freckles" },
  { value: "glasses", labelKey: "lookDev.scaffolding.featureGlasses", clause: "glasses" },
  { value: "cybernetic", labelKey: "lookDev.scaffolding.featureCybernetic", clause: "cybernetic" },
] as const;

// ── Location dimensions (transient badge state → compiled prompt) ─────────

export const WEATHER_TAGS = [
  { value: "clear", labelKey: "lookDev.scaffolding.weatherClear" },
  { value: "overcast", labelKey: "lookDev.scaffolding.weatherOvercast" },
  { value: "rain", labelKey: "lookDev.scaffolding.weatherRain" },
  { value: "fog", labelKey: "lookDev.scaffolding.weatherFog" },
  { value: "snow", labelKey: "lookDev.scaffolding.weatherSnow" },
  { value: "storm", labelKey: "lookDev.scaffolding.weatherStorm" },
] as const;

export const ATMOSPHERE_CHIPS = [
  { value: "cozy", labelKey: "lookDev.scaffolding.atmoCozy" },
  { value: "tense", labelKey: "lookDev.scaffolding.atmoTense" },
  { value: "desolate", labelKey: "lookDev.scaffolding.atmoDesolate" },
  { value: "vibrant", labelKey: "lookDev.scaffolding.atmoVibrant" },
  { value: "ominous", labelKey: "lookDev.scaffolding.atmoOminous" },
  { value: "melancholic", labelKey: "lookDev.scaffolding.atmoMelancholic" },
] as const;

const TOD_DESCRIPTOR: Record<TimeOfDay, string> = {
  day: "daytime",
  night: "night",
  dawn: "dawn, soft light",
  dusk: "dusk, blue hour",
};

// ── Helpers ────────────────────────────────────────────────────────────────

/** Append a phrase to an existing text with proper comma joining. */
export function insertPhrase(text: string, phrase: string): string {
  if (!text.trim()) return phrase;
  const trimmed = text.trimEnd();
  const lastChar = trimmed.slice(-1);
  const joiner = lastChar === "," || lastChar === "." || lastChar === ";" ? " " : ", ";
  return trimmed + joiner + phrase;
}

// ── Location prompt compiler ───────────────────────────────────────────────

export interface LocationBadgeState {
  interior?: boolean; // true = interior, false = exterior
  timeOfDay?: TimeOfDay;
  weather?: string;
  moods: string[];
  scale?: number; // 0 intimate … 1 vista
  population?: number; // 0 empty … 1 crowded
}

export const DEFAULT_LOCATION_STATE: LocationBadgeState = {
  moods: [],
};

/**
 * Compose a transient location badge state into a prompt clause.
 * Orthogonal to `compileStyleBrief()` — never re-states medium/palette/warmth.
 */
export function compileLocationBrief(s: LocationBadgeState): string {
  const parts: string[] = [];

  // Interior/exterior
  if (s.interior !== undefined) {
    parts.push(s.interior ? "interior, enclosed space" : "exterior, open air");
  }

  // Time-of-day
  if (s.timeOfDay) {
    parts.push(TOD_DESCRIPTOR[s.timeOfDay]);
  }

  // Weather
  if (s.weather) {
    parts.push(s.weather);
  }

  // Atmosphere / mood
  if (s.moods.length > 0) {
    parts.push(s.moods.join(", ") + " atmosphere");
  }

  // Scale — only emit extremes
  if (s.scale !== undefined) {
    if (s.scale < 0.3) parts.push("intimate framing");
    else if (s.scale > 0.7) parts.push("wide vista");
  }

  // Population — only emit extremes
  if (s.population !== undefined) {
    if (s.population < 0.3) parts.push("empty");
    else if (s.population > 0.7) parts.push("crowded");
  }

  return parts.join(", ");
}

// ── Character shot brief compiler (Phase B) ────────────────────────────────

import type { Character } from "@/lib/project";

/** Compile a Character's profile (role/wardrobe/personality/appearance) into
 *  a prompt clause for key-frame and s2v shot generation. */
export function compileCharacterShotBrief(c: Character): string {
  const parts: string[] = [];
  if (c.appearance?.trim()) parts.push(c.appearance.trim());
  if (c.wardrobe?.trim()) parts.push(`wearing ${c.wardrobe.trim()}`);
  if (c.role?.trim()) parts.push(c.role.trim());
  return parts.length > 0 ? `(${parts.join(", ")})` : "";
}
