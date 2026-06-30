import { loadProjectPresets } from "@/lib/presets";

import { generateText, onTextDelta, type ChatMessage, type TextDelta } from "@/lib/tauri";
import type {
  AspectRatio,
  Locale,
  Project,
  Character,
  Screenplay,
  Act,
  Scene,
  Shot,
  DialogueLine,
  ShotMode,
  Resolution,
  TimeOfDay,
  Outline,
  CharacterRoster,
  ActSkeleton,
  MusicBrief,
  MusicCue,
  ActMusicCue,
} from "@/lib/project";

/**
 * Scenario → structured screenplay via MiniMax-M3 (doc 06). M3 returns a JSON
 * document matching the data model; we extract it defensively (it sometimes
 * wraps output in prose/fences) and normalize every field so the downstream
 * pipeline never sees a missing id, mode, or status.
 */

/** Error carrying a stable code the UI can translate. */
export class ScreenplayError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = "ScreenplayError";
  }
}

export type ScreenplayLength = "short" | "feature";
export interface ExpandScreenplayParams {
   projectId: string;
  scenario: string;
  locale: Locale;
  length?: ScreenplayLength;
  aspectRatio: AspectRatio;
  mood?: string;
  /** Optional: streaming progress callback (per M3 delta). */
  onDelta?: (delta: string, accumulated: string) => void;
}

/** A character card extracted from the M3 expansion (text only, no images). */
export interface ExtractedCharacter {
  id: string;
  name: string;
  role?: string;
  appearance?: string;
  personality?: string;
  wardrobe?: string;
}

/** Result of an M3 screenplay expansion: structured tree + character cards. */
export interface ExpandScreenplayResult {
  screenplay: Screenplay;
  characters: ExtractedCharacter[];
  /** Stable warning code (e.g. "truncated"); translated by the UI. */
  warning?: string;
}

const SHOT_TARGETS: Record<ScreenplayLength, number> = {
  short: 12,
  feature: 45,
};

const CAMERA_VOCAB = [
  "Truck left", "Truck right", "Pan left", "Pan right", "Push in", "Pull out",
  "Pedestal up", "Pedestal down", "Tilt up", "Tilt down", "Zoom in", "Zoom out",
  "Shake", "Tracking shot", "Static shot",
];

/** The M3 system prompt (doc 06 §1), parameterized by locale + shot target. */
function buildSystemPrompt(locale: Locale, shotTarget: number): string {
  return `You are the screenplay editor for Lumio, a generative film studio.

OUTPUT FORMAT (non-negotiable):
- Reply with a single JSON object. No prose, no fences, no commentary.
- Schema (TypeScript, see docs/04-data-model.md):
    {
      "characters": [
        {
          "id": "char-<key>", "name": string,
          "role": string,             // protagonist | antagonist | supporting | narrator
          "appearance": string,       // physical look — drives face generation
          "personality": string,      // 2–6 words
          "wardrobe": string          // signature costume
        }
      ],
      "acts": [
        {
          "id": "act-<n>", "title": string, "summary": string,
          "scenes": [
            {
              "id": "scene-<n>",
              "heading": string,             // "INT. COFFEE SHOP — DAY"
              "location": string,
              "timeOfDay": "day" | "night" | "dawn" | "dusk",
              "mood": string,                // 3–8 words
              "dialogue": [
                { "id": "d-<n>", "characterId": string,
                  "text": string, "direction"?: string }
              ],
              "shots": [
                {
                  "id": "shot-<n>", "index": <int>,
                  "shotType": "WIDE"|"EST"|"OTS"|"MS"|"MCU"|"CU"|"ECU"|"INSERT",
                  "description": string,       // director's intent (1–2 sentences)
                  "cameraCommands": string[],  // e.g. ["Push in","Static shot"]
                  "mode": "t2v"|"i2v"|"fl2v"|"s2v",
                  "duration": 6 | 10,
                  "resolution": "720P"|"768P"|"1080P"
                }
              ],
              "lookDevRefs": string[]
            }
          ]
        }
      ],
      "rawExpand": string                   // 1–3 sentence logline
    }

RULES:
- Reply in locale "${locale}" (en | ko). All natural-language fields
  (heading, location, mood, summary, description, dialogue.text, and the
  character name/appearance/personality/wardrobe) MUST be in that locale.
  The JSON KEYS stay English regardless of locale.
- Write ~${shotTarget} shots in total, distributed across 2–4 acts.
- Extract EVERY speaking character into the top-level "characters" array. The
  "id" MUST equal the characterId used in dialogue lines so each line resolves
  to a card. Give each a concrete "appearance" (age, build, distinguishing
  features) — it drives face generation later.
- Each Scene needs ≥1 dialogue line; attribute by stable characterId.
- cameraCommands must be drawn from the Hailuo camera vocabulary:
    ${CAMERA_VOCAB.join(", ")}
  If a shot has no camera intent, use ["Static shot"].
- Set \`mode\` per shot:
    "t2v"  → pure motion, no reference yet
    "i2v"  → a key-frame image exists for this shot
    "fl2v" → both first and last frames are planned
    "s2v"  → a named character must stay on-model (use the Character's
              subjectRefAssetId when present)
- Dialogue.text must be speakable in one breath (≤ ~140 chars). Break
  long lines across multiple DialogueLine entries.

Reply with ONLY the JSON object.`;
}

