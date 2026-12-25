//! What goes to and from the Kotlin side. Field names match its argument classes.

use serde::{Deserialize, Serialize, Serializer};
use tauri::ipc::Channel;

pub type Result<T> = std::result::Result<T, Error>;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("This only works on Android")]
    UnsupportedPlatform,

    /// The message is the plain sentence the Kotlin side rejected with.
    #[cfg(mobile)]
    #[error(transparent)]
    PluginInvoke(#[from] tauri::plugin::mobile::PluginInvokeError),
}

impl Serialize for Error {
    fn serialize<S: Serializer>(&self, serializer: S) -> std::result::Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.to_string())
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbeVideoRequest {
    /// A `content://` or `file://` URI, or a plain path.
    pub path: String,
}

/// Width and height are as displayed, so an upright video is taller than wide.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct VideoMetadata {
    pub file_name: String,
    pub width: u32,
    pub height: u32,
    pub duration_sec: f64,
    pub size_bytes: u64,
    pub bitrate_bps: u64,
    pub fps: f64,
    /// Short name such as `hevc`, `h264` or `vp9`.
    pub video_codec: String,
    pub is_10bit: bool,
    pub is_hdr: bool,
    pub video_stream: u32,
    pub has_audio: bool,
    pub audio_codec: Option<String>,
    pub audio_bitrate_bps: Option<u64>,
    pub audio_channels: u32,
    pub audio_tracks: u32,
    pub subtitle_tracks: u32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioClipRequest {
    pub path: String,
    pub start_sec: f64,
    pub end_sec: f64,
}

#[derive(Debug, Clone, Deserialize)]
pub struct AudioClipResponse {
    pub data: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtractFramesRequest {
    pub path: String,
    pub at_sec: Vec<f64>,
    /// Scale to exactly this width.
    pub width: Option<u32>,
    /// With `width`, also to exactly this height.
    pub height: Option<u32>,
    /// Or make the picture no taller than this.
    pub max_height: Option<u32>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ExtractFramesResponse {
    /// JPEG data URLs, one for each time asked for.
    pub frames: Vec<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompressVideoRequest {
    pub job_id: String,
    pub input_path: String,
    /// A plain file path. Nothing is put in the gallery until `publish_video`.
    pub output_path: String,
    /// `hevc`, `h264` or `av1`.
    pub codec: String,
    pub video_bitrate_bps: u64,
    /// New displayed size, when the picture is to be shrunk.
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub start_sec: Option<f64>,
    pub end_sec: Option<f64>,
    /// `keep`, `aac` (encode the sound again) or `mute`.
    pub audio: String,
    /// For HDR sources: `keep`, `tonemap` or `ignore`.
    pub hdr: Option<String>,
    /// Receives `{ "progress": 0.0..1.0 }`.
    pub on_progress: Option<Channel<serde_json::Value>>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompressVideoResponse {
    pub size_bytes: u64,
    /// Short name of the codec actually used, which may not be the one asked for.
    pub video_codec: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CancelCompressionRequest {
    pub job_id: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PublishVideoRequest {
    pub path: String,
    pub display_name: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PublishVideoResponse {
    pub uri: String,
    pub size_bytes: u64,
}

/// Takes back a video that `publish_video` saved.
#[derive(Debug, Clone, Serialize)]
pub struct DiscardVideoRequest {
    pub uri: String,
}

/// Deletes a video the person added. Android asks them first.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteOriginalRequest {
    pub uri: String,
    /// The size it had when it was added. A video that changed since is kept.
    pub size_bytes: u64,
}

#[derive(Debug, Clone, Deserialize)]
pub struct DeleteOriginalResponse {
    /// False when the person said no.
    pub deleted: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenVideoRequest {
    pub uri: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct KeepAwakeRequest {
    pub on: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SupportedEncoder {
    pub mime_type: String,
    pub is_hardware: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct SendVideosRequest {
    /// `boxcar`, `sleeve` or `locked`.
    pub app: String,
    pub paths: Vec<String>,
}

/// What became of a send, to the interface as it is.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct SendVideosResponse {
    /// False when the app that would take them is not here, or is too old.
    pub installed: bool,
    pub sent: u32,
    /// Videos that are no longer where they were.
    pub gone: u32,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct OpenOrbitResponse {
    pub opened: bool,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct SharedResponse {
    pub paths: Vec<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SupportedEncodersResponse {
    pub encoders: Vec<SupportedEncoder>,
    /// This Android version can turn HDR into ordinary colour.
    pub can_tonemap: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallVerifiedApkRequest {
    pub apk_path: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct InstallVerifiedApkResponse {
    pub launched: bool,
    pub message: String,
}
