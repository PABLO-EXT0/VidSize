//! Local adapter structs and pure planning helpers matching the shared VidSize JSON contracts.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

/// Probed media metadata shared across backend and frontend.
#[derive(Debug, Clone, Serialize, Deserialize)]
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
    pub is_10bit_hdr: bool,
    pub audio_codec: Option<String>,
    pub audio_bitrate_bps: Option<u64>,
    pub has_audio: bool,
}

/// Detected FFmpeg binaries and hardware encoder capabilities.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HardwareCaps {
    pub has_ffmpeg: bool,
    pub has_ffprobe: bool,
    pub ffmpeg_path: Option<String>,
    pub ffprobe_path: Option<String>,
    pub has_nvenc_hevc: bool,
    pub has_nvenc_h264: bool,
    pub has_nvenc_av1: bool,
    pub has_vaapi_hevc: bool,
    pub has_qsv_hevc: bool,
    pub has_amf_hevc: bool,
    pub has_mediacodec_hevc: bool,
    pub platform: String,
    pub summary: String,
}

impl Default for HardwareCaps {
    fn default() -> Self {
        Self {
            has_ffmpeg: false,
            has_ffprobe: false,
            ffmpeg_path: None,
            ffprobe_path: None,
            has_nvenc_hevc: false,
            has_nvenc_h264: false,
            has_nvenc_av1: false,
            has_vaapi_hevc: false,
            has_qsv_hevc: false,
            has_amf_hevc: false,
            has_mediacodec_hevc: false,
            platform: std::env::consts::OS.to_string(),
            summary: "FFmpeg not detected".to_string(),
        }
    }
}

/// Compression profile presets matching frontend contract.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum CompressionProfile {
    Large,
    #[default]
    Medium,
    Small,
    Custom,
}

impl CompressionProfile {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Large => "large",
            Self::Medium => "medium",
            Self::Small => "small",
            Self::Custom => "custom",
        }
    }
}

/// Output video codec selection.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum VideoCodec {
    #[default]
    Hevc,
    H264,
    Av1,
}

impl VideoCodec {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Hevc => "hevc",
            Self::H264 => "h264",
            Self::Av1 => "av1",
        }
    }
}

/// Output audio handling mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum AudioMode {
    Keep,
    #[default]
    Compress,
    Mute,
}

/// Per-job encoding options matching the shared JSON contract.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JobOptions {
    pub profile: CompressionProfile,
    #[serde(default)]
    pub custom_target_mb: Option<f64>,
    pub codec: VideoCodec,
    pub audio_mode: AudioMode,
    #[serde(default)]
    pub trim_start_sec: Option<f64>,
    #[serde(default)]
    pub trim_end_sec: Option<f64>,
    #[serde(default)]
    pub apply_smart_downscale: Option<bool>,
    #[serde(default)]
    pub output_dir: Option<String>,
    #[serde(default)]
    pub delete_original_after_verify: Option<bool>,
}

impl Default for JobOptions {
    fn default() -> Self {
        Self {
            profile: CompressionProfile::Medium,
            custom_target_mb: None,
            codec: VideoCodec::Hevc,
            audio_mode: AudioMode::Compress,
            trim_start_sec: None,
            trim_end_sec: None,
            apply_smart_downscale: Some(false),
            output_dir: None,
            delete_original_after_verify: Some(false),
        }
    }
}

/// Lifecycle state for a queued/running job.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum JobStatus {
    Queued,
    Running,
    Paused,
    Completed,
    Failed,
    Cancelled,
}

/// Detailed job plan returned by `analyze_job`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JobAnalysis {
    pub input_path: String,
    pub output_path: String,
    pub effective_duration_sec: f64,
    pub encoder: String,
    pub is_hardware_accelerated: bool,
    pub target_video_bitrate_bps: u64,
    pub target_audio_bitrate_bps: u64,
    pub target_width: u32,
    pub target_height: u32,
    pub estimated_output_bytes: u64,
    pub estimated_saved_bytes: i64,
    pub estimated_reduction_pct: f64,
    pub ffmpeg_args: Vec<String>,
    pub warnings: Vec<String>,
}

