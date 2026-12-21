use serde::{Deserialize, Serialize};

use crate::guard::SmartPlan;
use crate::probe::MediaInfo;
use crate::profiles::{AudioMode, CompressionProfile, JobOptions};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct FfmpegCommandPlan {
    pub output_path: String,
    pub passes: Vec<Vec<String>>,
    pub is_two_pass: bool,
    pub estimated_bitrate_bps: u64,
}

/// Builds a non-destructive output path: `<stem>_vidsize_<profile>.mp4`.
pub fn build_output_path(
    input: &str,
    output_dir: Option<&str>,
    profile: &CompressionProfile,
) -> String {
    let sep = if input.contains('\\') && !input.contains('/') {
        '\\'
    } else {
        '/'
    };

    let (dir, file_name) = match input.rfind(['/', '\\']) {
        Some(idx) => (&input[..idx], &input[idx + 1..]),
        None => ("", input),
    };

    let stem = match file_name.rfind('.') {
        Some(idx) if idx > 0 => &file_name[..idx],
        _ => file_name,
    };

    let out_name = format!("{stem}_vidsize_{}.mp4", profile.slug());

    let target_dir = output_dir
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.trim_end_matches(['/', '\\']))
        .unwrap_or(dir);

    if target_dir.is_empty() {
        out_name
    } else {
        format!("{target_dir}{sep}{out_name}")
    }
}

/// Builds FFmpeg CLI arguments for either single-pass CRF/CQ or 2-pass VBR (`CustomTargetMb`).
pub fn build_ffmpeg_args(
    media: &MediaInfo,
    options: &JobOptions,
    plan: &SmartPlan,
    passlog_prefix: Option<&str>,
) -> FfmpegCommandPlan {
    let output_path = build_output_path(&media.path, options.output_dir.as_deref(), &options.profile);
    let is_two_pass = matches!(options.profile, CompressionProfile::CustomTargetMb { .. });
    let bitrate_kbps = (plan.target_video_bitrate_bps / 1000).max(150);

    let mut common_head = vec![
        "-progress".to_string(),
        "pipe:1".to_string(),
        "-nostats".to_string(),
        "-y".to_string(),
    ];

    if let Some(trim) = options.trim {
        if trim.duration_sec().is_some() {
            common_head.push("-ss".to_string());
            common_head.push(format!("{:.3}", trim.start_sec.max(0.0)));
            let end = if media.duration_sec > 0.0 {
                trim.end_sec.min(media.duration_sec)
            } else {
                trim.end_sec
            };
            common_head.push("-to".to_string());
            common_head.push(format!("{:.3}", end));
        }
    }

    common_head.push("-i".to_string());
    common_head.push(media.path.clone());

    let mut video_args = vec!["-c:v".to_string(), plan.selected_encoder.clone()];

    if plan.target_height > 0 && plan.target_height < media.height {
        video_args.push("-vf".to_string());
        video_args.push(format!("scale=-2:{}", plan.target_height));
    }

    if media.is_10bit_hdr && options.preserve_10bit {
        if let Some(pix_fmt) = ten_bit_pix_fmt(&plan.selected_encoder) {
            video_args.push("-pix_fmt".to_string());
            video_args.push(pix_fmt.to_string());
        }
    }

    let passes = if is_two_pass {
        let passlog = passlog_prefix.unwrap_or("vidsize_2pass").to_string();

        let mut pass1 = common_head.clone();
        pass1.extend(video_args.clone());
        pass1.extend([
            "-b:v".to_string(),
            format!("{bitrate_kbps}k"),
            "-pass".to_string(),
            "1".to_string(),
            "-passlogfile".to_string(),
            passlog.clone(),
            "-an".to_string(),
            "-f".to_string(),
            "null".to_string(),
            "-".to_string(),
        ]);

        let mut pass2 = common_head;
        pass2.extend(video_args);
        pass2.extend([
            "-b:v".to_string(),
            format!("{bitrate_kbps}k"),
            "-pass".to_string(),
            "2".to_string(),
            "-passlogfile".to_string(),
            passlog,
        ]);
        push_audio_args(&mut pass2, media, options.audio_mode);
        pass2.extend(["-movflags".to_string(), "+faststart".to_string(), output_path.clone()]);

        vec![pass1, pass2]
    } else {
        let mut single = common_head;
        single.extend(video_args);
        push_quality_args(&mut single, &plan.selected_encoder, &options.profile, bitrate_kbps);
        push_audio_args(&mut single, media, options.audio_mode);
        single.extend(["-movflags".to_string(), "+faststart".to_string(), output_path.clone()]);
        vec![single]
    };

    FfmpegCommandPlan {
        output_path,
        passes,
        is_two_pass,
        estimated_bitrate_bps: plan.target_video_bitrate_bps,
    }
}

