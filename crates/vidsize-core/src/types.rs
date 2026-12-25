use serde::{Deserialize, Serialize};

/// What VidSize knows about a source file. Width and height are as displayed,
/// so an upright phone video is taller than it is wide.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct MediaInfo {
    pub path: String,
    pub file_name: String,
    pub duration_sec: f64,
    pub size_bytes: u64,
    pub width: u32,
    pub height: u32,
    pub fps: f64,
    pub bitrate_bps: u64,
    pub video_codec: String,
    pub pix_fmt: String,
    pub is_10bit: bool,
    pub is_hdr: bool,
    pub is_interlaced: bool,
    /// Index of the picture stream inside the file (cover art can come first).
    pub video_stream: u32,
    pub has_audio: bool,
    pub audio_codec: Option<String>,
    pub audio_bitrate_bps: Option<u64>,
    pub audio_channels: u32,
    pub audio_tracks: u32,
    pub subtitle_tracks: u32,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Profile {
    Large,
    #[default]
    Medium,
    Small,
    Custom,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Codec {
    #[default]
    Hevc,
    H264,
    Av1,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AudioMode {
    #[default]
    Keep,
    Compress,
    Mute,
}

impl Profile {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Large => "large",
            Self::Medium => "medium",
            Self::Small => "small",
            Self::Custom => "custom",
        }
    }
}

impl Codec {
    pub const ALL: [Codec; 3] = [Codec::Hevc, Codec::H264, Codec::Av1];

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Hevc => "hevc",
            Self::H264 => "h264",
            Self::Av1 => "av1",
        }
    }

    /// Encoders for this codec, best first. The last entry runs on the processor.
    pub fn encoders(self) -> &'static [&'static str] {
        match self {
            Self::Hevc => &[
                "hevc_mediacodec",
                "hevc_nvenc",
                "hevc_qsv",
                "hevc_amf",
                "hevc_vaapi",
                "libx265",
            ],
            Self::H264 => &[
                "h264_mediacodec",
                "h264_nvenc",
                "h264_qsv",
                "h264_amf",
                "h264_vaapi",
                "libx264",
            ],
            Self::Av1 => &[
                "av1_mediacodec",
                "av1_nvenc",
                "av1_qsv",
                "av1_amf",
                "av1_vaapi",
                "libsvtav1",
                "libaom-av1",
            ],
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct JobOptions {
    pub profile: Profile,
    #[serde(default)]
    pub custom_target_mb: Option<f64>,
    pub codec: Codec,
    pub audio_mode: AudioMode,
    #[serde(default)]
    pub trim_start_sec: Option<f64>,
    #[serde(default)]
    pub trim_end_sec: Option<f64>,
    /// Shrink the picture so its short side is 1080 pixels.
    #[serde(default)]
    pub downscale_1080: bool,
    #[serde(default)]
    pub output_dir: Option<String>,
    #[serde(default)]
    pub delete_original: bool,
}

/// What this machine can encode with. Only encoders that passed a real test
/// encode are listed, because FFmpeg lists every encoder it was built with
/// whether or not the hardware is there.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct EncoderCaps {
    pub encoders: Vec<String>,
    /// Render device for VAAPI, such as `/dev/dri/renderD128`.
    pub vaapi_device: Option<String>,
    /// FFmpeg can turn HDR into ordinary colour.
    pub can_tonemap: bool,
}

impl EncoderCaps {
    pub fn has(&self, encoder: &str) -> bool {
        self.encoders.iter().any(|e| e == encoder)
    }

    pub fn pick(&self, codec: Codec) -> Option<&'static str> {
        codec.encoders().iter().copied().find(|e| self.has(e))
    }

    /// The processor encoder for a codec, used when the hardware one gives up.
    pub fn software(&self, codec: Codec) -> Option<&'static str> {
        codec.encoders().last().copied().filter(|e| self.has(e))
    }
}

pub fn is_software(encoder: &str) -> bool {
    encoder.starts_with("lib")
}
