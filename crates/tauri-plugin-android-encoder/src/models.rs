use serde::{Deserialize, Serialize};
use thiserror::Error;

pub type Result<T> = std::result::Result<T, Error>;

#[derive(Debug, Error)]
pub enum Error {
    #[error("unsupported platform: {0}")]
    UnsupportedPlatform(String),

    #[error("invalid argument: {0}")]
    InvalidArgument(String),

    #[error("encoder plugin error: {0}")]
    Plugin(String),

    #[cfg(mobile)]
    #[error(transparent)]
    PluginInvoke(#[from] tauri::plugin::mobile::PluginInvokeError),

    #[error(transparent)]
    Io(#[from] std::io::Error),

    #[error(transparent)]
    SerdeJson(#[from] serde_json::Error),
}

impl Serialize for Error {
    fn serialize<S>(&self, serializer: S) -> std::result::Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        serializer.serialize_str(self.to_string().as_ref())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AudioMode {
    Keep,
    Compress,
    Mute,
}

impl Default for AudioMode {
    fn default() -> Self {
        Self::Keep
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbeVideoRequest {
    pub path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoMetadata {
    pub path: String,
    pub file_name: String,
    pub width: u32,
    pub height: u32,
    pub duration_sec: f64,
    pub bitrate_bps: u64,
    pub codec: String,
    pub rotation: i32,
    pub size_bytes: u64,
    #[serde(default)]
    pub fps: f64,
    #[serde(default)]
    pub has_audio: bool,
    #[serde(default)]
    pub audio_codec: Option<String>,
    #[serde(default)]
    pub audio_bitrate_bps: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompressVideoRequest {
    pub job_id: String,
    pub input_path: String,
    #[serde(default)]
    pub codec: Option<String>,
    #[serde(default)]
    pub target_bitrate_bps: Option<u64>,
    #[serde(default)]
    pub target_height: Option<u32>,
    #[serde(default)]
    pub trim_start_sec: Option<f64>,
    #[serde(default)]
    pub trim_end_sec: Option<f64>,
    #[serde(default)]
    pub audio_mode: Option<AudioMode>,
    #[serde(default)]
    pub output_name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompressVideoResponse {
    pub job_id: String,
    pub output_uri: String,
    pub output_path: String,
    pub output_size_bytes: u64,
    pub duration_sec: f64,
    pub width: u32,
    pub height: u32,
    pub codec: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CancelCompressionRequest {
    pub job_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CancelCompressionResponse {
    pub job_id: String,
    pub cancelled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SupportedEncoder {
    pub name: String,
    pub mime_type: String,
    pub is_hardware: bool,
    #[serde(default)]
    pub max_width: Option<u32>,
    #[serde(default)]
    pub max_height: Option<u32>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SupportedEncodersResponse {
    pub has_hevc: bool,
    pub has_h264: bool,
    pub has_av1: bool,
    #[serde(default)]
    pub encoders: Vec<SupportedEncoder>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallVerifiedApkRequest {
    pub apk_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallVerifiedApkResponse {
    pub launched: bool,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompressionProgressEvent {
    pub job_id: String,
    pub progress_pct: f64,
    pub state: String,
    pub elapsed_ms: u64,
}
