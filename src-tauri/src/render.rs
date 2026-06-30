//! Render pipeline — composes the timeline into a final MP4 via the bundled
//! FFmpeg sidecar (`tauri-plugin-shell`). v2 supports:
//!
//!  - per-clip trim via `atrim`/`trim`,
//!  - multi-track audio mixing (`amix=inputs=N:duration=longest`),
//!  - dialogue ducking (per-dialogue-clip `volume` envelope on the music bus),
//!  - crossfade/dip-to-black transitions (`xfade`),
//!  - per-track mute/volume.
//!
//! The filtergraph is also written to `output.filter` so the captured log
//! shows the exact graph that ran. It is passed to ffmpeg 8 as a single
//! `-filter_complex` argument with the per-line chains joined by `;` (the
//! supported form; `-filter_complex_script` with newline-separated chains is
//! deprecated and trips ffmpeg 8's parser).
//!
//! The FFmpeg invocation goes through `shell.sidecar("ffmpeg")` so the
//! binary bundled at `src-tauri/binaries/ffmpeg-<target>` is used in
//! production builds. A missing sidecar is surfaced as a `ProjectError`
//! with a hint to rerun `bun scripts/gen-icon.mjs && bunx tauri build`.

use std::fs;
use std::path::PathBuf;

use tauri::AppHandle;
use tauri_plugin_shell::ShellExt;

use crate::project::error::ProjectError;
use crate::project::model::{Project, TrackKind};

/// Sidecar name. Matches `bundle.externalBin` in `tauri.conf.json`.
const FFMPEG_TOOL: &str = "ffmpeg";

/// Build a sidecar `ffmpeg` command with the given argv. Any
/// sidecar-resolution error is mapped into a `ProjectError` carrying a
/// user-actionable hint.
fn ffmpeg_command(
    app: &AppHandle,
    args: &[String],
) -> Result<tauri_plugin_shell::process::Command, ProjectError> {
    let shell = app.shell();
    shell
        .sidecar(FFMPEG_TOOL)
        .map_err(|e| {
            ProjectError::Other(format!(
                "ffmpeg sidecar unavailable — run `bun scripts/gen-icon.mjs && bunx tauri build`: {e}"
            ))
        })
        .map(|cmd| cmd.args(args.to_vec()))
}

/// Build the ffmpeg argv for a render call. `pub(crate)` so integration
/// tests can exercise the same shape without needing an `AppHandle`.
///
/// All `-i` flags group at the top; `-filter_complex` (the single composited
/// output) follows; encoder/audio/bitrate/movflags finish. ffmpeg 8 binds
/// the filtergraph's terminal pads to the encoder automatically, so no
/// per-input `-map` is needed — and interleaving `-map` between inputs
/// breaks parser state.
pub(crate) fn render_argv(
    inputs: &[PathBuf],
    filtergraph_inline: &str,
    output: &PathBuf,
) -> Vec<String> {
    let mut args: Vec<String> = vec![
        "-y".into(),
        "-hide_banner".into(),
        "-loglevel".into(),
        "info".into(),
    ];
    for path in inputs {
        args.push("-i".into());
        args.push(path.to_string_lossy().into_owned());
    }
    args.push("-filter_complex".into());
    args.push(filtergraph_inline.to_string());
    args.push("-c:v".into());
    args.push("libx264".into());
    args.push("-preset".into());
    args.push("veryfast".into());
    args.push("-c:a".into());
    args.push("aac".into());
    args.push("-b:a".into());
    args.push("192k".into());
    args.push("-movflags".into());
    args.push("+faststart".into());
    args.push(output.to_string_lossy().into_owned());
    args
}