/// Full job record tracked by the runner and emitted on `job-status`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JobRecord {
    pub id: String,
    pub media: MediaInfo,
    pub options: JobOptions,
    pub analysis: JobAnalysis,
    pub output_path: String,
    pub status: JobStatus,
    pub progress_pct: f64,
    pub speed: Option<String>,
    pub eta_sec: Option<f64>,
    pub output_bytes: Option<u64>,
    pub error: Option<String>,
    pub created_at: String,
    pub started_at: Option<String>,
    pub completed_at: Option<String>,
    pub deleted_original: bool,
}

/// Progress update emitted on the `job-progress` Tauri event.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JobProgressEvent {
    pub job_id: String,
    pub percent: f64,
    pub out_time_sec: f64,
    pub total_duration_sec: f64,
    pub speed: String,
    pub size_bytes: u64,
    pub eta_sec: Option<f64>,
}

/// Before/after preview frame data URLs.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PreviewFrames {
    pub job_id: Option<String>,
    pub timestamp_sec: f64,
    pub original_data_url: String,
    pub compressed_data_url: String,
    pub original_bytes: u64,
    pub compressed_bytes: u64,
}

/// Completed job entry persisted in SQLite.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HistoryRecord {
    pub id: String,
    pub input_path: String,
    pub output_path: String,
    pub file_name: String,
    pub original_bytes: u64,
    pub compressed_bytes: u64,
    pub saved_bytes: i64,
    pub reduction_pct: f64,
    pub codec: String,
    pub profile: String,
    pub encoder: String,
    pub duration_sec: f64,
    pub elapsed_sec: f64,
    pub completed_at: String,
    pub deleted_original: bool,
}

/// Aggregated lifetime compression statistics.
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct LifetimeStats {
    pub total_saved_bytes: i64,
    pub total_original_bytes: u64,
    pub total_compressed_bytes: u64,
    pub jobs_completed: u64,
    pub avg_reduction_pct: f64,
}

/// Persisted application settings.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppSettings {
    pub output_dir: Option<String>,
    pub delete_original_after_verify: bool,
    pub concurrency: usize,
    pub default_profile: String,
    pub default_codec: String,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            output_dir: None,
            delete_original_after_verify: false,
            concurrency: 2,
            default_profile: "medium".to_string(),
            default_codec: "hevc".to_string(),
        }
    }
}

/// Result returned by `check_updates`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdateInfo {
    pub available: bool,
    pub current_version: String,
    pub latest_version: Option<String>,
    pub release_notes: Option<String>,
    pub pub_date: Option<String>,
    pub download_url: Option<String>,
    pub signature_verified: bool,
    pub sha256: Option<String>,
    pub platform_key: String,
    pub message: String,
}

/// Input payload for `enqueue_jobs`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EnqueueJobRequest {
    pub path: String,
    #[serde(default)]
    pub media: Option<MediaInfo>,
    pub options: JobOptions,
}

/// Computes trimmed or full effective duration in seconds.
pub fn effective_duration(info: &MediaInfo, opts: &JobOptions) -> f64 {
    let start = opts.trim_start_sec.unwrap_or(0.0).max(0.0);
    let end = opts
        .trim_end_sec
        .unwrap_or(info.duration_sec)
        .clamp(0.0, info.duration_sec.max(0.0));
    let span = end - start;
    if span > 0.1 {
        span
    } else {
        info.duration_sec.max(0.1)
    }
}

/// Picks the best available encoder for the requested codec and hardware caps.
pub fn choose_encoder(codec: VideoCodec, caps: &HardwareCaps) -> (&'static str, bool) {
    match codec {
        VideoCodec::Hevc => {
            if caps.has_nvenc_hevc {
                ("hevc_nvenc", true)
            } else if caps.has_vaapi_hevc {
                ("hevc_vaapi", true)
            } else if caps.has_qsv_hevc {
                ("hevc_qsv", true)
            } else if caps.has_amf_hevc {
                ("hevc_amf", true)
            } else if caps.has_mediacodec_hevc {
                ("hevc_mediacodec", true)
            } else {
                ("libx265", false)
            }
        }
        VideoCodec::H264 => {
            if caps.has_nvenc_h264 {
                ("h264_nvenc", true)
            } else {
                ("libx264", false)
            }
        }
        VideoCodec::Av1 => {
            if caps.has_nvenc_av1 {
                ("av1_nvenc", true)
            } else {
                ("libsvtav1", false)
            }
        }
    }
}