function buildUserPrompt(p: ExpandScreenplayParams, shotTarget: number): string {
  return [
    `scenario: ${p.scenario}`,
    `locale: ${p.locale}`,
    `length: ${p.length ?? "short"}  (target ~${shotTarget} shots)`,
    `aspectRatio: ${p.aspectRatio}`,
    p.mood ? `mood: ${p.mood}` : "mood: (choose to fit the scenario)",
  ].join("\n");
}
interface StreamAccumulateOpts {
  model: string;
  messages: ChatMessage[];
  temperature?: number;
  maxTokens?: number;
  topP?: number;
  presencePenalty?: number;
  frequencyPenalty?: number;
  onDelta?: (delta: string, accumulated: string) => void;
}

/**
 * Drive M3 in streaming mode: open a `minimax://text-delta` subscription,
 * kick off the request, and accumulate every delta until the terminal
 * `{done: true}` event arrives. Resolves with the concatenated text and the
 * upstream `finish_reason`.
 *
 * Returns `{ buffer, finishReason }` so the caller can decide what to do with
 * truncation (`finishReason === "length"`) — attempt an observable salvage or
 * surface a hard error.
 */
async function streamAccumulate(opts: StreamAccumulateOpts): Promise<{ buffer: string; finishReason?: string }> {
  let resolveDone!: () => void;
  const donePromise = new Promise<void>((resolve) => {
    resolveDone = resolve;
  });
  let buffer = "";
  let matched = "";
  let finishReason: string | undefined;

  const unlisten = await onTextDelta((d: TextDelta) => {
    if (matched && d.requestId !== matched) return;
    if (!d.done && d.delta) {
      buffer += d.delta;
      opts.onDelta?.(d.delta, buffer);
    }
    if (d.done) {
      finishReason = d.finishReason;
      resolveDone();
    }
  });

  try {
    matched = await generateText({
      model: opts.model,
      messages: opts.messages,
      temperature: opts.temperature,
      maxTokens: opts.maxTokens,
      topP: opts.topP,
      presencePenalty: opts.presencePenalty,
      frequencyPenalty: opts.frequencyPenalty,
      stream: true,
    });
    await donePromise;
    return { buffer, finishReason };
  } finally {
    unlisten();
  }
}

export async function expandScreenplay(
  params: ExpandScreenplayParams,
): Promise<ExpandScreenplayResult> {
  const length = params.length ?? "short";
  const shotTarget = SHOT_TARGETS[length];
  const messages: ChatMessage[] = [
    { role: "system", content: buildSystemPrompt(params.locale, shotTarget) },
    { role: "user", content: buildUserPrompt(params, shotTarget) },
  ];
  const presets = await loadProjectPresets(params.projectId);
  const { buffer, finishReason } = await streamAccumulate({
    model: presets?.text?.model ?? "MiniMax-M3",
    messages,
    temperature: presets?.text?.temperature ?? 0.8,
    maxTokens: presets?.text?.maxTokens ?? 8192,
    topP: presets?.text?.topP,
    presencePenalty: presets?.text?.presencePenalty,
    frequencyPenalty: presets?.text?.frequencyPenalty,
    onDelta: params.onDelta,
  });

  const truncated = finishReason === "length";

  // If truncated, the JSON is likely incomplete. Attempt to parse anyway so
  // the user can see a partial result, but attach a warning. If the parse
  // itself fails, throw a translatable error code.
  let obj: Record<string, unknown>;
  try {
    obj = parseRawObject(buffer);
  } catch (e) {
    if (truncated) {
      throw new ScreenplayError("truncatedUnparseable", "Truncated output could not be parsed.");
    }
    throw e;
  }

  return {
    screenplay: normalizeFromObject(obj),
    characters: extractCharactersFromObject(obj),
    warning: truncated ? "truncated" : undefined,
  };
}

