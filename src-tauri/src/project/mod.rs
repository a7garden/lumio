//! Local-first project domain: the data model that a Lumio film is built on,
//! and the on-disk persistence layer under `$APPDATA/lumio/projects/<id>/`.
//!
//! The TypeScript contract in `src/lib/project.ts` mirrors these structs
//! (camelCase). Projects are JSON files; generated assets live alongside under
//! `assets/` and are referenced by immutable `Asset.id`. See
//! `docs/04-data-model.md`.

pub mod asset;
pub mod error;
pub mod frame_extract;
pub mod ledger;
pub mod model;
pub mod music_cover;
pub mod music_visual_cover;
pub mod pricing;
pub mod speech_long;
pub mod vcs;
pub mod store;
pub mod orchestrator;
pub mod video_ref;
pub mod voice;

pub use asset::{save_from_url, save_image, save_local};
pub use error::ProjectError;
pub use model::*;
pub use store::{project_assets_dir, project_blobs_dir, store_create, store_delete, store_list, store_open, store_save};
