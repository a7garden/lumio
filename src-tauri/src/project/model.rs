//! Canonical entity schemas for a Lumio project. Mirrors `src/lib/project.ts`
//! field-for-field (camelCase). See `docs/04-data-model.md`.

use serde::{Deserialize, Serialize};

// --- Enums ------------------------------------------------------------------

/// Screenplay content locale — selects TTS voice family and LLM output language.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Locale {
    En,
    Ko,
}

/// Output framing for the whole film.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
pub enum AspectRatio {
    #[serde(rename = "16:9")]
    Landscape,
    #[serde(rename = "9:16")]
    Portrait,
    #[serde(rename = "2.39:1")]
    Cinemascope,
}

/// Hailuo video generation mode per shot.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ShotMode {
    T2v,
    I2v,
    Fl2v,
    S2v,
}

/// How a shot inherits the previous shot's ending visual state.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ShotChaining {
    None,
    I2v,
    Fl2v,
}

impl Default for ShotChaining {
    fn default() -> Self {
        ShotChaining::None
    }
}

/// Single source of truth for a shot's generation progress.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ShotStatus {
    Draft,
    Queued,
    Generating,
    Ready,
    Failed,
}

impl Default for ShotStatus {
    fn default() -> Self {
        ShotStatus::Draft
    }
}

