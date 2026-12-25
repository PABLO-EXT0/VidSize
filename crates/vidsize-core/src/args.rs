//! The FFmpeg command lines. Each pass is a full argument list; the runner adds nothing.

use crate::plan::{can_copy_audio, Plan};
use crate::types::{is_software, AudioMode, Codec, EncoderCaps, JobOptions, MediaInfo, Profile};

/// Turns HDR into ordinary colour for H.264, which has no HDR that players agree on.
/// HDR is always BT.2020, and saying so lets files that left it out be read.
pub const TONEMAP: &str = "setparams=color_primaries=bt2020:colorspace=bt2020nc,zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv";
/// Statistics file for two-pass encodes, relative to the working directory the
/// runner sets. A relative name avoids `C:` breaking x265's option list.
pub const PASS_LOG: &str = "vidsize-pass";

/// An exact MB target gets a measuring pass first when the processor does the work.
pub fn needs_two_passes(options: &JobOptions, encoder: &str) -> bool {
    options.profile == Profile::Custom && matches!(encoder, "libx264" | "libx265")
}

/// Builds the passes that turn `media` into `output`.
///
/// `video_bps` is separate from the plan so a second try can aim lower when the
/// first one lands above an exact MB target.
pub fn build_passes(
    media: &MediaInfo,
    options: &JobOptions,
    plan: &Plan,
    caps: &EncoderCaps,
    encoder: &str,
    video_bps: u64,
    output: &str,
) -> Vec<Vec<String>> {
    let two = needs_two_passes(options, encoder);
    let input = input_args(media, plan, caps, encoder);
    let video = video_args(media, options, plan, caps, encoder, video_bps);
    let mut passes = Vec::new();

    if two {
        let mut first = input.clone();
        first.extend(video.clone());
        first.extend(pass_args(encoder, 1));
        push(&mut first, &["-an", "-f", "null", "-"]);
        passes.push(first);
    }

    let mut last = input;
    last.extend(video);
    if two {
        last.extend(pass_args(encoder, 2));
    } else if encoder == "libx265" {
        push(&mut last, &["-x265-params", "log-level=error"]);
    }
    last.extend(audio_args(media, options, plan));
    push(
        &mut last,
        &[
            "-map_metadata",
            "0",
            "-movflags",
            "+faststart",
            "-f",
            "mp4",
            output,
        ],
    );
    passes.push(last);
    passes
}

fn push(args: &mut Vec<String>, more: &[&str]) {
    args.extend(more.iter().map(|s| s.to_string()));
}

fn input_args(media: &MediaInfo, plan: &Plan, caps: &EncoderCaps, encoder: &str) -> Vec<String> {
    let mut args = Vec::new();
    push(
        &mut args,
        &[
            "-hide_banner",
            "-nostdin",
            "-loglevel",
            "error",
            "-nostats",
            "-progress",
            "pipe:1",
            "-y",
        ],
    );
    if encoder.ends_with("_vaapi") {
        push(
            &mut args,
            &[
                "-vaapi_device",
                caps.vaapi_device
                    .as_deref()
                    .unwrap_or("/dev/dri/renderD128"),
            ],
        );
    }
    if plan.is_trimmed {
        push(
            &mut args,
            &[
                "-ss",
                &format!("{:.3}", plan.start_sec),
                "-t",
                &format!("{:.3}", plan.duration_sec),
            ],
        );
    }
    push(
        &mut args,
        &[
            "-i",
            &media.path,
            "-map",
            &format!("0:{}", media.video_stream),
        ],
    );
    args
}