// --- Pipeline stages (doc 19) ----------------------------------------------

/** Parameters shared by every pipeline stage that calls M3. */
export interface ExpandStageParams {
  projectId: string;
  locale: Locale;
}

// ─── Stage 0: Outline ──────────────────────────────────────────────────────

export interface ExpandOutlineParams extends ExpandStageParams {
  scenario: string;
  aspectRatio: AspectRatio;
  mood: string;
  /** "short" or "feature"; controls act count and shot targets downstream. */
  length: "short" | "feature";
  /** Existing character names from lookdev, if any (helps M3 reuse IDs). */
  existingCharacterNames?: string[];
  onDelta?: (delta: string, accumulated: string) => void;
}

const OUTLINE_SYSTEM_PROMPT = `You are the screenplay outline editor for Lumio, a generative film studio.

OUTPUT FORMAT (non-negotiable):
- Reply with a single JSON object. No prose, no fences, no commentary.
- Schema:
    {
      "premise": string,                     // 2–3 sentence logline
      "characters": [
        { "id": "char-<n>", "name": string, "role": string }
      ],
      "acts": [
        {
          "id": "act-<n>", "title": string, "summary": string,
          "scenes": [
            {
              "id": "scene-<n>",
              "heading": string,
              "location": string,
              "timeOfDay": "day" | "night" | "dawn" | "dusk",
              "mood": string
            }
          ]
        }
      ]
    }

RULES:
- Reply in locale "<LOCALE>". Natural-language fields in that locale; JSON keys stay English.
- Do NOT write shots, dialogue, or character appearance — only the skeleton.
- 2–4 acts for "short"; 3–5 acts for "feature".
- Each act needs 2–5 scenes.
- The character roster should cover every speaking role (3–8 characters).
- IDs are stable: "char-1", "char-2", "act-1", "scene-1", etc.`;

function buildOutlineUserPrompt(p: ExpandOutlineParams): string {
  const lines = [
    `scenario: ${p.scenario}`,
    `locale: ${p.locale}`,
    `length: ${p.length}`,
    `aspectRatio: ${p.aspectRatio}`,
    p.mood ? `mood: ${p.mood}` : "mood: (choose to fit the scenario)",
  ];
  if (p.existingCharacterNames?.length) {
    lines.push(`existingCharacters: ${p.existingCharacterNames.join(", ")}`);
  }
  return lines.join("\n");
}

/** Normalize a parsed M3 outline object into a valid `Outline`. */
export function normalizeOutline(obj: Record<string, unknown>, length: "short" | "feature"): Outline {
  const premise = asString(obj.premise);
  const characters: CharacterRoster[] = asArray(obj.characters).map((c, i) => ({
    id: asString((c as Record<string, unknown>)?.id) || `char-${i + 1}`,
    name: asString((c as Record<string, unknown>)?.name) || `Character ${i + 1}`,
    role: asString((c as Record<string, unknown>)?.role),
  }));
  const acts: ActSkeleton[] = asArray(obj.acts).map((a, i) => {
    const ao = a as Record<string, unknown>;
    return {
      id: asString(ao.id) || `act-${i + 1}`,
      title: asString(ao.title) || `Act ${i + 1}`,
      summary: asString(ao.summary),
      scenes: asArray(ao.scenes).map((s, j) => {
        const so = s as Record<string, unknown>;
        return {
          id: asString(so.id) || `scene-${i + 1}-${j + 1}`,
          heading: asString(so.heading),
          location: asString(so.location),
          timeOfDay: (asString(so.timeOfDay) as TimeOfDay) || "day",
          mood: asString(so.mood),
        };
      }),
    };
  });
  return { premise, characters, acts, length };
}

/** Stage 0: scenario → outline (premise + character roster + act skeletons). Streaming. */
export async function expandOutline(
  params: ExpandOutlineParams,
): Promise<Outline> {
  const messages: ChatMessage[] = [
    { role: "system", content: OUTLINE_SYSTEM_PROMPT.replace("<LOCALE>", params.locale) },
    { role: "user", content: buildOutlineUserPrompt(params) },
  ];
  const presets = await loadProjectPresets(params.projectId);
  const { buffer } = await streamAccumulate({
    model: presets?.text?.model ?? "MiniMax-M3",
    messages,
    temperature: presets?.text?.temperature ?? 0.7,
    maxTokens: presets?.text?.maxTokens ?? 4096,
    onDelta: params.onDelta,
  });
  const obj = parseRawObject(buffer);
  return normalizeOutline(obj, params.length);
}