/// Render resolution tier for a shot.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
pub enum Resolution {
    #[serde(rename = "720P")]
    P720,
    #[serde(rename = "768P")]
    P768,
    #[serde(rename = "1080P")]
    P1080,
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum TimeOfDay {
    #[default]
    Day,
    Night,
    Dawn,
    Dusk,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum AssetKind {
    Image,
    Video,
    AudioSpeech,
    AudioMusic,
    Sfx,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum TrackKind {
    Video,
    Dialogue,
    Music,
    Sfx,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum VoiceOrigin {
    System,
    Cloned,
    Designed,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum RenderJobStatus {
    Queued,
    Rendering,
    Done,
    Failed,
}

impl Default for RenderJobStatus {
    fn default() -> Self {
        RenderJobStatus::Queued
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
pub enum ReferenceKind {
    #[serde(rename = "location")]
    Location,
    #[serde(rename = "prop")]
    Prop,
    #[serde(rename = "mood")]
    Mood,
}

/// Languages we surface in the voice picker; the system catalog covers many
/// more but these are the locales the project ships with.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
pub enum Language {
    En,
    Ko,
    Zh,
    Ja,
    Es,
}

impl Language {
    pub fn as_str(self) -> &'static str {
        match self {
            Language::En => "en",
            Language::Ko => "ko",
            Language::Zh => "zh",
            Language::Ja => "ja",
            Language::Es => "es",
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum TransitionKind {
    None,
    Fade,
    DipToBlack,
    Crossfade,
}

impl Default for TransitionKind {
    fn default() -> Self {
        TransitionKind::None
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
pub enum RenderResolution {
    #[serde(rename = "720p")]
    P720,
    #[serde(rename = "1080p")]
    P1080,
    #[serde(rename = "4k")]
    K4,
}

impl Default for RenderResolution {
    fn default() -> Self {
        RenderResolution::P1080
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
pub enum RenderCodec {
    #[serde(rename = "h264")]
    H264,
    #[serde(rename = "h265")]
    H265,
    #[serde(rename = "vp9")]
    Vp9,
}

impl Default for RenderCodec {
    fn default() -> Self {
        RenderCodec::H264
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
pub enum BudgetCurrency {
    #[serde(rename = "USD")]
    Usd,
    #[serde(rename = "EUR")]
    Eur,
    #[serde(rename = "JPY")]
    Jpy,
}

impl Default for BudgetCurrency {
    fn default() -> Self {
        BudgetCurrency::Usd
    }
}
/// Project-wide render medium — the largest aesthetic axis (live-action vs
/// animated/painted). Drives the compiled style suffix (docs/06 style line).
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
pub enum RenderMedium {
    #[serde(rename = "live-action")]
    LiveAction,
    #[serde(rename = "3d-animation")]
    ThreeDAnimation,
    #[serde(rename = "2d-anime")]
    TwoDAnime,
    #[serde(rename = "2d-cartoon")]
    TwoDCartoon,
    #[serde(rename = "watercolor")]
    Watercolor,
    #[serde(rename = "oil-painting")]
    OilPainting,
    #[serde(rename = "concept-art")]
    ConceptArt,
    #[serde(rename = "stop-motion")]
    StopMotion,
    #[serde(rename = "pixel-art")]
    PixelArt,
    #[serde(rename = "noir-bw")]
    NoirBw,
}

impl Default for RenderMedium {
    fn default() -> Self {
        RenderMedium::LiveAction
    }
}

/// Color-grade scheme, serialized kebab-case to match the TS union.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum PaletteScheme {
    Natural,
    TealOrange,
    Monochrome,
    Duotone,
    Pastel,
    HighContrast,
}

impl Default for PaletteScheme {
    fn default() -> Self {
        PaletteScheme::Natural
    }
}

/// Lighting mood tag, serialized kebab-case to match the TS union.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum LightingTag {
    Naturalistic,
    HighKey,
    LowKey,
    Neon,
    GoldenHour,
    Moody,
}

impl Default for LightingTag {
    fn default() -> Self {
        LightingTag::Naturalistic
    }
}

/// Whether a `Character` card was extracted by M3 during expansion or made
/// by hand. Serialized lowercase to match the TS union.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum CharacterSource {
    Extracted,
    Manual,
}

// --- Entities ---------------------------------------------------------------

/// Color palette sliders + scheme. Part of `VisualDirection`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Palette {
    #[serde(default)]
    pub warmth: f64,
    #[serde(default)]
    pub saturation: f64,
    #[serde(default)]
    pub scheme: PaletteScheme,
}

impl Default for Palette {
    fn default() -> Self {
        Self {
            warmth: 0.0,
            saturation: 0.6,
            scheme: PaletteScheme::Natural,
        }
    }
}

/// Project-wide visual direction: the single source of aesthetic truth that
/// every generator (screenplay mood, per-shot style line, image briefs,
/// character faces) compiles from. Mirrors `VisualDirection` in
/// `src/lib/project.ts`; see `src/lib/style.ts` (frontend compiler) and
/// `docs/06-prompt-engineering.md` (style line).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VisualDirection {
    #[serde(default)]
    pub medium: RenderMedium,
    #[serde(default)]
    pub realism: f64,
    #[serde(default)]
    pub cinematography: Vec<String>,
    #[serde(default)]
    pub palette: Palette,
    #[serde(default)]
    pub lighting: LightingTag,
    #[serde(default)]
    pub mood: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub era: Option<String>,
    #[serde(default)]
    pub film_grain: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub freeform: Option<String>,
}

impl Default for VisualDirection {
    fn default() -> Self {
        Self {
            medium: RenderMedium::LiveAction,
            realism: 0.8,
            cinematography: vec!["anamorphic".to_string(), "shallow depth of field".to_string()],
            palette: Palette::default(),
            lighting: LightingTag::Naturalistic,
            mood: Vec::new(),
            era: None,
            film_grain: 0.2,
            freeform: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub id: String,
    pub name: String,
    pub created_at: String,
    pub updated_at: String,
    pub locale: Locale,
    pub aspect_ratio: AspectRatio,
    #[serde(default)]
    pub visual_direction: VisualDirection,
    #[serde(default)]
    pub scenario: String,
    #[serde(default)]
    pub screenplay: Screenplay,
    #[serde(default)]
    pub look_dev: LookDev,
    #[serde(default)]
    pub timeline: Timeline,
    #[serde(default)]
    pub assets: Vec<Asset>,
    #[serde(default)]
    pub voices: Vec<Voice>,
    #[serde(default)]
    pub render_jobs: Vec<RenderJob>,
    #[serde(default)]
    pub presets: Option<GenerationPresets>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub outline: Option<Outline>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub music_brief: Option<MusicBrief>,
}
 
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GenerationPresets {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<TextPresets>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub video: Option<VideoPresets>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub speech: Option<SpeechPresets>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub image: Option<ImagePresets>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub music: Option<MusicPresets>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TextPresets {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub temperature: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_tokens: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub top_p: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub presence_penalty: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub frequency_penalty: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoPresets {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub duration: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub resolution: Option<Resolution>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub prompt_optimizer: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fast_pretreatment: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeechPresets {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub speed: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pitch: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub vol: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub english_normalization: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImagePresets {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub aspect_ratio: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub count: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MusicPresets {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub instrumental: Option<bool>,
}


#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Screenplay {
    #[serde(default)]
    pub acts: Vec<Act>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub raw_expand: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Act {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub summary: String,
    #[serde(default)]
    pub scenes: Vec<Scene>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Scene {
    pub id: String,
    pub heading: String,
    #[serde(default)]
    pub location: String,
    #[serde(default)]
    pub time_of_day: TimeOfDay,
    #[serde(default)]
    pub mood: String,
    #[serde(default)]
    pub dialogue: Vec<DialogueLine>,
    #[serde(default)]
    pub shots: Vec<Shot>,
    #[serde(default)]
    pub look_dev_refs: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub environment_seed_asset_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DialogueLine {
    pub id: String,
    pub character_id: String,
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub direction: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub voice_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub audio_asset_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Shot {
    pub id: String,
    pub scene_id: String,
    pub index: u32,
    #[serde(default)]
    pub shot_type: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub prompt: String,
    #[serde(default)]
    pub camera_commands: Vec<String>,
    #[serde(default = "default_shot_mode")]
    pub mode: ShotMode,
    #[serde(default)]
    pub chaining: ShotChaining,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub key_frame_asset_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_frame_asset_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subject_ref_asset_id: Option<String>,
    #[serde(default = "default_shot_duration")]
    pub duration: u32,
    #[serde(default = "default_shot_resolution")]
    pub resolution: Resolution,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub task_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub clip_asset_id: Option<String>,
    #[serde(default = "default_shot_status")]
    pub status: ShotStatus,
}

// --- Pipeline types (doc 19) -------------------------------------------------

/// Stage 0 output: the story premise, character roster, and act skeletons.
/// Intermediate artifact — consumed by Stages 1 and 2, retained on disk
/// only for idempotent resume. See `docs/19-screenplay-pipeline.md`.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Outline {
    #[serde(default)]
    pub premise: String,
    #[serde(default)]
    pub characters: Vec<CharacterRoster>,
    #[serde(default)]
    pub acts: Vec<ActSkeleton>,
    #[serde(default)]
    pub length: String,
}

/// A character stub in the outline — id/name/role only, no appearance.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CharacterRoster {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub role: String,
}

/// An act skeleton in the outline — scenes have no shots or dialogue yet.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActSkeleton {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub summary: String,
    #[serde(default)]
    pub scenes: Vec<SceneSkeleton>,
}

/// A scene skeleton — heading/location/mood only, no shots or dialogue.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SceneSkeleton {
    pub id: String,
    pub heading: String,
    #[serde(default)]
    pub location: String,
    #[serde(default)]
    pub time_of_day: TimeOfDay,
    #[serde(default)]
    pub mood: String,
}

/// Stage 3 output: a music cue sheet with per-act motifs.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MusicBrief {
    #[serde(default)]
    pub global: MusicCue,
    #[serde(default)]
    pub per_act: Vec<ActMusicCue>,
}

/// A single music cue — mood, tempo, genre, motif.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MusicCue {
    #[serde(default)]
    pub mood: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub suggested_bpm: Option<u32>,
    #[serde(default)]
    pub genre: String,
    #[serde(default)]
    pub motif: String,
}

/// Per-act music cue entry.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActMusicCue {
    pub act_id: String,
    #[serde(default)]
    pub cue: MusicCue,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LookDev {
    #[serde(default)]
    pub characters: Vec<Character>,
    #[serde(default)]
    pub locations: Vec<Reference>,
    #[serde(default)]
    pub props: Vec<Reference>,
    #[serde(default)]
    pub mood_board: Vec<Reference>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Character {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub role: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub appearance: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub personality: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wardrobe: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub accent_color: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subject_ref_asset_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub voice_id: Option<String>,
    #[serde(default)]
    pub alt_images: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<CharacterSource>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Reference {
    pub id: String,
    pub kind: ReferenceKind,
    pub prompt: String,
    #[serde(default)]
    pub asset_ids: Vec<String>,
    #[serde(default)]
    pub aspect_ratio: String,
}

/// Per-generation ledger entry recorded after each MiniMax call succeeds.
/// Persisted to `<project>/ledger.json` and emitted over `minimax://usage-recorded`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageEntry {
    pub id: String,
    pub kind: AssetKind,
    pub cost_usd: f64,
    #[serde(default = "default_budget_currency")]
    pub currency: BudgetCurrency,
    #[serde(default)]
    pub model: String,
    pub occurred_at: String,
    #[serde(default)]
    pub label: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Asset {
    pub id: String,
    pub kind: AssetKind,
    pub path: String,
    pub mime: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub width: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub height: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration_ms: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cost_usd: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub currency: Option<BudgetCurrency>,
    /// Upstream MiniMax file_id when the asset was downloaded from there.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mini_max_file_id: Option<String>,
    /// User-editable display name. Absent (not null) means the UI
    /// should show the timestamp label as today (docs/19 §10.1).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default)]
    pub source: AssetSource,
    pub created_at: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetSource {
    #[serde(default)]
    pub endpoint: String,
    #[serde(default)]
    pub model: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prompt: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub task_id: Option<String>,
    /// When set, this image asset is the visual cover for the
    /// `audio-music` asset with this id (docs/19 §10.2). Add-only;
    /// absent on every existing on-disk project.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cover_for_music_asset_id: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Timeline {
    #[serde(default)]
    pub tracks: Vec<Track>,
    #[serde(default)]
    pub duration_ms: i64,
    #[serde(default = "default_fps")]
    pub fps: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Track {
    pub id: String,
    pub kind: TrackKind,
    #[serde(default)]
    pub clips: Vec<Clip>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub locked: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub muted: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub volume: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Clip {
    pub id: String,
    pub asset_id: String,
    pub track_id: String,
    pub start_ms: i64,
    pub in_ms: i64,
    pub out_ms: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub transition_in: Option<Transition>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub transition_out: Option<Transition>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Transition {
    pub kind: TransitionKind,
    pub duration_ms: i64,
}

impl Default for Transition {
    fn default() -> Self {
        Self {
            kind: TransitionKind::None,
            duration_ms: 0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Voice {
    pub id: String,
    pub label: String,
    pub language: String,
    pub origin: VoiceOrigin,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub character_id: Option<String>,
    /// Source asset for `origin: "cloned"` voices.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sample_asset_id: Option<String>,
    /// Voice-design prompt for `origin: "designed"` voices.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub design_prompt: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenderJob {
    pub id: String,
    pub started_at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub finished_at: Option<String>,
    #[serde(default = "default_render_status")]
    pub status: RenderJobStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub output_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ffmpeg_log: Option<String>,
    pub options: RenderOptions,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenderOptions {
    #[serde(default)]
    pub resolution: RenderResolution,
    #[serde(default = "default_fps")]
    pub fps: u32,
    #[serde(default = "default_format")]
    pub format: String,
    #[serde(default)]
    pub codec: RenderCodec,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bitrate_kbps: Option<u32>,
    #[serde(default)]
    pub two_pass: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectSummary {
    pub id: String,
    pub name: String,
    pub created_at: String,
    pub updated_at: String,
    pub locale: Locale,
    pub aspect_ratio: AspectRatio,
    pub scenario: String,
    pub shot_count: u32,
}

// --- Defaults ---------------------------------------------------------------

fn default_shot_mode() -> ShotMode {
    ShotMode::T2v
}
fn default_shot_duration() -> u32 {
    6
}
fn default_shot_resolution() -> Resolution {
    Resolution::P1080
}
fn default_shot_status() -> ShotStatus {
    ShotStatus::Draft
}
fn default_fps() -> u32 {
    24
}
fn default_render_status() -> RenderJobStatus {
    RenderJobStatus::Queued
}
fn default_format() -> String {
    "mp4".to_string()
}
fn default_budget_currency() -> BudgetCurrency {
    BudgetCurrency::Usd
}
