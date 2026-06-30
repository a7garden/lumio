//! Client-side pricing table for media generations (docs/12 §7.1).
//!
//! MiniMax exposes no pre-call cost estimate; the published rate card is the
//! only authoritative source. Lumio ships this table verbatim and computes
//! a deterministic pre-generation estimate from it — no API call required.
//!
//! `pricing.paygo` values are *per unit* (per clip / per image / per character
//! / per second of audio) in USD. Conversion to other currencies uses
//! `currency_rate` below; the rates are user-editable in `settings.json` so a
//! director on EUR can keep the numbers local.

use super::model::{AssetKind, BudgetCurrency, RenderResolution};

#[derive(Debug, Clone)]
pub struct MediaCost {
    pub usd: f64,
    pub currency: BudgetCurrency,
}

const USD_TO_EUR: f64 = 0.92;
const USD_TO_JPY: f64 = 156.0;

fn convert(usd: f64, c: BudgetCurrency) -> f64 {
    match c {
        BudgetCurrency::Usd => usd,
        BudgetCurrency::Eur => usd * USD_TO_EUR,
        BudgetCurrency::Jpy => usd * USD_TO_JPY,
    }
}

fn pack(usd: f64, c: BudgetCurrency) -> MediaCost {
    MediaCost {
        usd: convert(usd, c),
        currency: c,
    }
}

/// Hailuo per-clip price (USD). Doubled for 1080P, quadrupled for 4K.
fn hailuo_per_clip(duration_s: u32, res: RenderResolution) -> f64 {
    let base = if duration_s <= 6 { 0.60 } else { 1.00 };
    match res {
        RenderResolution::P720 => base,
        RenderResolution::P1080 => base * 2.0,
        RenderResolution::K4 => base * 4.0,
    }
}

/// `image-01` per image.
const IMAGE_01: f64 = 0.035;

/// `speech-2.8-hd` per 1,000 characters.
const SPEECH_PER_1K: f64 = 0.10;

/// `music-2.6` per 30 seconds.
const MUSIC_PER_30S: f64 = 0.50;

pub fn cost_for(
    kind: AssetKind,
    units: f64,
    currency: BudgetCurrency,
    res: RenderResolution,
) -> MediaCost {
    let usd = match kind {
        AssetKind::Video => hailuo_per_clip(units as u32, res),
        AssetKind::Image => IMAGE_01 * units,
        AssetKind::AudioSpeech => (units / 1000.0) * SPEECH_PER_1K,
        AssetKind::AudioMusic => (units / 30.0) * MUSIC_PER_30S,
        AssetKind::Sfx => 0.10 * units,
    };
    pack(usd, currency)
}