/// Computes the target output path next to source or inside `output_dir`.
pub fn build_output_path(
    input_path: &str,
    opts: &JobOptions,
    default_output_dir: Option<&str>,
) -> PathBuf {
    let input = Path::new(input_path);
    let stem = input
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("output");
    let suffix = format!("vidsize_{}_{}", opts.codec.as_str(), opts.profile.as_str());
    let file_name = format!("{stem}_{suffix}.mp4");

    let target_dir = opts
        .output_dir
        .as_deref()
        .filter(|d| !d.trim().is_empty())
        .or_else(|| default_output_dir.filter(|d| !d.trim().is_empty()));

    match target_dir {
        Some(dir) => PathBuf::from(dir).join(file_name),
        None => input
            .parent()
            .unwrap_or_else(|| Path::new("."))
            .join(file_name),
    }
}

/// Computes smart downscale target dimensions (keeping even numbers).
pub fn compute_target_dimensions(info: &MediaInfo, opts: &JobOptions) -> (u32, u32) {
    let mut w = info.width.max(2);
    let mut h = info.height.max(2);

    if opts.apply_smart_downscale.unwrap_or(false) {
        let max_dim = match opts.profile {
            CompressionProfile::Large => 3840,
            CompressionProfile::Medium => 1920,
            CompressionProfile::Small => 1280,
            CompressionProfile::Custom => 1920,
        };
        let longest = w.max(h);
        if longest > max_dim {
            let scale = max_dim as f64 / longest as f64;
            w = ((w as f64 * scale).round() as u32).max(2);
            h = ((h as f64 * scale).round() as u32).max(2);
        }
    }

    // Ensure even dimensions for YUV420 / H.264 / HEVC encoders.
    w -= w % 2;
    h -= h % 2;
    (w.max(2), h.max(2))
}

/// Computes target audio bitrate in bits/sec based on `AudioMode`.
pub fn compute_audio_bitrate(info: &MediaInfo, opts: &JobOptions) -> u64 {
    if !info.has_audio || opts.audio_mode == AudioMode::Mute {
        return 0;
    }
    match opts.audio_mode {
        AudioMode::Keep => info.audio_bitrate_bps.unwrap_or(192_000),
        AudioMode::Compress => match opts.profile {
            CompressionProfile::Large => 160_000,
            CompressionProfile::Medium => 128_000,
            CompressionProfile::Small => 96_000,
            CompressionProfile::Custom => 128_000,
        },
        AudioMode::Mute => 0,
    }
}

