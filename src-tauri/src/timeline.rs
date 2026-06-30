//! Pure-function timeline operations (docs/11 §2) and the auto-assemble
//! helper (Phase 7). All functions are deterministic and take/return
//! `Timeline`; the renderer and the UI both consume them so semantics stay
//! in sync. The Rust side reuses the same helpers; TypeScript re-implements
//! them in `src/lib/timeline.ts` for the webview.

use crate::project::model::{AssetKind, Clip, Shot, Track, TrackKind, Transition, TransitionKind, Timeline};

pub fn track_end_ms(track: &Track) -> i64 {
    track
        .clips
        .iter()
        .map(|c| c.start_ms + (c.out_ms - c.in_ms))
        .max()
        .unwrap_or(0)
}

pub fn timeline_duration_ms(tl: &Timeline) -> i64 {
    tl.tracks.iter().map(track_end_ms).max().unwrap_or(0)
}

pub fn arrange(mut tl: Timeline, clip: Clip) -> Timeline {
    let track = tl
        .tracks
        .iter_mut()
        .find(|t| t.id == clip.track_id)
        .expect("track not found");
    if let Some(pos) = track.clips.iter().position(|c| c.id == clip.id) {
        track.clips[pos] = clip;
    } else {
        track.clips.push(clip);
    }
    tl.duration_ms = timeline_duration_ms(&tl);
    tl
}

pub fn trim_head(clip: Clip, delta_ms: i64) -> Clip {
    Clip {
        in_ms: (clip.in_ms + delta_ms).max(0),
        start_ms: clip.start_ms + delta_ms,
        ..clip
    }
}

pub fn trim_tail(clip: Clip, delta_ms: i64) -> Clip {
    Clip {
        out_ms: (clip.out_ms + delta_ms).max(clip.in_ms + 1),
        ..clip
    }
}

pub fn split(clip: Clip, at_ms: i64) -> Option<(Clip, Clip)> {
    let local = at_ms - clip.start_ms;
    let total = clip.out_ms - clip.in_ms;
    if local <= 0 || local >= total {
        return None;
    }
    let split_src = clip.in_ms + local;
    let left = Clip {
        out_ms: split_src,
        ..clip.clone()
    };
    let right = Clip {
        id: format!("clip-{}", uuid::Uuid::new_v4()),
        in_ms: split_src,
        start_ms: clip.start_ms + local,
        out_ms: clip.out_ms,
        ..clip
    };
    Some((left, right))
}

pub fn ripple_delete(mut tl: Timeline, clip_id: &str) -> Timeline {
    for track in tl.tracks.iter_mut() {
        if let Some(pos) = track.clips.iter().position(|c| c.id == clip_id) {
            let removed = track.clips.remove(pos);
            let delta = removed.out_ms - removed.in_ms;
            for c in track.clips.iter_mut() {
                if c.start_ms >= removed.start_ms {
                    c.start_ms -= delta;
                }
            }
            break;
        }
    }
    tl.duration_ms = timeline_duration_ms(&tl);
    tl
}