/// Compose a Timeline into `output.mp4`. Synthesizes the filtergraph, joins
/// it with `;`, and spawns the FFmpeg sidecar. The original graph is also
/// written to `output.filter` for the captured log.
pub async fn render_timeline(
    app: &AppHandle,
    project: &Project,
    output: PathBuf,
) -> Result<String, ProjectError> {
    if let Some(parent) = output.parent() {
        fs::create_dir_all(parent)?;
    }
    let inputs = collect_inputs(project);
    if inputs.is_empty() {
        return Err(ProjectError::Invalid("nothing to render".into()));
    }
    let filtergraph = build_filtergraph(project, &inputs)?;
    let inline = filtergraph.replace('\n', ";");
    let script_path = output.with_extension("filter");
    fs::write(&script_path, &filtergraph)?;
    let args = render_argv(&inputs, &inline, &output);
    let cmd = ffmpeg_command(app, &args)?;
    let out_handle = cmd
        .output()
        .await
        .map_err(|e| ProjectError::Other(format!("ffmpeg spawn: {e}")))?;
    let _ = fs::remove_file(&script_path);
    if !out_handle.status.success() {
        let stderr = String::from_utf8_lossy(&out_handle.stderr).into_owned();
        return Err(ProjectError::Other(format!("ffmpeg failed: {stderr}")));
    }
    Ok(format!(
        "# argv\nffmpeg {}\n\n# filtergraph\n{filtergraph}",
        args.join(" ")
    ))
}

/// v1 concat-only fallback kept for back-compat; equivalent to
/// `render_timeline` today.
pub async fn render_concat(
    app: &AppHandle,
    project: &Project,
    output: PathBuf,
) -> Result<String, ProjectError> {
    render_timeline(app, project, output).await
}

// --- Filtergraph construction ------------------------------------------------

/// One path per clip in the order it will appear in the filtergraph (`-i`
/// argument order). `pub(crate)` for the integration tests below.
pub(crate) fn collect_inputs(project: &Project) -> Vec<PathBuf> {
    let mut paths: Vec<PathBuf> = Vec::new();
    for track in &project.timeline.tracks {
        for clip in &track.clips {
            if let Some(asset) = project.assets.iter().find(|a| a.id == clip.asset_id) {
                paths.push(PathBuf::from(&asset.path));
            }
        }
    }
    paths
}