fn ten_bit_pix_fmt(encoder: &str) -> Option<&'static str> {
    match encoder {
        "libx265" | "libsvtav1" => Some("yuv420p10le"),
        "hevc_nvenc" | "av1_nvenc" | "hevc_vaapi" | "hevc_qsv" | "hevc_amf" => Some("p010le"),
        _ => None,
    }
}

fn push_quality_args(
    args: &mut Vec<String>,
    encoder: &str,
    profile: &CompressionProfile,
    bitrate_kbps: u64,
) {
    let tier = match profile {
        CompressionProfile::Large => 0,
        CompressionProfile::Medium => 1,
        CompressionProfile::Small => 2,
        CompressionProfile::CustomTargetMb { .. } => 1,
    };

    match encoder {
        "libx265" => {
            let crf = [20, 24, 28][tier];
            args.extend([
                "-preset".to_string(),
                "medium".to_string(),
                "-crf".to_string(),
                crf.to_string(),
            ]);
        }
        "libx264" => {
            let crf = [19, 23, 27][tier];
            args.extend([
                "-preset".to_string(),
                "medium".to_string(),
                "-crf".to_string(),
                crf.to_string(),
            ]);
        }
        "libsvtav1" => {
            let crf = [26, 32, 38][tier];
            args.extend([
                "-preset".to_string(),
                "6".to_string(),
                "-crf".to_string(),
                crf.to_string(),
            ]);
        }
        "hevc_nvenc" | "h264_nvenc" | "av1_nvenc" => {
            let cq = [21, 26, 31][tier];
            args.extend([
                "-preset".to_string(),
                "p5".to_string(),
                "-rc".to_string(),
                "vbr".to_string(),
                "-cq".to_string(),
                cq.to_string(),
            ]);
        }
        "hevc_vaapi" => {
            let qp = [21, 26, 31][tier];
            args.extend(["-qp".to_string(), qp.to_string()]);
        }
        "hevc_qsv" => {
            let q = [21, 26, 31][tier];
            args.extend(["-global_quality".to_string(), q.to_string()]);
        }
        "hevc_amf" => {
            let qp = [21, 26, 31][tier];
            args.extend([
                "-rc".to_string(),
                "cqp".to_string(),
                "-qp_i".to_string(),
                qp.to_string(),
                "-qp_p".to_string(),
                qp.to_string(),
            ]);
        }
        _ => {
            args.extend(["-b:v".to_string(), format!("{bitrate_kbps}k")]);
        }
    }
}