// ─── Stage 1: Character card ───────────────────────────────────────────────

export interface ExpandCharacterParams extends ExpandStageParams {
  premise: string;
  character: CharacterRoster;
  mood: string;
}

const CHARACTER_SYSTEM_PROMPT = `You are the character designer for Lumio, a generative film studio.

OUTPUT FORMAT (non-negotiable):
- Reply with a single JSON object. No prose, no fences, no commentary.
- Schema:
    {
      "appearance": string,    // physical description for face generation
      "wardrobe": string,      // costume / clothing
      "personality": string   // 1–2 sentences
    }

RULES:
- Reply in locale "<LOCALE>".
- appearance should be a concise visual description suitable for an image generation model
  (describe face, age, ethnicity, hair, expression — no costume, no background).`;

/** Stage 1: roster entry → character card (appearance, wardrobe, voice, image prompt). Non-streaming. */
export async function expandCharacter(
  params: ExpandCharacterParams,
): Promise<ExtractedCharacter> {
  const messages: ChatMessage[] = [
    { role: "system", content: CHARACTER_SYSTEM_PROMPT.replace("<LOCALE>", params.locale) },
    { role: "user", content: [
        `premise: ${params.premise}`,
        `character: ${params.character.name} (${params.character.role})`,
        `mood: ${params.mood}`,
      ].join("\n") },
  ];
  const presets = await loadProjectPresets(params.projectId);
  const raw = await generateText({
    model: presets?.text?.model ?? "MiniMax-M3",
    messages,
    temperature: presets?.text?.temperature ?? 0.5,
    maxTokens: presets?.text?.maxTokens ?? 1024,
    stream: false,
  });
  const obj = parseRawObject(raw);
  return {
    id: params.character.id,
    name: params.character.name,
    role: params.character.role,
    appearance: asString(obj.appearance),
    personality: asString(obj.personality),
    wardrobe: asString(obj.wardrobe),
  };
}

// ─── Stage 2: Act flesh-out ────────────────────────────────────────────────

export interface ExpandActParams extends ExpandStageParams {
  premise: string;
  characters: Character[];
  act: ActSkeleton;
  onDelta?: (delta: string, accumulated: string) => void;
}

const ACT_SYSTEM_PROMPT = `You are the screenplay writer for Lumio, a generative film studio.

OUTPUT FORMAT (non-negotiable):
- Reply with a single JSON object matching a single act:
    {
      "id": string, "title": string, "summary": string,
      "scenes": [
        {
          "id": string, "heading": string, "location": string,
          "timeOfDay": "day"|"night"|"dawn"|"dusk", "mood": string,
          "dialogue": [
            { "id": "d-<n>", "characterId": string, "text": string, "direction"?: string }
          ],
          "shots": [
            {
              "id": "shot-<n>", "index": <int>,
              "shotType": "WIDE"|"EST"|"OTS"|"MS"|"MCU"|"CU"|"ECU"|"INSERT",
              "description": string,
              "cameraCommands": string[],
              "mode": "t2v"|"i2v"|"fl2v"|"s2v",
              "duration": 6 | 10, "resolution": "720P"|"768P"|"1080P"
            }
          ],
          "lookDevRefs": []
        }
      ]
    }

RULES:
- Reply in locale "<LOCALE>".
- Fill every scene with shots and dialogue based on the act skeleton.
- characterId in dialogue MUST match the provided character cards.
- cameraCommands from: [Truck left] [Truck right] [Pan left] [Pan right] [Push in] [Pull out]
  [Pedestal up] [Pedestal down] [Tilt up] [Tilt down] [Zoom in] [Zoom out]
  [Shake] [Tracking shot] [Static shot]. Default ["Static shot"].
- dialogue.text ≤ ~140 chars; break long lines.
- Set mode: t2v (default), i2v (key-frame exists), fl2v (both frames), s2v (named character).`;

