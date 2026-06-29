//! MiniMax API client.
//!
//! One module per modality. All requests share the [`error::MiniMaxError`]
//! error type and the base URLs/constants in [`client`]. Requests are built
//! with the caller-supplied `reqwest::Client` and the in-memory API key.

pub mod balance;
pub mod client;
pub mod error;
pub mod files;
pub mod image;
pub mod music;
pub mod speech;
pub mod text;
pub mod types;
pub mod video;
