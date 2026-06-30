import { compileMoodHint, compileStyleBrief } from "@/lib/style";
import type { MusicCue, Project, Scene } from "@/lib/project";

/**
 * Stateless compile step: scene + chip + slider + freeform → `prompt: string`
 * for the MiniMax `music-2.6` request body.
 *
 * Sits next to the existing `compileStyleBrief` / `compileLocationBrief` /
 * `compileCharacterShotBrief` helpers in `lookdev-brief.ts`. Lives in its
 * own file (not `lookdev-brief.ts`) because music composition is the
 * music page's concern, not look-dev.
 *
 * **Coexistence with `Project.musicBrief`** (the stateful cue sheet in
 * `src-tauri/src/project/model.rs:402`, mirrored in
 * `src/lib/project.ts:111`): when `project.musicBrief?.global` is set,
 * its `mood` / `genre` / `suggestedBpm` fields **override** the
 * corresponding compile-step slots. The chip/slider UI is then a
 * *view* of the cue sheet, not a separate state.
 *
 * **No length cap is applied here.** docs/06's ~120-char budget is a
 * screenplay (M3 text) constraint, not a music-2.6 prompt constraint.
 * The MiniMax music endpoint accepts much longer prompts; truncating
 * the director's free-form instructions is the wrong default. The
 * compose UI surfaces the prompt length in a small counter so the
 * director can self-regulate.
 *
 * Pure function. Snapshot fixtures in `music-prompt.test.ts`.
 */

export type MoodChip =
  | "tense"
  | "melancholy"
  | "uplifting"
  | "mysterious"
  | "romantic"
  | "epic"
  | "playful"
  | "dreamy"
  | "dark"
  | "hopeful"
  | "ominous"
  | "serene";

export type GenreChip =
  | "orchestral"
  | "piano"
  | "synthwave"
  | "lofi"
  | "rock"
  | "jazz"
  | "electronic"
  | "ambient"
  | "acoustic"
  | "cinematic"
  | "choral"
  | "world";

/** The two orthogonal chip groups the music page exposes. */
export interface MusicChips {
  /** 0..3 mood chips; UI caps at 3 (clicking a 4th swaps with the oldest). */
  moods: MoodChip[];
  /** 1..3 genre chips; same swap rule. The cue sheet's `global.genre`
   *  counts as a fourth implicit chip when set. */
  genres: GenreChip[];
}

/** Compile step input. See `docs/19-music-screen-ui.md` §2.1. */
export interface MusicPromptInput {
  project: Project;
  /** When set, biases the prompt to that scene's heading / location /
   *  time-of-day. Unset = whole-film theme (credits, montage). */
  scene?: Scene;
  /** User-selected chip state. May be partially populated when the
   *  cue sheet overrides (see file header). */
  chips: MusicChips;
  /** Slider value 60..160. The cue sheet's `suggestedBpm` wins when
   *  set; the slider is then a view, not a write. */
  tempoBpm?: number;
  /** Director's free-form additions, typed verbatim. */
  freeform: string;
}

/** Pick the effective mood, BPM, and genre by reading cue sheet first. */
function readCueOverride(input: MusicPromptInput): {
  moodOverride: string | null;
  bpmOverride: number | null;
  genreOverride: string | null;
} {
  const cue: MusicCue | undefined = input.project.musicBrief?.global;
  return {
    moodOverride: cue?.mood?.trim() ? cue.mood.trim() : null,
    bpmOverride:
      typeof cue?.suggestedBpm === "number" && Number.isFinite(cue.suggestedBpm)
        ? cue.suggestedBpm
        : null,
    genreOverride: cue?.genre?.trim() ? cue.genre.trim() : null,
  };
}

/**
 * Compile the music prompt. Pure function — no I/O, no Date.now(),
 * no randomness.
 *
 * Output is empty (not null) when every input slot is empty so the
 * UI can show "Add some chips or text to start" without a special
 * case. The caller decides whether to block Generate on empty.
 *
 * Algorithm (docs/19 §2.3):
 *   1. Scene anchor   (if `scene` set)
 *   2. Mood anchor    (cue `global.mood` wins; else `compileMoodHint`)
 *   3. Style suffix   (always present, from `compileStyleBrief`)
 *   4. Mood chips     (additive; ignored when step 2 came from the cue)
 *   5. Genre          (cue `global.genre` wins; else chip selection,
 *                      first token suffixed with " instrumentation")
 *   6. Tempo          (cue `global.suggestedBpm` wins; else slider)
 *   7. Freeform       (verbatim, last clause)
 *
 * Clauses are joined with ", ". Empty clauses are skipped.
 */
export function compileMusicPrompt(input: MusicPromptInput): string {
  const cue = readCueOverride(input);
  const parts: string[] = [];

  if (input.scene) {
    parts.push(
      `for scene: ${input.scene.heading} (${input.scene.location}, ${input.scene.timeOfDay})`,
    );
  }

  const moodPhrase = cue.moodOverride ?? compileMoodHint(input.project.visualDirection);
  if (moodPhrase) parts.push(moodPhrase);

  const styleSuffix = compileStyleBrief(input.project.visualDirection);
  if (styleSuffix) parts.push(styleSuffix);

  if (input.chips.moods.length > 0) parts.push(input.chips.moods.join(" "));

  if (cue.genreOverride) {
    parts.push(`${cue.genreOverride} instrumentation`);
  } else if (input.chips.genres.length > 0) {
    const [first, ...rest] = input.chips.genres;
    const firstClause = `${first} instrumentation`;
    parts.push(rest.length > 0 ? `${firstClause}, ${rest.join(", ")}` : firstClause);
  }

  const bpm = cue.bpmOverride ?? input.tempoBpm;
  if (typeof bpm === "number" && Number.isFinite(bpm)) {
    parts.push(`~${Math.round(bpm)} BPM`);
  }

  const freeform = input.freeform.trim();
  if (freeform) parts.push(freeform);

  return parts.join(", ");
}