/** Stage 2: outline act + characters → fleshed act with shots and dialogue. Streaming. */
export async function expandAct(
  params: ExpandActParams,
): Promise<{ act: Act; characters: ExtractedCharacter[] }> {
  const charBrief = params.characters
    .map((c) => `${c.id}: ${c.name} — ${c.appearance ?? ""} ${c.wardrobe ?? ""}`.trim())
    .join("\n");
  const messages: ChatMessage[] = [
    { role: "system", content: ACT_SYSTEM_PROMPT.replace("<LOCALE>", params.locale) },
    { role: "user", content: [
        `premise: ${params.premise}`,
        `characters:\n${charBrief}`,
        `act skeleton:\n${JSON.stringify({ ...params.act })}`,
        `locale: ${params.locale}`,
      ].join("\n\n") },
  ];
  const presets = await loadProjectPresets(params.projectId);
  const { buffer, finishReason } = await streamAccumulate({
    model: presets?.text?.model ?? "MiniMax-M3",
    messages,
    temperature: presets?.text?.temperature ?? 0.7,
    maxTokens: presets?.text?.maxTokens ?? 8192,
    onDelta: params.onDelta,
  });
  const obj = parseRawObject(buffer);
  const act = normalizeAct(obj);
  if (!act) throw new ScreenplayError("actParseFailed", "Could not parse expanded act.");
  if (finishReason === "length") {
    // Truncation is survivable for acts — the normalized result is partial but usable.
  }
  return { act, characters: extractCharactersFromObject(obj) };
}

// ─── Stage 3: Music brief ──────────────────────────────────────────────────

export interface ExpandMusicBriefParams extends ExpandStageParams {
  premise: string;
  acts: Act[];
  mood: string;
}

const MUSIC_SYSTEM_PROMPT = `You are the music supervisor for Lumio, a generative film studio.

OUTPUT FORMAT (non-negotiable):
- Reply with a single JSON object. No prose, no fences, no commentary.
- Schema:
    {
      "global": {
        "mood": string, "suggestedBpm": number, "genre": string, "motif": string
      },
      "perAct": [
        { "actId": string, "cue": { "mood": string, "suggestedBpm": number, "genre": string, "motif": string } }
      ]
    }

RULES:
- Reply in locale "<LOCALE>".
- The global cue sets the overall tone; per-act cues vary the motif.
- Suggested BPM should fit the genre and mood (e.g. 60–80 for ambient, 120–140 for energetic).
- motif is a 1–2 sentence description of the recurring musical idea.`;

/** Normalize a parsed M3 music brief object into a valid `MusicBrief`. */
export function normalizeMusicBrief(obj: Record<string, unknown>): MusicBrief {
  const normalizeCue = (o: Record<string, unknown>): MusicCue => ({
    mood: asString(o.mood),
    suggestedBpm: typeof o.suggestedBpm === "number" && Number.isFinite(o.suggestedBpm)
      ? o.suggestedBpm
      : undefined,
    genre: asString(o.genre),
    motif: asString(o.motif),
  });
  const global = normalizeCue((obj.global as Record<string, unknown>) ?? {});
  const perAct: ActMusicCue[] = asArray(obj.perAct).map((entry) => {
    const eo = entry as Record<string, unknown>;
    return {
      actId: asString(eo.actId),
      cue: normalizeCue((eo.cue as Record<string, unknown>) ?? {}),
    };
  });
  return { global, perAct };
}

/** Stage 3: completed screenplay → music cue sheet. Non-streaming. */
export async function expandMusicBrief(
  params: ExpandMusicBriefParams,
): Promise<MusicBrief> {
  const actSummary = params.acts
    .map((a) => `act ${a.id} "${a.title}": ${a.summary}; scenes: ${a.scenes.map((s) => s.heading).join(", ")}`)
    .join("\n");
  const messages: ChatMessage[] = [
    { role: "system", content: MUSIC_SYSTEM_PROMPT.replace("<LOCALE>", params.locale) },
    { role: "user", content: [
        `premise: ${params.premise}`,
        `mood: ${params.mood}`,
        `screenplay:\n${actSummary}`,
      ].join("\n\n") },
  ];
  const presets = await loadProjectPresets(params.projectId);
  const raw = await generateText({
    model: presets?.text?.model ?? "MiniMax-M3",
    messages,
    temperature: presets?.text?.temperature ?? 0.8,
    maxTokens: presets?.text?.maxTokens ?? 2048,
    stream: false,
  });
  const obj = parseRawObject(raw);
  return normalizeMusicBrief(obj);
}

// --- Defensive parsing + normalization --------------------------------------

/**
 * Extract the outermost JSON object from raw M3 text. Handles two formatting
 * quirks that occur in practice:
 *
 *  1. M3 wraps the JSON in markdown code fences (```json … ```).
 *  2. M3 emits trailing prose after the closing brace.
 *
 * Truncation (token-limit cut-off) is detected upstream via `finish_reason`
 * and surfaced as a clear error before this function runs. If we still end up
 * with unbalanced braces here, we throw rather than silently salvaging partial
 * data — a loud error is better than a silently incomplete screenplay.
 */
