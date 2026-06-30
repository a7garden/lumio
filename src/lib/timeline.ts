/**
 * Timeline assembly + pure mutation helpers (docs/05 §7, docs/11).
 *
 * The render backend (`src-tauri/src/render.rs`) already consumes a full
 * multi-track timeline (per-clip trim, multi-track mix, ducking, xfade,
 * per-track mute/volume). These helpers build and edit that structure; the UI
 * in `routes/timeline.tsx` drives them and persists the result on the project.
 */

import { allShots } from "@/lib/screenplay";
import type {
  Asset,
  Clip,
  Project,
  Timeline,
  Track,
  TrackKind,
  TransitionKind,
} from "@/lib/project";

export const TRACK_KINDS: TrackKind[] = ["video", "dialogue", "music", "sfx"];

export function uid(prefix: string): string {
  return `${prefix}-${(globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2, 10))}`;
}

/** A fresh four-track timeline (video / dialogue / music / sfx). */
export function emptyTimeline(): Timeline {
  return {
    tracks: [
      { id: "track-video", kind: "video", clips: [] },
      { id: "track-dialogue", kind: "dialogue", clips: [] },
      { id: "track-music", kind: "music", clips: [] },
      { id: "track-sfx", kind: "sfx", clips: [] },
    ],
    durationMs: 0,
    fps: 24,
  };
}

/** Return the project's timeline, or a fresh one if it was never initialised. */
export function ensureTimeline(project: Project): Timeline {
  return project.timeline?.tracks?.length ? project.timeline : emptyTimeline();
}

/** The furthest clip end across all tracks — the timeline's natural length. */
export function totalDurationMs(timeline: Timeline): number {
  let max = timeline.durationMs ?? 0;
  for (const track of timeline.tracks) {
    for (const clip of track.clips) {
      const end = clip.startMs + (clip.outMs - clip.inMs);
      if (end > max) max = end;
    }
  }
  return max;
}

/** Auto-assemble a timeline from generated assets. The video track is the
 *  spine: ready shots in screenplay order, sequenced at their requested
 *  duration. The first music asset (if any) underscores the whole spine.
 *  Dialogue and SFX start empty — their timing is set by ear in the editor. */
export function autoAssemble(project: Project): Timeline {
  const tl = emptyTimeline();
  const video = tl.tracks[0]!;
  const music = tl.tracks[2]!;

  let cursor = 0;
  for (const shot of allShots(project.screenplay)) {
    if (!shot.clipAssetId) continue;
    const dur = shot.duration * 1000;
    video.clips.push({
      id: uid("clip"),
      assetId: shot.clipAssetId,
      trackId: video.id,
      startMs: cursor,
      inMs: 0,
      outMs: dur,
    });
    cursor += dur;
  }
  const total = Math.max(cursor, 1000);

  const firstMusic = project.assets.find((a) => a.kind === "audio-music");
  if (firstMusic) {
    music.clips.push({
      id: uid("clip"),
      assetId: firstMusic.id,
      trackId: music.id,
      startMs: 0,
      inMs: 0,
      outMs: firstMusic.durationMs ?? total,
    });
  }

  tl.durationMs = total;
  return tl;
}

// --- Pure mutations (each returns a new Timeline) ---------------------------

function mapTrack(tl: Timeline, trackId: string, fn: (t: Track) => Track): Timeline {
  return { ...tl, tracks: tl.tracks.map((t) => (t.id === trackId ? fn(t) : t)) };
}

export function addClip(tl: Timeline, trackId: string, asset: Asset): Timeline {
  const dur = asset.durationMs ?? 3000;
  const track = tl.tracks.find((t) => t.id === trackId);
  const startMs = track
    ? track.clips.reduce((m, c) => Math.max(m, c.startMs + (c.outMs - c.inMs)), 0)
    : 0;
  const clip: Clip = {
    id: uid("clip"),
    assetId: asset.id,
    trackId,
    startMs,
    inMs: 0,
    outMs: dur,
  };
  return mapTrack(tl, trackId, (t) => ({ ...t, clips: [...t.clips, clip] }));
}

export function updateClip(tl: Timeline, clipId: string, patch: Partial<Clip>): Timeline {
  return {
    ...tl,
    tracks: tl.tracks.map((t) => ({
      ...t,
      clips: t.clips.map((c) => (c.id === clipId ? { ...c, ...patch } : c)),
    })),
  };
}

export function removeClip(tl: Timeline, clipId: string): Timeline {
  return {
    ...tl,
    tracks: tl.tracks.map((t) => ({
      ...t,
      clips: t.clips.filter((c) => c.id !== clipId),
    })),
  };
}

/** Move a clip to a different track (must be a compatible kind). */
export function moveClipToTrack(tl: Timeline, clipId: string, destTrackId: string): Timeline {
  let moved: Clip | undefined;
  const without = {
    ...tl,
    tracks: tl.tracks.map((t) => {
      const found = t.clips.find((c) => c.id === clipId);
      if (!found) return t;
      moved = { ...found, trackId: destTrackId };
      return { ...t, clips: t.clips.filter((c) => c.id !== clipId) };
    }),
  };
  if (!moved) return tl;
  return mapTrack(without, destTrackId, (t) => ({ ...t, clips: [...t.clips, moved!] }));
}

export function setTrackMuted(tl: Timeline, trackId: string, muted: boolean): Timeline {
  return mapTrack(tl, trackId, (t) => ({ ...t, muted }));
}

export function setTrackVolume(tl: Timeline, trackId: string, volume: number): Timeline {
  return mapTrack(tl, trackId, (t) => ({ ...t, volume }));
}

export function compatibleAssets(project: Project, kind: TrackKind): Asset[] {
  switch (kind) {
    case "video":
      return project.assets.filter((a) => a.kind === "video");
    case "dialogue":
      return project.assets.filter((a) => a.kind === "audio-speech");
    case "music":
      return project.assets.filter((a) => a.kind === "audio-music");
    case "sfx":
      return project.assets.filter((a) => a.kind === "sfx");
  }
}

export const TRANSITIONS: TransitionKind[] = ["none", "fade", "dip-to-black", "crossfade"];
