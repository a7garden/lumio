import { generateMusic, generateSpeech } from "@/lib/tauri";
import {
  saveAssetFromUrl,
  saveLocalAsset,
  type Asset,
  type AssetSource,
  type Locale,
} from "@/lib/project";
import { loadProjectPresets } from "@/lib/presets";

/**
 * Audio orchestration: dialogue TTS (speech-2.8-hd) and score (music-2.6),
 * persisted as local assets. v1 uses the synchronous WS speech path (returns a
 * temp file path) and assumes music returns a ready audio URL; long-form /
 * task-polling flows are layered in later (docs/09, docs/10).
 */

/** Locale → default system voice id (docs/06 locale-awareness). */
const DEFAULT_VOICES: Record<Locale, string> = {
  en: "English_expressive_narrator",
  ko: "Korean_DecisiveQueen",
};

export function defaultVoice(locale: Locale): string {
  return DEFAULT_VOICES[locale] ?? DEFAULT_VOICES.en;
}

/** Synthesize one dialogue line and persist it as an `audio-speech` asset. */
export async function synthesizeLine(
  projectId: string,
  text: string,
  voiceId: string,
): Promise<Asset> {
  const presets = await loadProjectPresets(projectId);
  const sourcePath = await generateSpeech({
    text,
    voiceId,
    model: presets?.speech?.model,
    speed: presets?.speech?.speed,
    pitch: presets?.speech?.pitch,
    vol: presets?.speech?.vol,
  });
  const source: AssetSource = {
    endpoint: "/v1/t2a_v2",
    model: presets?.speech?.model ?? "speech-2.8-hd",
  };
  return saveLocalAsset({
    projectId,
    sourcePath,
    kind: "audio-speech",
    source,
  });
}

export interface MusicGenOptions {
  lyrics?: string;
  instrumental?: boolean;
}

/** Generate a music track and persist it as an `audio-music` asset. */
export async function generateMusicAsset(
  projectId: string,
  prompt: string,
  opts: MusicGenOptions = {},
): Promise<Asset> {
  const presets = await loadProjectPresets(projectId);
  const model = presets?.music?.model;
  const instrumental = opts.instrumental ?? presets?.music?.instrumental;
  const url = await generateMusic({
    prompt,
    model,
    lyrics: opts.lyrics,
    instrumental,
  });
  return saveAssetFromUrl({
    projectId,
    url,
    kind: "audio-music",
    source: { endpoint: "/v1/music_generation", model: model ?? "music-2.6", prompt },
  });
}