/// Produces a complete `JobAnalysis` including estimated output size and FFmpeg arguments.
pub fn analyze_job_plan(
    info: &MediaInfo,
    opts: &JobOptions,
    caps: &HardwareCaps,
    default_output_dir: Option<&str>,
) -> JobAnalysis {
    let duration = effective_duration(info, opts);
    let (encoder, is_hw) = choose_encoder(opts.codec, caps);
    let (target_w, target_h) = compute_target_dimensions(info, opts);
    let target_audio_bps = compute_audio_bitrate(info, opts);

    let source_bitrate = if info.bitrate_bps > 0 {
        info.bitrate_bps as f64
    } else if info.duration_sec > 0.0 {
        (info.size_bytes as f64 * 8.0) / info.duration_sec
    } else {
        4_000_000.0
    };

    let codec_efficiency = match opts.codec {
        VideoCodec::Hevc => 0.62,
        VideoCodec::H264 => 1.0,
        VideoCodec::Av1 => 0.50,
    };

    let mut warnings = Vec::new();

    let target_video_bps = match opts.profile {
        CompressionProfile::Custom => {
            if let Some(target_mb) = opts.custom_target_mb.filter(|m| *m > 0.0) {
                let total_bits = target_mb * 1024.0 * 1024.0 * 8.0;
                let total_bps = total_bits / duration.max(0.1);
                let video_bps = (total_bps - target_audio_bps as f64).max(150_000.0);
                video_bps.round() as u64
            } else {
                warnings.push("Custom target MB not set; defaulting to Medium ratio.".to_string());
                ((source_bitrate * 0.45 * codec_efficiency).max(250_000.0)).round() as u64
            }
        }
        CompressionProfile::Large => {
            ((source_bitrate * 0.70 * codec_efficiency).max(300_000.0)).round() as u64
        }
        CompressionProfile::Medium => {
            ((source_bitrate * 0.48 * codec_efficiency).max(220_000.0)).round() as u64
        }
        CompressionProfile::Small => {
            ((source_bitrate * 0.28 * codec_efficiency).max(160_000.0)).round() as u64
        }
    };

    let estimated_bytes =
        (((target_video_bps + target_audio_bps) as f64 * duration) / 8.0).round() as u64;
    let estimated_saved = info.size_bytes as i64 - estimated_bytes as i64;
    let estimated_reduction_pct = if info.size_bytes > 0 {
        ((estimated_saved as f64 / info.size_bytes as f64) * 100.0).clamp(-100.0, 99.9)
    } else {
        0.0
    };

    if info.is_10bit_hdr {
        warnings.push(
            "10-bit HDR source detected; preserving 10-bit pixel format where supported."
                .to_string(),
        );
    }
    if !is_hw {
        warnings.push(format!(
            "No hardware encoder available for {}; falling back to CPU ({encoder}).",
            opts.codec.as_str()
        ));
    }
    if estimated_saved <= 0 && opts.profile != CompressionProfile::Custom {
        warnings.push(
            "Estimated output size may be similar to or larger than the source file.".to_string(),
        );
    }

    let output_path = build_output_path(&info.path, opts, default_output_dir);
    let ffmpeg_args = build_ffmpeg_args(
        info,
        opts,
        encoder,
        target_video_bps,
        target_audio_bps,
        target_w,
        target_h,
        &output_path,
    );

    JobAnalysis {
        input_path: info.path.clone(),
        output_path: output_path.to_string_lossy().to_string(),
        effective_duration_sec: duration,
        encoder: encoder.to_string(),
        is_hardware_accelerated: is_hw,
        target_video_bitrate_bps: target_video_bps,
        target_audio_bitrate_bps: target_audio_bps,
        target_width: target_w,
        target_height: target_h,
        estimated_output_bytes: estimated_bytes,
        estimated_saved_bytes: estimated_saved,
        estimated_reduction_pct,
        ffmpeg_args,
        warnings,
    }
}