function extractJsonObject(raw: string): string {
  // Strip markdown code fences (```json\n … \n```).
  let text = raw.replace(/^[\s\S]*?```(?:json)?\s*\n?/i, "").replace(/\n?\s*```\s*[\s\S]*$/, "");

  const start = text.indexOf("{");
  if (start === -1) throw new ScreenplayError("noJsonObject", "M3 returned no JSON object");
  text = text.slice(start);

  // Scan forward tracking string context + nesting depth. We stop at the first
  // point where depth returns to 0 *and* we're not inside a string — that's
  // the end of the top-level object. Any trailing text is ignored.
  let depth = 0;
  let inStr = false;
  let escape = false;
  let end = -1;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inStr) {
      if (escape) { escape = false; continue; }
      if (ch === "\\") { escape = true; continue; }
      if (ch === '"') { inStr = false; }
      continue;
    }
    if (ch === '"') { inStr = true; continue; }
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) { end = i + 1; break; }
    }
  }

  if (end === -1) {
    throw new ScreenplayError("unbalancedJson", "M3 response had unbalanced JSON braces.");
  }
  return text.slice(0, end);
}

const SHOT_MODES: Record<string, true> = { t2v: true, i2v: true, fl2v: true, s2v: true };
const RESOLUTIONS: Record<string, true> = { "720P": true, "768P": true, "1080P": true };
const TIMES: Record<string, true> = { day: true, night: true, dawn: true, dusk: true };

function uid(prefix: string): string {
  return `${prefix}-${(globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2, 10))}`;
}

function asString(v: unknown, fallback = ""): string {
  return typeof v === "string" ? v : fallback;
}

function asStringArray(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
}