pub fn add_transition(
    mut clip: Clip,
    kind: TransitionKind,
    duration_ms: i64,
    side: TransitionSide,
) -> Clip {
    let tr = Transition { kind, duration_ms };
    match side {
        TransitionSide::In => clip.transition_in = Some(tr),
        TransitionSide::Out => clip.transition_out = Some(tr),
    }
    clip
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TransitionSide {
    In,
    Out,
}

impl Track {
    pub fn video() -> Track {
        Track {
            id: format!("track-video-{}", uuid::Uuid::new_v4()),
            kind: TrackKind::Video,
            clips: Vec::new(),
            locked: None,
            muted: None,
            volume: None,
        }
    }
    pub fn dialogue() -> Track {
        Track {
            id: format!("track-dialogue-{}", uuid::Uuid::new_v4()),
            kind: TrackKind::Dialogue,
            clips: Vec::new(),
            locked: None,
            muted: None,
            volume: Some(1.0),
        }
    }
    pub fn music() -> Track {
        Track {
            id: format!("track-music-{}", uuid::Uuid::new_v4()),
            kind: TrackKind::Music,
            clips: Vec::new(),
            locked: None,
            muted: None,
            volume: Some(0.7),
        }
    }
    pub fn sfx() -> Track {
        Track {
            id: format!("track-sfx-{}", uuid::Uuid::new_v4()),
            kind: TrackKind::Sfx,
            clips: Vec::new(),
            locked: None,
            muted: None,
            volume: Some(1.0),
        }
    }
}

/// Build a Timeline with one video track that contains one clip per
/// `ready` shot, in order. Each shot's `clipAssetId` becomes the clip's
/// `assetId`; `inMs`/`outMs` default to the shot's `duration * 1000`; the
/// next shot's `startMs` is the previous clip's end.
pub fn auto_assemble(shots: &[Shot]) -> Timeline {
    let video = Track::video();
    let mut timeline = Timeline {
        tracks: vec![video, Track::dialogue(), Track::music(), Track::sfx()],
        duration_ms: 0,
        fps: 24,
    };
    let mut cursor_ms: i64 = 0;
    for shot in shots {
        if shot.clip_asset_id.is_none() {
            continue;
        }
        let dur = (shot.duration as i64) * 1000;
        let clip = Clip {
            id: format!("clip-{}", uuid::Uuid::new_v4()),
            asset_id: shot.clip_asset_id.clone().unwrap_or_default(),
            track_id: timeline.tracks[0].id.clone(),
            start_ms: cursor_ms,
            in_ms: 0,
            out_ms: dur,
            transition_in: None,
            transition_out: None,
        };
        timeline.tracks[0].clips.push(clip);
        cursor_ms += dur;
    }
    timeline.duration_ms = cursor_ms;
    timeline
}

/// Place dialogue lines onto the dialogue track at their natural cue times.
/// Currently each line is back-to-back starting at 0; the renderer can
/// later honor per-line timestamps once the async TTS endpoint returns them.
pub fn place_dialogue(
    mut timeline: Timeline,
    audio_asset_ids: &[String],
) -> Timeline {
    let dialogue_track = timeline
        .tracks
        .iter_mut()
        .find(|t| matches!(t.kind, TrackKind::Dialogue));
    if let Some(track) = dialogue_track {
        let mut cursor: i64 = 0;
        for id in audio_asset_ids {
            // Length is unknown until subtitle timestamps land; use 4s as a
            // reasonable default spacing.
            let dur = 4_000_i64;
            track.clips.push(Clip {
                id: format!("clip-d-{}", uuid::Uuid::new_v4()),
                asset_id: id.clone(),
                track_id: track.id.clone(),
                start_ms: cursor,
                in_ms: 0,
                out_ms: dur,
                transition_in: None,
                transition_out: None,
            });
            cursor += dur;
        }
    }
    timeline.duration_ms = timeline_duration_ms(&timeline);
    timeline
}

pub fn place_music(
    mut timeline: Timeline,
    music_asset_id: &str,
    duration_ms: i64,
) -> Timeline {
    if let Some(track) = timeline
        .tracks
        .iter_mut()
        .find(|t| matches!(t.kind, TrackKind::Music))
    {
        track.clips.push(Clip {
            id: format!("clip-m-{}", uuid::Uuid::new_v4()),
            asset_id: music_asset_id.to_string(),
            track_id: track.id.clone(),
            start_ms: 0,
            in_ms: 0,
            out_ms: duration_ms,
            transition_in: None,
            transition_out: None,
        });
    }
    timeline.duration_ms = timeline_duration_ms(&timeline);
    timeline
}

#[allow(dead_code)]
pub fn asset_kind_for(track: &Track) -> Option<AssetKind> {
    Some(match track.kind {
        TrackKind::Video => AssetKind::Video,
        TrackKind::Dialogue => AssetKind::AudioSpeech,
        TrackKind::Music => AssetKind::AudioMusic,
        TrackKind::Sfx => AssetKind::Sfx,
    })
}
