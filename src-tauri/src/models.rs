//! Shapes shared with the interface. `src/types/vidsize.ts` mirrors them and
//! `tests/contract.rs` keeps the two in step.

use serde::{Deserialize, Serialize};
use vidsize_core::{EncoderCaps, JobOptions, MediaInfo};

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct HardwareCaps {
    pub ffmpeg_path: Option<String>,
    pub ffprobe_path: Option<String>,
    /// `linux`, `windows`, `macos` or `android`.
    pub platform: String,
    pub can_pause: bool,
    #[serde(flatten)]
    pub encoding: EncoderCaps,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum JobStatus {
    Queued,
    Compressing,
    Paused,
    Success,
    Failed,
    Cancelled,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct EnqueueRequest {
    /// Chosen by the interface, and used in every event about this job.
    pub id: String,
    pub media: MediaInfo,
    pub options: JobOptions,
}

/// Sent as `job-status` whenever a job changes state.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct JobStatusEvent {
    pub job_id: String,
    pub status: JobStatus,
    pub output_path: Option<String>,
    pub output_size_bytes: Option<u64>,
    pub encoder: Option<String>,
    pub error_message: Option<String>,
    /// Something worth knowing about a job that worked.
    pub note: Option<String>,
    pub deleted_original: bool,
}

impl JobStatusEvent {
    pub fn new(job_id: &str, status: JobStatus) -> Self {
        Self {
            job_id: job_id.to_string(),
            status,
            output_path: None,
            output_size_bytes: None,
            encoder: None,
            error_message: None,
            note: None,
            deleted_original: false,
        }
    }
}

/// Sent as `job-progress` while a job runs.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct JobProgressEvent {
    pub job_id: String,
    pub progress_pct: f64,
    /// Seconds of video handled per second. Unknown on Android.
    pub speed: Option<f64>,
    pub eta_sec: Option<f64>,
}

/// One dropped or picked path: either a video or the reason it is not one.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ProbeResult {
    pub path: String,
    pub media: Option<MediaInfo>,
    pub error: Option<String>,
}

/// A short run of stills to play in a loop, as data URLs.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Footage {
    pub fps: f64,
    pub frames: Vec<String>,
}

/// The same few seconds before and after, frame for frame, as data URLs.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PreviewClips {
    pub fps: f64,
    pub before: Vec<String>,
    pub after: Vec<String>,
    /// The sound of the same seconds, as data URLs. None where there is none to play.
    pub sound_before: Option<String>,
    pub sound_after: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct HistoryRecord {
    pub id: String,
    pub input_path: String,
    pub output_path: String,
    pub file_name: String,
    pub original_size_bytes: u64,
    pub compressed_size_bytes: u64,
    pub saved_bytes: i64,
    pub reduction_pct: f64,
    pub codec: String,
    pub profile: String,
    pub encoder: String,
    pub width: u32,
    pub height: u32,
    pub duration_sec: f64,
    pub elapsed_sec: f64,
    pub completed_at: String,
    pub deleted_original: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct LifetimeStats {
    pub total_saved_bytes: i64,
    pub total_original_bytes: u64,
    pub total_compressed_bytes: u64,
    pub jobs_completed: u64,
    pub avg_reduction_pct: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AppSettings {
    /// None saves next to the original.
    pub output_dir: Option<String>,
    pub delete_original_after_verify: bool,
    pub concurrency: usize,
    pub default_profile: String,
    pub default_codec: String,
    /// The folder new videos are picked up from, with the folders inside it.
    #[serde(default)]
    pub watch_folder: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FolderFile {
    pub path: String,
    pub size: u64,
    /// Milliseconds since 1970. Tells a finished download from the same file half way.
    #[serde(default)]
    pub modified: u64,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct FolderScan {
    /// Complete videos VidSize has not finished with.
    pub ready: Vec<FolderFile>,
    /// Videos that look as if they are still arriving.
    pub waiting: usize,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            output_dir: None,
            delete_original_after_verify: false,
            concurrency: 2,
            default_profile: "medium".to_string(),
            default_codec: "hevc".to_string(),
            watch_folder: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct UpdateInfo {
    pub current_version: String,
    pub latest_version: String,
    pub update_available: bool,
    pub release_notes: String,
    pub published_at: Option<String>,
    /// This install can update itself. Otherwise the interface links to the download page.
    pub can_install: bool,
    pub download_page: String,
}
