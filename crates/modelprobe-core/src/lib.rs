//! ModelProbe core.
//!
//! Deliberately free of any Tauri dependency: everything here can be driven
//! from `modelprobe-cli` and verified against mock upstreams in tests.
//!
//! Module map (see CONTRACT.md for the behaviour each one owes):
//!   tester — endpoint input parsing, protocol discovery, model probing,
//!            capability probes, streaming chat, models.dev catalog
//!   store  — sqlite persistence for endpoint presets and probe history
//!   error  — one error enum, user-facing strings

pub mod error;
pub mod store;
pub mod tester;

pub use error::{Error, Result};

use serde::{Deserialize, Serialize};

/// UI language. The backend's user-facing error sentences follow it too, so a
/// Chinese UI never pops an English error at the moment it matters most.
///
/// `modelprobe-core` itself stays English regardless; translation happens at
/// the IPC boundary in `src-tauri`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
pub enum Language {
    #[default]
    #[serde(rename = "zh-CN")]
    ZhCn,
    #[serde(rename = "en")]
    En,
}