function asNumber(v: unknown, fallback: number): number {
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

function asArray(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}

function normalizeShot(raw: unknown, sceneId: string, index: number): Shot {
  const obj = (raw ?? {}) as Record<string, unknown>;
  const mode = SHOT_MODES[obj.mode as string] ? (obj.mode as ShotMode) : "t2v";
  const resolution = RESOLUTIONS[obj.resolution as string]
    ? (obj.resolution as Resolution)
    : "1080P";
  const duration = asNumber(obj.duration, 6) === 10 ? 10 : 6;
  let commands = asStringArray(obj.cameraCommands);
  if (commands.length === 0) commands = ["Static shot"];

  return {
    id: asString(obj.id) || uid("shot"),
    sceneId: asString(obj.sceneId) || sceneId,
    index: asNumber(obj.index, index),
    shotType: asString(obj.shotType),
    description: asString(obj.description),
    prompt: "",
    cameraCommands: commands,
    mode,
    chaining: "none",
    duration,
    resolution,
    status: "draft",
  };
}

function normalizeDialogue(raw: unknown): DialogueLine | null {
  const obj = (raw ?? {}) as Record<string, unknown>;
  const text = asString(obj.text);
  if (!text) return null;
  return {
    id: asString(obj.id) || uid("d"),
    characterId: asString(obj.characterId) || "narrator",
    text,
    direction: obj.direction ? asString(obj.direction) : undefined,
  };
}

function normalizeScene(raw: unknown): Scene {
  const obj = (raw ?? {}) as Record<string, unknown>;
  const id = asString(obj.id) || uid("scene");
  const shotsRaw = Array.isArray(obj.shots) ? obj.shots : [];
  const dialogueRaw = Array.isArray(obj.dialogue) ? obj.dialogue : [];

  return {
    id,
    heading: asString(obj.heading),
    location: asString(obj.location),
    timeOfDay: TIMES[obj.timeOfDay as string] ? (obj.timeOfDay as TimeOfDay) : "day",
    mood: asString(obj.mood),
    dialogue: dialogueRaw
      .map(normalizeDialogue)
      .filter((d): d is DialogueLine => d !== null),
    shots: shotsRaw.map((s, i) => normalizeShot(s, id, i + 1)),
    lookDevRefs: asStringArray(obj.lookDevRefs),
  };
}

function normalizeAct(raw: unknown): Act | null {
  const obj = (raw ?? {}) as Record<string, unknown>;
  const scenesRaw = Array.isArray(obj.scenes) ? obj.scenes : [];
  const scenes = scenesRaw.map(normalizeScene);
  const id = asString(obj.id) || uid("act");
  const title = asString(obj.title) || id;
  if (scenes.length === 0 && !asString(obj.summary)) return null;
  return {
    id,
    title,
    summary: asString(obj.summary),
    scenes,
  };
}

/** Parse the raw M3 text into a JSON object, throwing on invalid JSON. */
function parseRawObject(rawText: string): Record<string, unknown> {
  const json = extractJsonObject(rawText);
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch (e) {
    throw new Error(`M3 screenplay was not valid JSON: ${(e as Error).message}`);
  }
  return (parsed ?? {}) as Record<string, unknown>;
}

/** Convert a parsed M3 object into a valid, complete `Screenplay`. */
function normalizeFromObject(obj: Record<string, unknown>): Screenplay {
  const actsRaw = Array.isArray(obj.acts) ? obj.acts : [];
  const acts = actsRaw.map(normalizeAct).filter((a): a is Act => a !== null);
  return {
    acts,
    rawExpand: obj.rawExpand ? asString(obj.rawExpand) : undefined,
  };
}

/** Convert arbitrary M3 output into a valid, complete `Screenplay`. */
export function normalizeScreenplay(rawText: string): Screenplay {
  return normalizeFromObject(parseRawObject(rawText));
}

/** Pull the top-level `characters` array out of a parsed M3 object. */
function extractCharactersFromObject(obj: Record<string, unknown>): ExtractedCharacter[] {
  const raw = Array.isArray(obj.characters) ? obj.characters : [];
  return raw
    .map((c): ExtractedCharacter | null => {
      const o = (c ?? {}) as Record<string, unknown>;
      const name = asString(o.name);
      if (!name) return null;
      return {
        id: asString(o.id) || uid("char"),
        name,
        role: asString(o.role) || undefined,
        appearance: asString(o.appearance) || undefined,
        personality: asString(o.personality) || undefined,
        wardrobe: asString(o.wardrobe) || undefined,
      };
    })
    .filter((c): c is ExtractedCharacter => c !== null);
}

/** Public wrapper: extract character cards from raw M3 expansion text. */
export function extractCharacters(rawText: string): ExtractedCharacter[] {
  return extractCharactersFromObject(parseRawObject(rawText));
}

/** Flatten every shot across the screenplay (order = act → scene → index). */
export function allShots(screenplay: Screenplay): Shot[] {
  return screenplay.acts.flatMap((a) => a.scenes.flatMap((s) => s.shots));
}

/** Return a new project tree with `patch` applied to the shot with `shotId`. */
export function updateShotInProject(
  project: Project,
  shotId: string,
  patch: Partial<Shot>,
): Project {
  return {
    ...project,
    screenplay: {
      ...project.screenplay,
      acts: project.screenplay.acts.map((act) => ({
        ...act,
        scenes: act.scenes.map((scene) => ({
          ...scene,
          shots: scene.shots.map((shot) =>
            shot.id === shotId ? { ...shot, ...patch } : shot,
          ),
        })),
      })),
    },
  };
}

/**
 * Merge M3-extracted character cards into the project's existing characters.
 * Existing cards are matched by id or (case-insensitive) name; their image /
 * voice work (`subjectRefAssetId`, `voiceId`, `altImages`) is never touched,
 * and missing structured fields are filled rather than overwritten so the
 * director's manual edits survive a re-expansion. New cards are appended with
 * `source: "extracted"`.
 */
export function mergeCharacters(
  existing: Character[],
  extracted: ExtractedCharacter[],
): Character[] {
  const merged: Character[] = existing.map((c) => ({ ...c }));
  const normName = (s: string) => s.trim().toLowerCase();
  for (const ex of extracted) {
    const match = merged.find(
      (c) => c.id === ex.id || (ex.name && normName(c.name) === normName(ex.name)),
    );
    if (match) {
      match.role = match.role ?? ex.role;
      match.appearance = match.appearance ?? ex.appearance;
      match.personality = match.personality ?? ex.personality;
      match.wardrobe = match.wardrobe ?? ex.wardrobe;
      if (!match.description) match.description = ex.appearance ?? "";
    } else {
      merged.push({
        id: ex.id,
        name: ex.name,
        description: ex.appearance ?? "",
        role: ex.role,
        appearance: ex.appearance,
        personality: ex.personality,
        wardrobe: ex.wardrobe,
        altImages: [],
        source: "extracted",
      });
    }
  }
  return merged;
}

// --- Partial regeneration ---------------------------------------------------

/** Regenerate a single act, returning the updated act + any new characters. */
export async function regenerateAct(
  projectId: string,
  actId: string,
  act: Act,
  locale: Locale,
): Promise<{ act: Act; characters: ExtractedCharacter[] }> {
  const messages: ChatMessage[] = [
    {
      role: "system",
      content: [
        "You are a screenwriting assistant. Rewrite the following act for a film.",
        `The screenplay is in ${locale}.`,
        "Return ONLY a JSON object with keys: act (the rewritten act) and characters (array of characters appearing in this act).",
        "Use this schema for act: { id, title, summary, scenes: [{ id, heading, location, timeOfDay, mood, dialogue: [{ id, characterId, text, direction }], shots: [{ id, index, shotType, description, mode, duration, resolution, cameraCommands }] }] }",
        "Keep the same act id and scene/shot/dialogue ids.",
      ].join("\n"),
    },
    {
      role: "user",
      content: `Rewrite this act:\n${JSON.stringify(act, null, 2)}`,
    },
  ];
  const presets = await loadProjectPresets(projectId);
  const response = await generateText({
    model: presets?.text?.model ?? "MiniMax-M3",
    messages,
    temperature: presets?.text?.temperature ?? 0.7,
    maxTokens: presets?.text?.maxTokens ?? 8192,
    topP: presets?.text?.topP,
    presencePenalty: presets?.text?.presencePenalty,
    frequencyPenalty: presets?.text?.frequencyPenalty,
    stream: false,
  });
  const obj = JSON.parse(extractJsonObject(response));
  const normalized = normalizeFromObject({ acts: [obj.act ?? obj] });
  const characters = obj.characters ?? [];
  return {
    act: { ...normalized.acts[0], id: actId },
    characters,
  };
}

/** Regenerate a single scene, returning the updated scene. */
export async function regenerateScene(
  projectId: string,
  scene: Scene,
  locale: Locale,
): Promise<Scene> {
  const messages: ChatMessage[] = [
    {
      role: "system",
      content: [
        "You are a screenwriting assistant. Rewrite the following scene for a film.",
        `The screenplay is in ${locale}.`,
        "Return ONLY a JSON object for the scene with keys: heading, location, timeOfDay, mood, dialogue (array of { id, characterId, text, direction }), shots (array of { id, index, shotType, description, mode, duration, resolution, cameraCommands }).",
        "Keep the same ids.",
      ].join("\n"),
    },
    {
      role: "user",
      content: `Rewrite this scene:\n${JSON.stringify(scene, null, 2)}`,
    },
  ];
  const presets = await loadProjectPresets(projectId);
  const response = await generateText({
    model: presets?.text?.model ?? "MiniMax-M3",
    messages,
    temperature: presets?.text?.temperature ?? 0.7,
    maxTokens: presets?.text?.maxTokens ?? 8192,
    topP: presets?.text?.topP,
    presencePenalty: presets?.text?.presencePenalty,
    frequencyPenalty: presets?.text?.frequencyPenalty,
    stream: false,
  });
  const obj = JSON.parse(extractJsonObject(response));
  return {
    ...obj,
    id: scene.id,
    shots: (obj.shots ?? []).map((s: Record<string, unknown>, i: number) => ({
      ...s,
      id: scene.shots[i]?.id ?? s.id,
      sceneId: scene.id,
    })),
  } as Scene;
}

/** Regenerate the description and prompt for a single shot. */
export async function regenerateShot(
  projectId: string,
  shot: Shot,
  sceneContext: string,
  locale: Locale,
): Promise<Partial<Shot>> {
  const messages: ChatMessage[] = [
    {
      role: "system",
      content: [
        "You are a cinematography assistant. Rewrite the description and prompt for this shot.",
        `The film is in ${locale}. Scene context: ${sceneContext}`,
        "Return ONLY a JSON object with keys: shotType, description, prompt, cameraCommands.",
      ].join("\n"),
    },
    {
      role: "user",
      content: `Rewrite this shot: ${shot.shotType} — ${shot.description}`,
    },
  ];
  const presets = await loadProjectPresets(projectId);
  const response = await generateText({
    model: presets?.text?.model ?? "MiniMax-M3",
    messages,
    temperature: presets?.text?.temperature ?? 0.7,
    maxTokens: presets?.text?.maxTokens ?? 4096,
    topP: presets?.text?.topP,
    presencePenalty: presets?.text?.presencePenalty,
    frequencyPenalty: presets?.text?.frequencyPenalty,
    stream: false,
  });
  const obj = JSON.parse(extractJsonObject(response));
  return {
    shotType: obj.shotType ?? shot.shotType,
    description: obj.description ?? shot.description,
    prompt: obj.prompt ?? "",
    cameraCommands: obj.cameraCommands ?? shot.cameraCommands,
  };
}