fn push_audio_args(args: &mut Vec<String>, media: &MediaInfo, mode: AudioMode) {
    if !media.has_audio || mode == AudioMode::Mute {
        args.push("-an".to_string());
        return;
    }
    match mode {
        AudioMode::Keep => {
            args.extend(["-c:a".to_string(), "copy".to_string()]);
        }
        AudioMode::Compress => {
            args.extend([
                "-c:a".to_string(),
                "aac".to_string(),
                "-b:a".to_string(),
                "128k".to_string(),
            ]);
        }
        AudioMode::Mute => args.push("-an".to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::guard::analyze_media;
    use crate::profiles::{CodecOverride, HardwareCaps, TrimRange};

    fn sample_media() -> MediaInfo {
        MediaInfo {
            path: "/home/user/videos/vacation.mov".to_string(),
            file_name: "vacation.mov".to_string(),
            duration_sec: 120.0,
            size_bytes: 600_000_000,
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
    fn build_output_path_is_non_destructive() {
        assert_eq!(
            build_output_path("/a/b/clip.mov", None, &CompressionProfile::Medium),
            "/a/b/clip_vidsize_medium.mp4"
        );
        assert_eq!(
            build_output_path(
                "/a/b/clip.mov",
                Some("/out/dir/"),
                &CompressionProfile::CustomTargetMb { target_mb: 25 }
            ),
            "/out/dir/clip_vidsize_25mb.mp4"
        );
        assert_eq!(
            build_output_path("clip.mkv", None, &CompressionProfile::Small),
            "clip_vidsize_small.mp4"
        );
    }

    #[test]
    fn builds_single_pass_crf_with_downscale_trim_and_10bit() {
        let media = sample_media();
        let options = JobOptions {
            profile: CompressionProfile::Small,
            codec_override: CodecOverride::AutoHevc,
            audio_mode: AudioMode::Compress,
            trim: Some(TrimRange {
                start_sec: 5.5,
                end_sec: 45.0,
            }),
            allow_downscale: true,
            preserve_10bit: true,
            output_dir: Some("/tmp/out".to_string()),
        };
        let plan = analyze_media(&media, &options, &HardwareCaps::default());
        let cmd = build_ffmpeg_args(&media, &options, &plan, None);

        assert!(!cmd.is_two_pass);
        assert_eq!(cmd.passes.len(), 1);
        assert_eq!(cmd.output_path, "/tmp/out/vacation_vidsize_small.mp4");

        let args = &cmd.passes[0];
        assert!(args.windows(2).any(|w| w == ["-progress", "pipe:1"]));
        assert!(args.contains(&"-nostats".to_string()));
        assert!(args.contains(&"-y".to_string()));
        assert!(args.windows(2).any(|w| w == ["-ss", "5.500"]));
        assert!(args.windows(2).any(|w| w == ["-to", "45.000"]));
        assert!(args.windows(2).any(|w| w == ["-vf", "scale=-2:1080"]));
        assert!(args.windows(2).any(|w| w == ["-pix_fmt", "yuv420p10le"]));
        assert!(args.windows(2).any(|w| w == ["-crf", "28"]));
        assert!(args.windows(2).any(|w| w == ["-c:a", "aac"]));
        assert!(args.windows(2).any(|w| w == ["-b:a", "128k"]));
    }

    #[test]
    fn builds_two_pass_vbr_for_custom_target_mb() {
        let media = sample_media();
        let options = JobOptions {
            profile: CompressionProfile::CustomTargetMb { target_mb: 25 },
            audio_mode: AudioMode::Mute,
            ..Default::default()
        };
        let plan = analyze_media(&media, &options, &HardwareCaps::default());
        let cmd = build_ffmpeg_args(&media, &options, &plan, Some("/tmp/passlog"));

        assert!(cmd.is_two_pass);
        assert_eq!(cmd.passes.len(), 2);

        let p1 = &cmd.passes[0];
        assert!(p1.windows(2).any(|w| w == ["-pass", "1"]));
        assert!(p1.windows(2).any(|w| w == ["-passlogfile", "/tmp/passlog"]));
        assert!(p1.windows(2).any(|w| w == ["-f", "null"]));
        assert!(p1.contains(&"-an".to_string()));

        let p2 = &cmd.passes[1];
        assert!(p2.windows(2).any(|w| w == ["-pass", "2"]));
        assert!(p2.windows(2).any(|w| w == ["-passlogfile", "/tmp/passlog"]));
        assert!(p2.contains(&"-an".to_string()));
        assert_eq!(p2.last().map(String::as_str), Some(cmd.output_path.as_str()));
    }
}