fn video_args(
    media: &MediaInfo,
    options: &JobOptions,
    plan: &Plan,
    caps: &EncoderCaps,
    encoder: &str,
    video_bps: u64,
) -> Vec<String> {
    let mut args = Vec::new();
    let ten_bit = (media.is_10bit || media.is_hdr) && options.codec != Codec::H264;

    let mut filters = Vec::new();
    if media.is_interlaced {
        filters.push("bwdif=deint=interlaced".to_string());
    }
    if media.is_hdr && options.codec == Codec::H264 && caps.can_tonemap {
        filters.push(TONEMAP.to_string());
    }
    if (plan.target_width, plan.target_height) != (media.width, media.height) {
        filters.push(format!(
            "scale={}:{}:flags=lanczos,setsar=1",
            plan.target_width, plan.target_height
        ));
    }
    let hardware_surface = !is_software(encoder);
    let format = match (ten_bit, hardware_surface) {
        (true, true) => "p010le",
        (true, false) => "yuv420p10le",
        (false, true) => "nv12",
        (false, false) => "yuv420p",
    };
    filters.push(format!("format={format}"));
    if encoder.ends_with("_vaapi") {
        filters.push("hwupload".to_string());
    }
    push(&mut args, &["-vf", &filters.join(","), "-c:v", encoder]);

    let rate = format!("{video_bps}");
    let peak = format!("{}", video_bps * 3 / 2);
    let buffer = format!("{}", video_bps * 2);
    push(&mut args, &["-b:v", &rate]);
    match encoder {
        "libsvtav1" => push(&mut args, &["-preset", "7"]),
        "libx264" | "libx265" => {
            push(
                &mut args,
                &["-preset", "medium", "-maxrate", &peak, "-bufsize", &buffer],
            );
        }
        e if e.ends_with("_nvenc") => push(
            &mut args,
            &[
                "-preset",
                "p5",
                "-tune",
                "hq",
                "-rc",
                "vbr",
                "-multipass",
                "fullres",
                "-maxrate",
                &peak,
                "-bufsize",
                &buffer,
            ],
        ),
        e if e.ends_with("_amf") => {
            push(
                &mut args,
                &[
                    "-quality", "quality", "-rc", "vbr_peak", "-maxrate", &peak, "-bufsize",
                    &buffer,
                ],
            );
        }
        _ => push(&mut args, &["-maxrate", &peak, "-bufsize", &buffer]),
    }
    if options.codec == Codec::Hevc {
        // Apple players only open H.265 with this tag.
        push(&mut args, &["-tag:v", "hvc1"]);
    }
    args
}

fn pass_args(encoder: &str, pass: u8) -> Vec<String> {
    let mut args = Vec::new();
    if encoder == "libx265" {
        push(
            &mut args,
            &[
                "-x265-params",
                &format!("log-level=error:pass={pass}:stats={PASS_LOG}.x265"),
            ],
        );
    } else {
        push(
            &mut args,
            &["-pass", &pass.to_string(), "-passlogfile", PASS_LOG],
        );
    }
    args
}

fn audio_args(media: &MediaInfo, options: &JobOptions, plan: &Plan) -> Vec<String> {
    let mut args = Vec::new();
    if !media.has_audio || options.audio_mode == AudioMode::Mute {
        push(&mut args, &["-an"]);
        return args;
    }
    push(&mut args, &["-map", "0:a:0"]);
    if options.audio_mode == AudioMode::Keep && can_copy_audio(media.audio_codec.as_deref()) {
        push(&mut args, &["-c:a", "copy"]);
    } else {
        push(
            &mut args,
            &[
                "-c:a",
                "aac",
                "-b:a",
                &plan.audio_bps.max(32_000).to_string(),
            ],
        );
        if media.audio_channels > 2 {
            push(&mut args, &["-ac", "2"]);
        }
    }
    args
}

/// File name for the finished video; the runner adds a number if it is taken.
pub fn output_file_name(media: &MediaInfo, options: &JobOptions) -> String {
    let stem = match media.file_name.rsplit_once('.') {
        Some((stem, _)) if !stem.is_empty() => stem,
        _ if media.file_name.is_empty() => "video",
        _ => &media.file_name,
    };
    // Most file systems stop at 255 bytes, and the ending still has to fit.
    let mut cut = stem.len().min(200);
    while !stem.is_char_boundary(cut) {
        cut -= 1;
    }
    let stem = &stem[..cut];
    format!("{stem}_vidsize_{}.mp4", options.profile.as_str())
}
