//! Error type for project persistence and domain operations. Serialized to
//! the webview with the same `{ kind, message }` shape as `MiniMaxError` so the
//! frontend handles both uniformly.

use serde::Serialize;
use std::io;

#[derive(Debug, Serialize)]
#[serde(tag = "kind", content = "message")]
pub enum ProjectError {
    #[serde(rename = "io")]
    Io(String),
    #[serde(rename = "json")]
    Json(String),
    #[serde(rename = "notFound")]
    NotFound(String),
    #[serde(rename = "invalid")]
    Invalid(String),
    #[serde(rename = "other")]
    Other(String),
}

impl std::fmt::Display for ProjectError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Io(m) => write!(f, "io error: {m}"),
            Self::Json(m) => write!(f, "invalid json: {m}"),
            Self::NotFound(m) => write!(f, "not found: {m}"),
            Self::Invalid(m) => write!(f, "invalid project: {m}"),
            Self::Other(m) => write!(f, "{m}"),
        }
    }
}

impl std::error::Error for ProjectError {}

impl From<io::Error> for ProjectError {
    fn from(e: io::Error) -> Self {
        Self::Io(e.to_string())
    }
}

impl From<serde_json::Error> for ProjectError {
    fn from(e: serde_json::Error) -> Self {
        Self::Json(e.to_string())
    }
}
