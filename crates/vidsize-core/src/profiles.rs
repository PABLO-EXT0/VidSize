use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum CompressionProfile {
    Large,
    Medium,
    Small,
    CustomTargetMb { target_mb: u64 },
}

impl Default for CompressionProfile {
    fn default() -> Self {
        Self::Medium
    }
}

impl CompressionProfile {
    pub fn slug(&self) -> String {
        match self {
            Self::Large => "large".to_string(),
            Self::Medium => "medium".to_string(),
            Self::Small => "small".to_string(),
            Self::CustomTargetMb { target_mb } => format!("{target_mb}mb"),
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "snake_case")]
pub enum CodecOverride {
    #[default]
    AutoHevc,
    H264,
    Av1,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "snake_case")]
pub enum AudioMode {
    #[default]
    Keep,
    Compress,
    Mute,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
pub struct TrimRange {
    pub start_sec: f64,
    pub end_sec: f64,
}

impl TrimRange {
    pub fn duration_sec(&self) -> Option<f64> {
        if self.start_sec.is_finite()
            && self.end_sec.is_finite()
            && self.start_sec >= 0.0
            && self.end_sec > self.start_sec
        {
            Some(self.end_sec - self.start_sec)
        } else {
            None
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct JobOptions {
    pub profile: CompressionProfile,
    #[serde(default)]
    pub codec_override: CodecOverride,
    #[serde(default)]
    pub audio_mode: AudioMode,
    #[serde(default)]
    pub trim: Option<TrimRange>,
    #[serde(default)]
    pub output_dir: Option<String>,
    #[serde(default = "default_true")]
    pub allow_downscale: bool,
    #[serde(default = "default_true")]
    pub preserve_10bit: bool,
}

impl Default for JobOptions {
    fn default() -> Self {
        Self {
            profile: CompressionProfile::Medium,
            codec_override: CodecOverride::AutoHevc,
            audio_mode: AudioMode::Keep,
            trim: None,
            output_dir: None,
            allow_downscale: true,
            preserve_10bit: true,
        }
    }
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct HardwareCaps {
    pub has_nvenc_h264: bool,
    pub has_nvenc_hevc: bool,
    pub has_nvenc_av1: bool,
    pub has_vaapi_hevc: bool,
    pub has_qsv_hevc: bool,
    pub has_amf_hevc: bool,
    pub has_mediacodec_hevc: bool,
    pub platform: String,
}

impl Default for HardwareCaps {
    fn default() -> Self {
        Self {
            has_nvenc_h264: false,
            has_nvenc_hevc: false,
            has_nvenc_av1: false,
            has_vaapi_hevc: false,
            has_qsv_hevc: false,
            has_amf_hevc: false,
            has_mediacodec_hevc: false,
            platform: "unknown".to_string(),
        }
    }
}
