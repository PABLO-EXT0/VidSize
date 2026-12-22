//! Everything VidSize decides about a video, with no I/O: what the file is, how
//! small it can go, and the exact FFmpeg commands that get it there.
//!
//! The desktop app, the Android app and the interface all use these numbers.
//! `src/lib/plan.ts` mirrors [`plan`] so the interface can answer while you drag;
//! `fixtures/plan_cases.json` is checked by both test suites to keep them equal.

pub mod args;
pub mod plan;
pub mod probe;
pub mod types;

pub use args::{build_passes, needs_two_passes, output_file_name};
pub use plan::{plan, Guard, Note, Plan};
pub use probe::parse_ffprobe_json;
pub use types::{AudioMode, Codec, EncoderCaps, JobOptions, MediaInfo, Profile};

#[derive(Debug, thiserror::Error)]
pub enum CoreError {
    #[error("VidSize could not read this file's details")]
    BadProbe(#[from] serde_json::Error),
    #[error("There is no video in this file")]
    NoVideoStream,
}