/// Build the per-line filtergraph. Each line terminates with `\n`; the
/// orchestrator joins them with `;` before handing to ffmpeg. Stable crown
/// jewel — the runtime test pins its behaviour.
pub(crate) fn build_filtergraph(
    project: &Project,
    inputs: &[PathBuf],
) -> Result<String, ProjectError> {
    let mut script = String::new();
    let mut video_labels: Vec<String> = Vec::new();
    let mut audio_inputs: Vec<(usize, String, TrackKind, i64, i64, Option<f64>)> = Vec::new();
    // ^ (index, label, track kind, start_ms, end_ms, volume)

    for (track_pos, track) in project.timeline.tracks.iter().enumerate() {
        if track.muted.unwrap_or(false) {
            continue;
        }
        for clip in &track.clips {
            let Some(asset) = project.assets.iter().find(|a| a.id == clip.asset_id) else {
                continue;
            };
            let Some(input_idx) = inputs.iter().position(|p| p == &PathBuf::from(&asset.path)) else {
                continue;
            };
            match track.kind {
                TrackKind::Video => {
                    let v = format!("v{}", video_labels.len());
                    let s = clip.in_ms as f64 / 1000.0;
                    let e = clip.out_ms as f64 / 1000.0;
                    script.push_str(&format!(
                        "[{i}:v]trim=start={s:.3}:end={e:.3},setpts=PTS-STARTPTS,setpts=PTS+{start}/TB[{v}]\n",
                        i = input_idx,
                        s = s,
                        e = e,
                        v = v,
                        start = clip.start_ms,
                    ));
                    video_labels.push(v);
                }
                TrackKind::Dialogue | TrackKind::Music | TrackKind::Sfx => {
                    let a = format!("a{}_{}", track_pos, audio_inputs.len());
                    let s = clip.in_ms as f64 / 1000.0;
                    let e = clip.out_ms as f64 / 1000.0;
                    let vol = track.volume.unwrap_or(1.0);
                    let vol_expr = format!("volume={:.3}", vol);
                    script.push_str(&format!(
                        "[{i}:a]atrim=start={s:.3}:end={e:.3},asetpts=PTS-STARTPTS,{vol}[{a}]\n",
                        i = input_idx,
                        s = s,
                        e = e,
                        a = a,
                        vol = vol_expr,
                    ));
                    let end = clip.start_ms + (clip.out_ms - clip.in_ms);
                    audio_inputs.push((input_idx, a, track.kind, clip.start_ms, end, Some(vol)));
                }
            }
        }
    }

    if video_labels.is_empty() {
        return Err(ProjectError::Invalid("timeline has no video track".into()));
    }

    // Video concat with xfade transitions between consecutive clips.
    if video_labels.len() == 1 {
        script.push_str(&format!("[{}]copy[vout]\n", video_labels[0]));
    } else {
        let mut prev = video_labels[0].clone();
        for (i, label) in video_labels.iter().enumerate().skip(1) {
            let out = format!("vx{}", i);
            let xfade_dur: f64 = 0.5;
            script.push_str(&format!(
                "[{prev}][{label}]xfade=transition=fade:duration={dur:.3}:offset=0[{out}]\n",
                prev = prev,
                label = label,
                out = out,
                dur = xfade_dur,
            ));
            prev = out;
        }
        script.push_str(&format!("[{prev}]copy[vout]\n"));
    }

    // Audio mix. Music is ducked around dialogue windows.
    if audio_inputs.is_empty() {
        script.push_str("anullsrc=r=44100:cl=st[aout]\n");
    } else {
        let mut d_labels = Vec::new();
        let mut m_labels = Vec::new();
        let mut s_labels = Vec::new();
        for (_idx, label, kind, _start, _end, _vol) in &audio_inputs {
            match kind {
                TrackKind::Dialogue => d_labels.push(label.clone()),
                TrackKind::Music => m_labels.push(label.clone()),
                TrackKind::Sfx => s_labels.push(label.clone()),
                _ => {}
            }
        }

        // Ducking envelope: each music bus multiplied by a per-time envelope
        // that dips to 0.25 for the union of dialogue windows. For now we
        // share the *first* dialogue window's bounds (a finer per-line
        // envelope is tracked in docs/11). The escaping (`\,`) is
        // significant — ffmpeg's expression parser uses commas as parens.
        if !m_labels.is_empty() && !d_labels.is_empty() {
            let union_expr: String = d_labels
                .iter()
                .map(|_label| {
                    let (start_ms, end_ms) = audio_inputs
                        .iter()
                        .find(|(_, _, k, _, _, _)| matches!(k, TrackKind::Dialogue))
                        .map(|(_, _, _, s, e, _)| (*s, *e))
                        .unwrap_or((0, 0));
                    let a = start_ms as f64 / 1000.0;
                    let b = end_ms as f64 / 1000.0;
                    format!(r"if(lt(t\,{a:.3})\,0\,if(lt(t\,{b:.3})\,0.25,1))*1")
                })
                .collect::<Vec<_>>()
                .join("+");
            for m in &m_labels {
                let out = format!("{}_ducked", m);
                script.push_str(&format!("[{m}]volume='{union_expr}'[{out}]\n"));
            }
            m_labels = m_labels.iter().map(|m| format!("{}_ducked", m)).collect();
        }

        let mut mix_inputs: Vec<String> = Vec::new();
        if !d_labels.is_empty() {
            if d_labels.len() == 1 {
                script.push_str(&format!("[{}]anull[aout_d]\n", d_labels[0]));
            } else {
                script.push_str(&format!(
                    "{}[aout_d]amix=inputs={n}:duration=longest:normalize=0[aout_d]\n",
                    d_labels
                        .iter()
                        .map(|l| format!("[{l}]"))
                        .collect::<Vec<_>>()
                        .join(""),
                    n = d_labels.len()
                ));
            }
            mix_inputs.push("[aout_d]".into());
        }
        if !m_labels.is_empty() {
            if m_labels.len() == 1 {
                script.push_str(&format!("[{}]anull[aout_m]\n", m_labels[0]));
            } else {
                script.push_str(&format!(
                    "{}[aout_m]amix=inputs={n}:duration=longest:normalize=0[aout_m]\n",
                    m_labels
                        .iter()
                        .map(|l| format!("[{l}]"))
                        .collect::<Vec<_>>()
                        .join(""),
                    n = m_labels.len()
                ));
            }
            mix_inputs.push("[aout_m]".into());
        }
        if !s_labels.is_empty() {
            if s_labels.len() == 1 {
                script.push_str(&format!("[{}]anull[aout_s]\n", s_labels[0]));
            } else {
                script.push_str(&format!(
                    "{}[aout_s]amix=inputs={n}:duration=longest:normalize=0[aout_s]\n",
                    s_labels
                        .iter()
                        .map(|l| format!("[{l}]"))
                        .collect::<Vec<_>>()
                        .join(""),
                    n = s_labels.len()
                ));
            }
            mix_inputs.push("[aout_s]".into());
        }

        // Reduce the per-bus pads to a single `[aout]` pad. With one bus,
        // anull passthrough; with many, amix. The earlier version tacked
        // a literal `[aout]` onto the input pads, leaking it as an
        // extra input to ffmpeg's parser and breaking `inputs=N`.
        if mix_inputs.len() == 1 {
            script.push_str(&format!("{}anull[aout]\n", mix_inputs[0]));
        } else {
            script.push_str(&format!(
                "{0}amix=inputs={n}:duration=longest:normalize=0[aout]\n",
                mix_inputs.join(""),
                n = mix_inputs.len()
            ));
        }
    }

    // Terminal concat. With no output labels ffmpeg 8 wires the two pads
    // directly to the encoder (named output pads that are never consumed
    // trigger "Filter 'concat' has output 0 (outv) unconnected").
    script.push_str("[vout][aout]concat=n=1:v=1:a=1\n");
    Ok(script)
}

