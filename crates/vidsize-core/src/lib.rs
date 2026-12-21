//! Pure-Rust Smart Compression Engine for VidSize.

pub mod ffmpeg_args;
pub mod guard;
pub mod probe;
pub mod profiles;

use thiserror::Error;

pub use ffmpeg_args::{build_ffmpeg_args, build_output_path, FfmpegCommandPlan};
pub use guard::{analyze_media, GuardStatus, SmartPlan};
pub use probe::{parse_ffprobe_json, MediaInfo};
pub use profiles::{
    AudioMode, CodecOverride, CompressionProfile, HardwareCaps, JobOptions, TrimRange,
};

#[derive(Debug, Error)]
pub enum CoreError {
    #[error("Failed to parse ffprobe JSON: {0}")]
    JsonParse(#[from] serde_json::Error),

    #[error("No video stream found in media metadata")]
    NoVideoStream,

    #[error("Invalid media duration: {0}")]
    InvalidDuration(f64),

    #[error("Invalid trim range: start={start_sec}s, end={end_sec}s")]
    InvalidTrimRange { start_sec: f64, end_sec: f64 },

    #[error("Invalid target size: {target_mb} MB")]
    InvalidTargetSize { target_mb: u64 },
}