/// Builds FFmpeg CLI arguments for encoding a job.
#[allow(clippy::too_many_arguments)]
pub fn build_ffmpeg_args(
    info: &MediaInfo,
    opts: &JobOptions,
    encoder: &str,
    target_video_bps: u64,
    target_audio_bps: u64,
    target_w: u32,
    target_h: u32,
    output_path: &Path,
) -> Vec<String> {
    let mut args = vec![
        "-hide_banner".to_string(),
        "-nostats".to_string(),
        "-progress".to_string(),
        "pipe:1".to_string(),
        "-y".to_string(),
    ];

    if let Some(start) = opts.trim_start_sec.filter(|s| *s > 0.0) {
        args.push("-ss".to_string());
        args.push(format!("{start:.3}"));
    }

    args.push("-i".to_string());
    args.push(info.path.clone());

    if let Some(end) = opts.trim_end_sec {
        let start = opts.trim_start_sec.unwrap_or(0.0).max(0.0);
        if end > start && end < info.duration_sec - 0.05 {
            args.push("-t".to_string());
            args.push(format!("{:.3}", end - start));
        }
    }

    let video_kbps = (target_video_bps / 1000).max(120);
    let maxrate_kbps = ((video_kbps as f64) * 1.45).round() as u64;
    let bufsize_kbps = video_kbps * 2;

    let needs_scale = target_w != info.width || target_h != info.height;
    let mut filters: Vec<String> = Vec::new();
    if needs_scale {
        filters.push(format!("scale={target_w}:{target_h}:flags=lanczos"));
    }
    if encoder == "hevc_vaapi" {
        filters.push("format=nv12,hwupload".to_string());
    }
    if !filters.is_empty() {
        args.push("-vf".to_string());
        args.push(filters.join(","));
    }

    args.push("-c:v".to_string());
    args.push(encoder.to_string());

    match encoder {
        "hevc_nvenc" | "h264_nvenc" => {
            args.extend([
                "-preset".to_string(),
                "p5".to_string(),
                "-rc".to_string(),
                "vbr".to_string(),
                "-b:v".to_string(),
                format!("{video_kbps}k"),
                "-maxrate".to_string(),
                format!("{maxrate_kbps}k"),
                "-bufsize".to_string(),
                format!("{bufsize_kbps}k"),
            ]);
            if info.is_10bit_hdr && encoder == "hevc_nvenc" {
                args.extend(["-pix_fmt".to_string(), "p010le".to_string()]);
            }
        }
        "av1_nvenc" => {
            args.extend([
                "-preset".to_string(),
                "p5".to_string(),
                "-b:v".to_string(),
                format!("{video_kbps}k"),
                "-maxrate".to_string(),
                format!("{maxrate_kbps}k"),
                "-bufsize".to_string(),
                format!("{bufsize_kbps}k"),
            ]);
        }
        "hevc_vaapi" => {
            args.extend([
                "-b:v".to_string(),
                format!("{video_kbps}k"),
                "-maxrate".to_string(),
                format!("{maxrate_kbps}k"),
            ]);
        }
        "hevc_qsv" | "hevc_amf" | "hevc_mediacodec" => {
            args.extend([
                "-b:v".to_string(),
                format!("{video_kbps}k"),
                "-maxrate".to_string(),
                format!("{maxrate_kbps}k"),
                "-bufsize".to_string(),
                format!("{bufsize_kbps}k"),
            ]);
        }
        "libx265" => {
            args.extend([
                "-preset".to_string(),
                "medium".to_string(),
                "-b:v".to_string(),
                format!("{video_kbps}k"),
                "-maxrate".to_string(),
                format!("{maxrate_kbps}k"),
                "-bufsize".to_string(),
                format!("{bufsize_kbps}k"),
                "-tag:v".to_string(),
                "hvc1".to_string(),
            ]);
            if info.is_10bit_hdr {
                args.extend(["-pix_fmt".to_string(), "yuv420p10le".to_string()]);
            } else {
                args.extend(["-pix_fmt".to_string(), "yuv420p".to_string()]);
            }
        }
        "libsvtav1" => {
            args.extend([
                "-preset".to_string(),
                "6".to_string(),
                "-b:v".to_string(),
                format!("{video_kbps}k"),
                "-pix_fmt".to_string(),
                if info.is_10bit_hdr {
                    "yuv420p10le"
                } else {
                    "yuv420p"
                }
                .to_string(),
            ]);
        }
        _ => {
            // libx264 default
            args.extend([
                "-preset".to_string(),
                "medium".to_string(),
                "-b:v".to_string(),
                format!("{video_kbps}k"),
                "-maxrate".to_string(),
                format!("{maxrate_kbps}k"),
                "-bufsize".to_string(),
                format!("{bufsize_kbps}k"),
                "-pix_fmt".to_string(),
                "yuv420p".to_string(),
            ]);
        }
    }

    if encoder == "hevc_nvenc" {
        args.extend(["-tag:v".to_string(), "hvc1".to_string()]);
    }

    // Audio settings
    if !info.has_audio || opts.audio_mode == AudioMode::Mute {
        args.push("-an".to_string());
    } else {
        match opts.audio_mode {
            AudioMode::Keep => {
                args.extend(["-c:a".to_string(), "copy".to_string()]);
            }
            AudioMode::Compress => {
                let audio_kbps = (target_audio_bps / 1000).max(64);
                args.extend([
                    "-c:a".to_string(),
                    "aac".to_string(),
                    "-b:a".to_string(),
                    format!("{audio_kbps}k"),
                ]);
            }
            AudioMode::Mute => {
                args.push("-an".to_string());
            }
        }
    }

    args.extend(["-movflags".to_string(), "+faststart".to_string()]);
    args.push(output_path.to_string_lossy().to_string());
    args
}