// --- Tests ------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use crate::project::model::{
        AspectRatio, Asset, AssetKind, AssetSource, Clip, Locale, Timeline, Track, VisualDirection,
    };
    use std::process::{Command, Stdio};

    fn synthesize_clip(path: &std::path::Path, seconds: u32, color: &str) {
        let out = Command::new("ffmpeg")
            .args([
                "-y",
                "-f",
                "lavfi",
                "-i",
                &format!("color=c={color}:size=320x240:rate=24:duration={seconds}"),
                "-c:v",
                "libx264",
                "-pix_fmt",
                "yuv420p",
            ])
            .arg(path)
            .stdin(Stdio::null())
            .output()
            .expect("spawn ffmpeg for video fixture");
        assert!(
            out.status.success(),
            "video fixture failed: {}",
            String::from_utf8_lossy(&out.stderr)
        );
    }

    fn synthesize_speech(path: &std::path::Path, seconds: u32, freq: u32) {
        let out = Command::new("ffmpeg")
            .args([
                "-y",
                "-f",
                "lavfi",
                "-i",
                &format!("sine=frequency={freq}:duration={seconds}"),
                "-c:a",
                "libmp3lame",
            ])
            .arg(path)
            .stdin(Stdio::null())
            .output()
            .expect("spawn ffmpeg for audio fixture");
        assert!(
            out.status.success(),
            "audio fixture failed: {}",
            String::from_utf8_lossy(&out.stderr)
        );
    }

    /// Build a synthetic project with two video clips + a dialogue track +
    /// a music track (multi-bus audio path).
    fn build_test_project(dir: &std::path::Path) -> (Project, Vec<PathBuf>) {
        let v1 = dir.join("v1.mp4");
        let v2 = dir.join("v2.mp4");
        let d = dir.join("d.mp3");
        let m = dir.join("m.mp3");
        synthesize_clip(&v1, 2, "red");
        synthesize_clip(&v2, 2, "blue");
        synthesize_speech(&d, 4, 440);
        synthesize_speech(&m, 4, 220);

        let mk = |id: &str, kind: AssetKind, path: &std::path::Path| Asset {
            id: id.into(),
            kind,
            path: path.to_string_lossy().into_owned(),
            mime: "test".into(),
            width: None,
            height: None,
            duration_ms: None,
            cost_usd: None,
            currency: None,
            mini_max_file_id: None,
            source: AssetSource {
                endpoint: "test".into(),
                ..Default::default()
            },
            created_at: "2026-01-01T00:00:00Z".into(),
        };

        let project = Project {
            id: "test".into(),
            name: "test".into(),
            created_at: "2026-01-01T00:00:00Z".into(),
            updated_at: "2026-01-01T00:00:00Z".into(),
            locale: Locale::En,
            aspect_ratio: AspectRatio::Landscape,
            visual_direction: VisualDirection::default(),
            scenario: String::new(),
            screenplay: Default::default(),
            look_dev: Default::default(),
            timeline: Timeline {
                tracks: vec![
                    Track {
                        id: "tr-v".into(),
                        kind: TrackKind::Video,
                        clips: vec![
                            Clip {
                                id: "c-v1".into(),
                                asset_id: "a-v1".into(),
                                track_id: "tr-v".into(),
                                start_ms: 0,
                                in_ms: 0,
                                out_ms: 2000,
                                transition_in: None,
                                transition_out: None,
                            },
                            Clip {
                                id: "c-v2".into(),
                                asset_id: "a-v2".into(),
                                track_id: "tr-v".into(),
                                start_ms: 2000,
                                in_ms: 0,
                                out_ms: 2000,
                                transition_in: None,
                                transition_out: None,
                            },
                        ],
                        locked: None,
                        muted: None,
                        volume: None,
                    },
                    Track {
                        id: "tr-d".into(),
                        kind: TrackKind::Dialogue,
                        clips: vec![Clip {
                            id: "c-d".into(),
                            asset_id: "a-d".into(),
                            track_id: "tr-d".into(),
                            start_ms: 0,
                            in_ms: 0,
                            out_ms: 4000,
                            transition_in: None,
                            transition_out: None,
                        }],
                        locked: None,
                        muted: None,
                        volume: None,
                    },
                    Track {
                        id: "tr-m".into(),
                        kind: TrackKind::Music,
                        clips: vec![Clip {
                            id: "c-m".into(),
                            asset_id: "a-m".into(),
                            track_id: "tr-m".into(),
                            start_ms: 0,
                            in_ms: 0,
                            out_ms: 4000,
                            transition_in: None,
                            transition_out: None,
                        }],
                        locked: None,
                        muted: None,
                        volume: Some(1.0),
                    },
                ],
                duration_ms: 4000,
                fps: 24,
            },
            assets: vec![
                mk("a-v1", AssetKind::Video, &v1),
                mk("a-v2", AssetKind::Video, &v2),
                mk("a-d", AssetKind::AudioSpeech, &d),
                mk("a-m", AssetKind::AudioMusic, &m),
            ],
            voices: vec![],
            render_jobs: vec![],
            presets: None,
            outline: None,
            music_brief: None,
        };
        let inputs = collect_inputs(&project);
        (project, inputs)
    }

    /// Single-bus fixture: video + dialogue only. Exercises the
    /// `mix_inputs.len() == 1 → anull passthrough` branch.
    fn build_single_bus_project(dir: &std::path::Path) -> (Project, Vec<PathBuf>) {
        let v1 = dir.join("v1.mp4");
        let d = dir.join("d.mp3");
        synthesize_clip(&v1, 2, "green");
        synthesize_speech(&d, 2, 660);

        let mk = |id: &str, kind: AssetKind, path: &std::path::Path| Asset {
            id: id.into(),
            kind,
            path: path.to_string_lossy().into_owned(),
            mime: "test".into(),
            width: None,
            height: None,
            duration_ms: None,
            cost_usd: None,
            currency: None,
            mini_max_file_id: None,
            source: AssetSource {
                endpoint: "test".into(),
                ..Default::default()
            },
            created_at: "2026-01-01T00:00:00Z".into(),
        };

        let project = Project {
            id: "single-bus".into(),
            name: "single-bus".into(),
            created_at: "2026-01-01T00:00:00Z".into(),
            updated_at: "2026-01-01T00:00:00Z".into(),
            locale: Locale::En,
            aspect_ratio: AspectRatio::Landscape,
            visual_direction: VisualDirection::default(),
            scenario: String::new(),
            screenplay: Default::default(),
            look_dev: Default::default(),
            timeline: Timeline {
                tracks: vec![
                    Track {
                        id: "tr-v".into(),
                        kind: TrackKind::Video,
                        clips: vec![Clip {
                            id: "c-v1".into(),
                            asset_id: "a-v1".into(),
                            track_id: "tr-v".into(),
                            start_ms: 0,
                            in_ms: 0,
                            out_ms: 2000,
                            transition_in: None,
                            transition_out: None,
                        }],
                        locked: None,
                        muted: None,
                        volume: None,
                    },
                    Track {
                        id: "tr-d".into(),
                        kind: TrackKind::Dialogue,
                        clips: vec![Clip {
                            id: "c-d".into(),
                            asset_id: "a-d".into(),
                            track_id: "tr-d".into(),
                            start_ms: 0,
                            in_ms: 0,
                            out_ms: 2000,
                            transition_in: None,
                            transition_out: None,
                        }],
                        locked: None,
                        muted: None,
                        volume: None,
                    },
                ],
                duration_ms: 2000,
                fps: 24,
            },
            assets: vec![
                mk("a-v1", AssetKind::Video, &v1),
                mk("a-d", AssetKind::AudioSpeech, &d),
            ],
            render_jobs: vec![],
            voices: vec![],
            presets: None,
            outline: None,
            music_brief: None,
        };
        let inputs = collect_inputs(&project);
        (project, inputs)
    }

    fn fresh_dir(suffix: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir()
            .join(format!("lumio-render-{suffix}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("mkdir");
        dir
    }

    /// Probe a media file with `ffprobe` and return its streams. Panics if
    /// ffprobe is missing or the file is unreadable.
    fn ffprobe_streams(path: &std::path::Path) -> Vec<(String, f64)> {
        let out = Command::new("ffprobe")
            .args([
                "-v",
                "error",
                "-show_entries",
                "stream=codec_type,duration:format=json",
                "-of",
                "json",
            ])
            .arg(path)
            .stdin(Stdio::null())
            .output()
            .expect("ffprobe runs (install ffmpeg/ffprobe)");
        assert!(out.status.success(), "ffprobe failed: {}", String::from_utf8_lossy(&out.stderr));
        let text = String::from_utf8_lossy(&out.stdout);
        // Minimal parse — we only need stream→codec_type + duration.
        let mut kinds: Vec<(String, f64)> = Vec::new();
        // crude parsing: '"codec_type": "video" / "audio"' + best-effort duration
        let mut current_kind = String::new();
        let mut current_dur: f64 = 0.0;
        for line in text.lines() {
            let t = line.trim().trim_end_matches(',');
            if let Some(rest) = t.strip_prefix("\"codec_type\":") {
                current_kind = rest.trim().trim_matches('"').to_string();
            } else if let Some(rest) = t.strip_prefix("\"duration\":") {
                if let Ok(v) = rest.trim().trim_matches('"').parse::<f64>() {
                    current_dur = v;
                }
            } else if t == "}" && !current_kind.is_empty() {
                kinds.push((current_kind.clone(), current_dur));
                current_kind.clear();
                current_dur = 0.0;
            }
        }
        kinds
    }

    #[test]
    fn filtergraph_includes_video_xfade_and_audio_ducking() {
        let dir = fresh_dir("graph");
        let (project, inputs) = build_test_project(&dir);
        let script = build_filtergraph(&project, &inputs).expect("filtergraph");
        assert!(script.contains("xfade=transition=fade"), "expected xfade:\n{script}");
        assert!(script.contains("volume="), "expected volume=");
        assert!(script.contains("concat=n=1:v=1:a=1"), "expected final concat");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn ffmpeg_produces_a_valid_mp4_from_real_filtergraph() {
        let dir = fresh_dir("e2e-multi");
        let (project, inputs) = build_test_project(&dir);
        let script = build_filtergraph(&project, &inputs).expect("filtergraph");
        let mp4 = dir.join("out.mp4");
        let inline = script.replace('\n', ";");
        let argv = render_argv(&inputs, &inline, &mp4);
        let out = Command::new("ffmpeg")
            .args(&argv)
            .stdin(Stdio::null())
            .output()
            .expect("ffmpeg e2e");
        assert!(
            out.status.success(),
            "ffmpeg e2e failed:\n--stdout--\n{}\n--stderr--\n{}",
            String::from_utf8_lossy(&out.stdout),
            String::from_utf8_lossy(&out.stderr)
        );
        assert!(mp4.exists(), "expected mp4 at {}", mp4.display());
        let metadata = std::fs::metadata(&mp4).expect("stat mp4");
        assert!(metadata.len() > 0, "mp4 is empty");

        // Content check: the rendered mp4 must be a real COMPOSITE — both
        // video and audio streams present, and the duration must match the
        // timeline (≈ 4 s). "ffmpeg exited 0 + non-empty file" alone can
        // false-pass if a `-map` selection picks a raw input stream.
        let streams = ffprobe_streams(&mp4);
        assert!(
            streams.iter().any(|(k, _)| k == "video"),
            "no video stream in mp4; streams={streams:?}"
        );
        assert!(
            streams.iter().any(|(k, _)| k == "audio"),
            "no audio stream in mp4; streams={streams:?}"
        );
        let longest = streams.iter().map(|(_, d)| *d).fold(0.0_f64, f64::max);
        assert!(
            (longest - 4.0).abs() < 1.0,
            "rendered duration {longest}s far from expected 4s; streams={streams:?}"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn ffmpeg_handles_single_audio_bus_via_anull_passthrough() {
        // Single-bus audio (dialogue only) exercises the
        // `mix_inputs.len() == 1 → anull passthrough` branch — the path that
        // a freshly-opened project hits before music is added.
        let dir = fresh_dir("e2e-single");
        let (project, inputs) = build_single_bus_project(&dir);
        let script = build_filtergraph(&project, &inputs).expect("filtergraph");
        let mp4 = dir.join("out.mp4");
        let inline = script.replace('\n', ";");
        let argv = render_argv(&inputs, &inline, &mp4);
        let out = Command::new("ffmpeg")
            .args(&argv)
            .stdin(Stdio::null())
            .output()
            .expect("ffmpeg e2e single bus");
        assert!(
            out.status.success(),
            "ffmpeg single-bus failed:\n--stdout--\n{}\n--stderr--\n{}",
            String::from_utf8_lossy(&out.stdout),
            String::from_utf8_lossy(&out.stderr)
        );
        let streams = ffprobe_streams(&mp4);
        assert!(streams.iter().any(|(k, _)| k == "video"), "no video stream");
        assert!(streams.iter().any(|(k, _)| k == "audio"), "no audio stream");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
