use serde::{Deserialize, Serialize};

use crate::probe::MediaInfo;
use crate::profiles::{AudioMode, CodecOverride, CompressionProfile, HardwareCaps, JobOptions};

const CONTAINER_OVERHEAD_FACTOR: f64 = 0.95;
const COMPRESSED_AUDIO_BPS: u64 = 128_000;
const MIN_SAFE_BITRATE_720P_1080P_BPS: u64 = 2_200_000;
const MIN_SAFE_BPP_MODERN: f64 = 0.04;
const MIN_SAFE_BPP_4K: f64 = 0.035;
const DOWNSCALE_4K_BPP_THRESHOLD: f64 = 0.055;
const MIN_VIDEO_BITRATE_FLOOR_BPS: u64 = 150_000;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum GuardStatus {
    ReadySafe,
    QualityRiskDownscale {
        suggested_height: u32,
        reason: String,
    },
    NotReadyAlreadyCompressed {
        reason: String,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct SmartPlan {
    pub estimated_output_bytes: u64,
    pub reduction_pct: f64,
    pub estimated_bpp: f64,
    pub target_video_bitrate_bps: u64,
    pub target_height: u32,
    pub selected_encoder: String,
    pub selected_codec: String,
    pub guard_status: GuardStatus,
    pub warnings: Vec<String>,
    pub estimated_ssim_hint: String,
}

pub fn analyze_media(
    media: &MediaInfo,
    options: &JobOptions,
    caps: &HardwareCaps,
) -> SmartPlan {
    let mut warnings = Vec::new();
    let (selected_encoder, selected_codec) = select_encoder(options.codec_override, caps);

    let effective_duration = effective_duration_sec(media, options);
    let source_ratio = if media.duration_sec > 0.0 {
        (effective_duration / media.duration_sec).clamp(0.0, 1.0)
    } else {
        1.0
    };
    let effective_source_bytes = ((media.size_bytes as f64) * source_ratio).round() as u64;

    let source_audio_bps = if media.has_audio {
        media.audio_bitrate_bps.unwrap_or(COMPRESSED_AUDIO_BPS)
    } else {
        0
    };
    let target_audio_bps = match (media.has_audio, options.audio_mode) {
        (false, _) | (_, AudioMode::Mute) => 0,
        (true, AudioMode::Keep) => source_audio_bps,
        (true, AudioMode::Compress) => source_audio_bps.min(COMPRESSED_AUDIO_BPS),
    };

    let source_video_bps = if media.bitrate_bps > source_audio_bps {
        media.bitrate_bps - source_audio_bps
    } else {
        media.bitrate_bps
    };

    let fps = if media.fps > 0.0 { media.fps } else { 30.0 };
    let source_bpp = compute_bpp(source_video_bps, media.width, media.height, fps);

    let codec_factor = match (media.video_codec.as_str(), selected_codec) {
        ("h264" | "avc", "hevc") => 0.78,
        ("h264" | "avc", "av1") => 0.62,
        ("hevc" | "h265", "av1") => 0.78,
        ("hevc" | "h265", "h264") => 1.18,
        ("av1", "hevc") => 1.20,
        ("av1", "h264") => 1.35,
        _ => 1.0,
    };

    let target_video_bitrate_bps = match options.profile {
        CompressionProfile::Large => ((source_video_bps as f64) * 0.72 * codec_factor)
            .round()
            .max(MIN_VIDEO_BITRATE_FLOOR_BPS as f64) as u64,
        CompressionProfile::Medium => ((source_video_bps as f64) * 0.48 * codec_factor)
            .round()
            .max(MIN_VIDEO_BITRATE_FLOOR_BPS as f64) as u64,
        CompressionProfile::Small => ((source_video_bps as f64) * 0.28 * codec_factor)
            .round()
            .max(MIN_VIDEO_BITRATE_FLOOR_BPS as f64) as u64,
        CompressionProfile::CustomTargetMb { target_mb } => {
            if effective_duration <= 0.0 {
                warnings.push("Unknown media duration; falling back to source bitrate.".to_string());
                source_video_bps.max(MIN_VIDEO_BITRATE_FLOOR_BPS)
            } else {
                let target_total_bits = (target_mb as f64) * 1024.0 * 1024.0 * 8.0 * CONTAINER_OVERHEAD_FACTOR;
                let total_bps = (target_total_bits / effective_duration).round() as u64;
                if total_bps <= target_audio_bps {
                    warnings.push(format!(
                        "Target size ({target_mb} MB) is very tight for audio bitrate; consider muting or compressing audio."
                    ));
                }
                let video_bps = total_bps.saturating_sub(target_audio_bps);
                if video_bps < 250_000 {
                    warnings.push(format!(
                        "Target size ({target_mb} MB) results in very low video bitrate ({} kbps).",
                        video_bps / 1000
                    ));
                }
                video_bps.max(MIN_VIDEO_BITRATE_FLOOR_BPS)
            }
        }
    };

    let bpp_at_source = compute_bpp(target_video_bitrate_bps, media.width, media.height, fps);

    // Smart Quality Guard checks
    let is_modern_codec = matches!(
        media.video_codec.as_str(),
        "h264" | "avc" | "hevc" | "h265" | "av1" | "vp9"
    );

    let already_compressed_reason = if is_modern_codec {
        if media.height > 1080 {
            if source_bpp > 0.0 && source_bpp < MIN_SAFE_BPP_4K {
                Some(format!(
                    "Source {} ({:.1} Mbps, {:.3} bpp) is already heavily compressed for {}p.",
                    media.video_codec.to_uppercase(),
                    (source_video_bps as f64) / 1_000_000.0,
                    source_bpp,
                    media.height
                ))
            } else {
                None
            }
        } else if (source_video_bps > 0 && source_video_bps < MIN_SAFE_BITRATE_720P_1080P_BPS)
            || (source_bpp > 0.0 && source_bpp < MIN_SAFE_BPP_MODERN)
        {
            Some(format!(
                "Source {} ({:.2} Mbps, {:.3} bpp) is already below the safe re-encode threshold.",
                media.video_codec.to_uppercase(),
                (source_video_bps as f64) / 1_000_000.0,
                source_bpp
            ))
        } else {
            None
        }
    } else {
        None
    };

    let mut target_height = media.height;
    let guard_status = if let Some(reason) = already_compressed_reason {
        warnings.push("Re-encoding may reduce quality with minimal size savings.".to_string());
        GuardStatus::NotReadyAlreadyCompressed { reason }
    } else if media.height > 1080
        && (matches!(options.profile, CompressionProfile::Small)
            || (bpp_at_source > 0.0 && bpp_at_source < DOWNSCALE_4K_BPP_THRESHOLD))
    {
        let reason = format!(
            "Target bitrate ({:.2} Mbps, {:.3} bpp) at {}p risks blocking and banding; downscaling to 1080p preserves sharpness.",
            (target_video_bitrate_bps as f64) / 1_000_000.0,
            bpp_at_source,
            media.height
        );
        if options.allow_downscale {
            target_height = 1080;
        } else {
            warnings.push(
                "Downscale was disabled; keeping native resolution may cause compression artifacts."
                    .to_string(),
            );
        }
        GuardStatus::QualityRiskDownscale {
            suggested_height: 1080,
            reason,
        }
    } else {
        GuardStatus::ReadySafe
    };

    let target_width = if target_height < media.height && media.height > 0 {
        let scaled = ((media.width as f64) * (target_height as f64) / (media.height as f64)).round() as u32;
        if scaled % 2 == 0 { scaled } else { scaled + 1 }
    } else {
        media.width
    };

    let estimated_bpp = compute_bpp(target_video_bitrate_bps, target_width, target_height, fps);

    let estimated_output_bytes = if effective_duration > 0.0 {
        let total_bps = target_video_bitrate_bps.saturating_add(target_audio_bps);
        let raw_bytes = (total_bps as f64) * effective_duration / 8.0 / CONTAINER_OVERHEAD_FACTOR;
        raw_bytes.round() as u64
    } else {
        effective_source_bytes
    };

    let reduction_pct = if effective_source_bytes > 0 {
        let delta = effective_source_bytes as f64 - estimated_output_bytes as f64;
        (delta / effective_source_bytes as f64) * 100.0
    } else {
        0.0
    };

    if media.is_10bit_hdr {
        if options.preserve_10bit && selected_encoder == "libx264" {
            warnings.push(
                "H.264 CPU encoding drops HDR efficiency; HEVC or AV1 is recommended for 10-bit HDR sources."
                    .to_string(),
            );
        } else if options.preserve_10bit {
            warnings.push("10-bit HDR pixel format will be preserved.".to_string());
        }
    }

    if is_software_encoder(selected_encoder) && media.height >= 2160 {
        warnings.push(format!(
            "Using software encoder ({selected_encoder}) for 4K video; encoding may be slow."
        ));
    }

    let estimated_ssim_hint = ssim_hint(estimated_bpp, selected_codec);

    SmartPlan {
        estimated_output_bytes,
        reduction_pct,
        estimated_bpp,
        target_video_bitrate_bps,
        target_height,
        selected_encoder: selected_encoder.to_string(),
        selected_codec: selected_codec.to_string(),
        guard_status,
        warnings,
        estimated_ssim_hint,
    }
}

pub fn select_encoder(codec_override: CodecOverride, caps: &HardwareCaps) -> (&'static str, &'static str) {
    match codec_override {
        CodecOverride::AutoHevc => {
            if caps.has_nvenc_hevc {
                ("hevc_nvenc", "hevc")
            } else if caps.has_qsv_hevc {
                ("hevc_qsv", "hevc")
            } else if caps.has_amf_hevc {
                ("hevc_amf", "hevc")
            } else if caps.has_vaapi_hevc {
                ("hevc_vaapi", "hevc")
            } else if caps.has_mediacodec_hevc {
                ("hevc_mediacodec", "hevc")
            } else {
                ("libx265", "hevc")
            }
        }
        CodecOverride::H264 => {
            if caps.has_nvenc_h264 {
                ("h264_nvenc", "h264")
            } else {
                ("libx264", "h264")
            }
        }
        CodecOverride::Av1 => {
            if caps.has_nvenc_av1 {
                ("av1_nvenc", "av1")
            } else {
                ("libsvtav1", "av1")
            }
        }
    }
}

fn is_software_encoder(encoder: &str) -> bool {
    matches!(encoder, "libx265" | "libx264" | "libsvtav1")
}

fn compute_bpp(video_bps: u64, width: u32, height: u32, fps: f64) -> f64 {
    let pixels_per_sec = (width as f64) * (height as f64) * fps;
    if pixels_per_sec <= 0.0 {
        0.0
    } else {
        (video_bps as f64) / pixels_per_sec
    }
}

fn effective_duration_sec(media: &MediaInfo, options: &JobOptions) -> f64 {
    if let Some(trim) = options.trim {
        if trim.duration_sec().is_some() {
            let start = trim.start_sec.max(0.0);
            let end = if media.duration_sec > 0.0 {
                trim.end_sec.min(media.duration_sec)
            } else {
                trim.end_sec
            };
            if end > start {
                return end - start;
            }
        }
    }
    media.duration_sec
}

fn ssim_hint(bpp: f64, codec: &str) -> String {
    let efficiency = match codec {
        "av1" => 1.35,
        "hevc" => 1.2,
        _ => 1.0,
    };
    let effective_bpp = bpp * efficiency;
    if effective_bpp >= 0.18 {
        "~0.98 (Near-lossless)".to_string()
    } else if effective_bpp >= 0.11 {
        "~0.96 (High quality)".to_string()
    } else if effective_bpp >= 0.07 {
        "~0.93 (Good)".to_string()
    } else if effective_bpp >= 0.045 {
        "~0.88 (Noticeable softness)".to_string()
    } else {
        "<0.85 (High artifact risk)".to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::profiles::TrimRange;

    fn sample_1080p_h264() -> MediaInfo {
        MediaInfo {
            path: "/videos/sample.mp4".to_string(),
            file_name: "sample.mp4".to_string(),
            duration_sec: 60.0,
            size_bytes: 90_000_000,
            width: 1920,
            height: 1080,
            fps: 30.0,
            bitrate_bps: 12_000_000,
            video_codec: "h264".to_string(),
            pix_fmt: "yuv420p".to_string(),
            is_10bit_hdr: false,
            audio_codec: Some("aac".to_string()),
            audio_bitrate_bps: Some(192_000),
            has_audio: true,
        }
    }

    fn sample_4k_h264() -> MediaInfo {
        MediaInfo {
            path: "/videos/4k.mov".to_string(),
            file_name: "4k.mov".to_string(),
            duration_sec: 60.0,
            size_bytes: 300_000_000,
            width: 3840,
            height: 2160,
            fps: 30.0,
            bitrate_bps: 40_000_000,
            video_codec: "h264".to_string(),
            pix_fmt: "yuv420p10le".to_string(),
            is_10bit_hdr: true,
            audio_codec: Some("aac".to_string()),
            audio_bitrate_bps: Some(192_000),
            has_audio: true,
        }
    }

    #[test]
    fn profiles_produce_monotonic_sizes() {
        let media = sample_1080p_h264();
        let caps = HardwareCaps::default();

        let large = analyze_media(
            &media,
            &JobOptions {
                profile: CompressionProfile::Large,
                ..Default::default()
            },
            &caps,
        );
        let medium = analyze_media(
            &media,
            &JobOptions {
                profile: CompressionProfile::Medium,
                ..Default::default()
            },
            &caps,
        );
        let small = analyze_media(
            &media,
            &JobOptions {
                profile: CompressionProfile::Small,
                ..Default::default()
            },
            &caps,
        );

        assert!(large.estimated_output_bytes > medium.estimated_output_bytes);
        assert!(medium.estimated_output_bytes > small.estimated_output_bytes);
        assert!(large.reduction_pct > 0.0);
        assert!(small.reduction_pct > medium.reduction_pct);
        assert_eq!(large.guard_status, GuardStatus::ReadySafe);
    }

    #[test]
    fn skips_already_compressed_source() {
        let mut media = sample_1080p_h264();
        media.bitrate_bps = 1_800_000;
        media.size_bytes = 13_500_000;

        let plan = analyze_media(&media, &JobOptions::default(), &HardwareCaps::default());
        assert!(matches!(
            plan.guard_status,
            GuardStatus::NotReadyAlreadyCompressed { .. }
        ));
    }

    #[test]
    fn skips_low_bpp_1080p_hevc() {
        let mut media = sample_1080p_h264();
        media.video_codec = "hevc".to_string();
        media.fps = 60.0;
        media.bitrate_bps = 3_500_000; // bpp ≈ 0.027 < 0.04

        let plan = analyze_media(&media, &JobOptions::default(), &HardwareCaps::default());
        assert!(matches!(
            plan.guard_status,
            GuardStatus::NotReadyAlreadyCompressed { .. }
        ));
    }

    #[test]
    fn recommends_4k_to_1080p_downscale_for_small_profile() {
        let media = sample_4k_h264();
        let options = JobOptions {
            profile: CompressionProfile::Small,
            allow_downscale: true,
            ..Default::default()
        };

        let plan = analyze_media(&media, &options, &HardwareCaps::default());
        assert!(matches!(
            plan.guard_status,
            GuardStatus::QualityRiskDownscale {
                suggested_height: 1080,
                ..
            }
        ));
        assert_eq!(plan.target_height, 1080);
        assert!(plan.estimated_bpp > 0.05);
    }

    #[test]
    fn custom_target_mb_computes_accurate_video_bitrate() {
        let media = sample_1080p_h264();
        let options = JobOptions {
            profile: CompressionProfile::CustomTargetMb { target_mb: 15 },
            audio_mode: AudioMode::Compress,
            ..Default::default()
        };

        let plan = analyze_media(&media, &options, &HardwareCaps::default());
        // 15 MiB * 8 * 0.95 / 60s ≈ 1.99 Mbps total - 128 kbps audio ≈ 1.86 Mbps video
        assert!(plan.target_video_bitrate_bps > 1_750_000);
        assert!(plan.target_video_bitrate_bps < 1_950_000);
        assert!(plan.estimated_output_bytes <= 16 * 1024 * 1024);
    }

    #[test]
    fn encoder_selection_prefers_hardware_and_falls_back_to_cpu() {
        let nvenc = HardwareCaps {
            has_nvenc_h264: true,
            has_nvenc_hevc: true,
            has_nvenc_av1: true,
            ..Default::default()
        };
        assert_eq!(select_encoder(CodecOverride::AutoHevc, &nvenc), ("hevc_nvenc", "hevc"));
        assert_eq!(select_encoder(CodecOverride::H264, &nvenc), ("h264_nvenc", "h264"));
        assert_eq!(select_encoder(CodecOverride::Av1, &nvenc), ("av1_nvenc", "av1"));

        let vaapi = HardwareCaps {
            has_vaapi_hevc: true,
            ..Default::default()
        };
        assert_eq!(select_encoder(CodecOverride::AutoHevc, &vaapi), ("hevc_vaapi", "hevc"));

        let cpu = HardwareCaps::default();
        assert_eq!(select_encoder(CodecOverride::AutoHevc, &cpu), ("libx265", "hevc"));
        assert_eq!(select_encoder(CodecOverride::H264, &cpu), ("libx264", "h264"));
        assert_eq!(select_encoder(CodecOverride::Av1, &cpu), ("libsvtav1", "av1"));
    }

    #[test]
    fn trim_range_scales_estimated_output_bytes() {
        let media = sample_1080p_h264();
        let full = analyze_media(&media, &JobOptions::default(), &HardwareCaps::default());
        let trimmed = analyze_media(
            &media,
            &JobOptions {
                trim: Some(TrimRange {
                    start_sec: 10.0,
                    end_sec: 40.0,
                }),
                ..Default::default()
            },
            &HardwareCaps::default(),
        );
        let ratio = (trimmed.estimated_output_bytes as f64) / (full.estimated_output_bytes as f64);
        assert!((ratio - 0.5).abs() < 0.05);
    }
}
