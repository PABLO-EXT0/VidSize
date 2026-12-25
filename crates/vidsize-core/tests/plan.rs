use serde::{Deserialize, Serialize};
use vidsize_core::*;

const CPU: &[&str] = &["libx265", "libx264", "libsvtav1"];

fn caps(list: &[&str]) -> EncoderCaps {
    EncoderCaps { encoders: list.iter().map(|s| s.to_string()).collect(), can_tonemap: true, ..Default::default() }
}

fn clip(width: u32, height: u32, fps: f64, mbps: f64) -> MediaInfo {
    MediaInfo {
        path: "/v/clip.mov".into(),
        file_name: "clip.mov".into(),
        duration_sec: 60.0,
        size_bytes: (mbps * 1e6 * 60.0 / 8.0) as u64,
        width,
        height,
        fps,
        bitrate_bps: (mbps * 1e6) as u64,
        video_codec: "h264".into(),
        pix_fmt: "yuv420p".into(),
        has_audio: true,
        audio_codec: Some("aac".into()),
        audio_bitrate_bps: Some(192_000),
        audio_channels: 2,
        audio_tracks: 1,
        ..Default::default()
    }
}

fn opts(profile: Profile) -> JobOptions {
    JobOptions { profile, ..Default::default() }
}

fn exact(mb: f64) -> JobOptions {
    JobOptions { custom_target_mb: Some(mb), ..opts(Profile::Custom) }
}

fn joined(media: &MediaInfo, options: &JobOptions, caps: &EncoderCaps) -> Vec<String> {
    let p = plan(media, options, caps);
    let encoder = p.encoder.clone().unwrap();
    build_passes(media, options, &p, caps, &encoder, p.video_bps, "/out/x.mp4").iter().map(|a| a.join(" ")).collect()
}

#[test]
fn sizes_go_down_from_large_to_small() {
    let p = plan(&clip(1920, 1080, 30.0, 14.0), &opts(Profile::Medium), &caps(CPU));
    assert!(p.source_bytes > p.large_bytes && p.large_bytes > p.medium_bytes && p.medium_bytes > p.small_bytes);
    assert_eq!(p.output_bytes, p.medium_bytes);
    assert_eq!(p.guard, Guard::Safe);
}

#[test]
fn small_4k_is_told_to_shrink_and_then_is_safe() {
    let media = clip(3840, 2160, 30.0, 45.0);
    assert_eq!(plan(&media, &opts(Profile::Small), &caps(CPU)).guard, Guard::Downscale);
    let p = plan(&media, &JobOptions { downscale_1080: true, ..opts(Profile::Small) }, &caps(CPU));
    assert_eq!((p.guard, p.target_width, p.target_height), (Guard::Safe, 1920, 1080));
}

#[test]
fn upright_1080p_is_not_treated_as_4k() {
    let p = plan(&clip(1080, 1920, 30.0, 14.0), &opts(Profile::Medium), &caps(CPU));
    assert!(!p.can_downscale);
    let p = plan(&clip(2160, 3840, 30.0, 45.0), &JobOptions { downscale_1080: true, ..opts(Profile::Medium) }, &caps(CPU));
    assert_eq!((p.target_width, p.target_height), (1080, 1920));
}

#[test]
fn already_squeezed_video_is_left_alone() {
    assert_eq!(plan(&clip(1920, 1080, 30.0, 1.8), &opts(Profile::Medium), &caps(CPU)).guard, Guard::Leave);
}

#[test]
fn exact_size_is_the_promise_and_the_bitrate_leaves_room_for_it() {
    let media = clip(1920, 1080, 30.0, 14.0);
    let p = plan(&media, &exact(25.0), &caps(CPU));
    assert_eq!(p.output_bytes, 25 * 1024 * 1024);
    assert!((p.video_bps + p.audio_bps) as f64 * 60.0 / 8.0 < p.output_bytes as f64 * 0.99);
    assert_eq!(plan(&media, &exact(3.0), &caps(CPU)).guard, Guard::Tight);
}

#[test]
fn trimming_scales_the_original_and_odd_ranges_are_ignored() {
    let media = clip(1920, 1080, 30.0, 14.0);
    let with = |a, b| JobOptions { trim_start_sec: Some(a), trim_end_sec: Some(b), ..opts(Profile::Medium) };
    let p = plan(&media, &with(15.0, 45.0), &caps(CPU));
    assert!(p.is_trimmed && (p.duration_sec - 30.0).abs() < 1e-9);
    assert!((p.source_bytes as f64 / media.size_bytes as f64 - 0.5).abs() < 0.001);
    assert!(!plan(&media, &with(40.0, 10.0), &caps(CPU)).is_trimmed);
    assert!(!plan(&media, &with(0.0, 60.0), &caps(CPU)).is_trimmed);
    let args = &joined(&media, &with(15.0, 45.0), &caps(CPU))[0];
    assert!(args.contains("-ss 15.000 -t 30.000 -i /v/clip.mov"), "{args}");
}

#[test]
fn hardware_wins_only_when_it_was_proven_to_work() {
    let media = clip(1920, 1080, 30.0, 14.0);
    let hw = plan(&media, &opts(Profile::Medium), &caps(&["libx265", "hevc_nvenc"]));
    assert_eq!((hw.encoder.as_deref(), hw.is_hardware), (Some("hevc_nvenc"), true));
    let cpu = plan(&media, &opts(Profile::Medium), &caps(CPU));
    assert_eq!((cpu.encoder.as_deref(), cpu.is_hardware), (Some("libx265"), false));
    let none = plan(&media, &opts(Profile::Medium), &caps(&[]));
    assert!(none.encoder.is_none() && none.notes.contains(&Note::NoEncoder));
}

#[test]
fn sound_mp4_cannot_hold_is_converted_instead_of_copied() {
    let mut media = clip(1920, 1080, 30.0, 14.0);
    assert!(joined(&media, &opts(Profile::Medium), &caps(CPU))[0].contains("-map 0:a:0 -c:a copy"));
    media.audio_codec = Some("pcm_s16le".into());
    media.audio_bitrate_bps = Some(1_536_000);
    media.audio_channels = 6;
    assert!(joined(&media, &opts(Profile::Medium), &caps(CPU))[0].contains("-c:a aac -b:a 192000 -ac 2"));
    assert!(plan(&media, &opts(Profile::Medium), &caps(CPU)).notes.contains(&Note::AudioConverted));
    let mute = JobOptions { audio_mode: AudioMode::Mute, ..opts(Profile::Medium) };
    let args = &joined(&media, &mute, &caps(CPU))[0];
    assert!(args.contains(" -an ") && !args.contains("0:a:0"));
}

#[test]
fn hdr_stays_10_bit_except_in_h264() {
    let media = MediaInfo { is_hdr: true, is_10bit: true, pix_fmt: "yuv420p10le".into(), ..clip(1920, 1080, 30.0, 20.0) };
    assert!(joined(&media, &opts(Profile::Medium), &caps(CPU))[0].contains("format=yuv420p10le"));
    assert!(joined(&media, &opts(Profile::Medium), &caps(&["hevc_nvenc"]))[0].contains("format=p010le"));
    let h264 = JobOptions { codec: Codec::H264, ..opts(Profile::Medium) };
    let args = &joined(&media, &h264, &caps(CPU))[0];
    assert!(args.contains("tonemap=hable") && args.contains("format=yuv420p "));
}

#[test]
fn exact_size_on_the_processor_uses_two_passes() {
    let media = clip(1920, 1080, 30.0, 14.0);
    let passes = joined(&media, &exact(25.0), &caps(CPU));
    assert_eq!(passes.len(), 2);
    assert!(passes[0].ends_with("-an -f null -") && passes[0].contains("pass=1"));
    assert!(passes[1].contains("pass=2") && passes[1].ends_with("/out/x.mp4"));
    assert_eq!(joined(&media, &exact(25.0), &caps(&["hevc_nvenc"])).len(), 1);
}

#[test]
fn only_av1_on_nvidia_skips_the_extra_pass_and_never_for_an_exact_size() {
    let media = clip(1920, 1080, 30.0, 14.0);
    let caps = caps(&["av1_nvenc", "hevc_nvenc", "h264_nvenc"]);
    let args = |options: JobOptions| joined(&media, &options, &caps)[0].clone();
    let fast = "-preset p4 -tune hq -rc vbr -multipass disabled";
    let careful = "-preset p5 -tune hq -rc vbr -multipass fullres";
    let av1 = |profile| JobOptions { codec: Codec::Av1, ..opts(profile) };
    for profile in [Profile::Large, Profile::Medium, Profile::Small] {
        assert!(args(av1(profile)).contains(fast));
    }
    assert!(args(JobOptions { codec: Codec::Av1, ..exact(25.0) }).contains(careful));
    for codec in [Codec::Hevc, Codec::H264] {
        assert!(args(JobOptions { codec, ..opts(Profile::Medium) }).contains(careful));
    }
}

#[test]
fn output_names_keep_dots_in_the_original_name() {
    let mut media = clip(1920, 1080, 30.0, 14.0);
    media.file_name = "trip.day 1.MOV".into();
    assert_eq!(output_file_name(&media, &opts(Profile::Small)), "trip.day 1_vidsize_small.mp4");
}

/// The same cases run against `src/lib/plan.ts`, so the interface can never
/// promise a size the app does not aim for. After changing the sums on purpose,
/// run `UPDATE_FIXTURES=1 cargo test -p vidsize-core`.
#[derive(Serialize, Deserialize)]
struct Case {
    media: MediaInfo,
    options: JobOptions,
    caps: EncoderCaps,
    plan: Plan,
}

fn cases() -> Vec<Case> {
    let mut list = Vec::new();
    let hdr = MediaInfo { is_hdr: true, is_10bit: true, ..clip(3840, 2160, 59.94, 60.0) };
    let odd = MediaInfo {
        audio_codec: Some("pcm_s16le".into()),
        audio_bitrate_bps: None,
        audio_tracks: 2,
        subtitle_tracks: 1,
        fps: 0.0,
        ..clip(1279, 719, 30.0, 9.0)
    };
    let silent = MediaInfo { has_audio: false, audio_codec: None, audio_bitrate_bps: None, ..clip(1080, 1920, 30.0, 14.0) };
    let media = [
        clip(1920, 1080, 30.0, 14.0), clip(3840, 2160, 30.0, 45.0), clip(2160, 3840, 60.0, 70.0),
        clip(1280, 720, 30.0, 1.75), clip(2704, 1520, 59.94, 48.0), hdr, odd, silent,
    ];
    for (i, m) in media.iter().enumerate() {
        for profile in [Profile::Large, Profile::Medium, Profile::Small, Profile::Custom] {
            for codec in Codec::ALL {
                let n = list.len();
                let options = JobOptions {
                    profile,
                    codec,
                    custom_target_mb: (profile == Profile::Custom).then_some([4.0, 25.0, 90.5][n % 3]),
                    audio_mode: [AudioMode::Keep, AudioMode::Compress, AudioMode::Mute][(n / 3) % 3],
                    downscale_1080: n % 2 == 1,
                    trim_start_sec: (n % 4 == 2).then_some(12.5),
                    trim_end_sec: (n % 5 == 2).then_some(48.0),
                    ..Default::default()
                };
                let caps = caps(match i % 3 { 0 => CPU, 1 => &["hevc_nvenc", "av1_nvenc", "libx264"], _ => &[] });
                let plan = plan(m, &options, &caps);
                list.push(Case { media: m.clone(), options, caps, plan });
            }
        }
    }
    list
}

#[test]
fn interface_and_encoder_agree() {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/fixtures/plan_cases.json");
    let now = serde_json::to_string_pretty(&cases()).unwrap() + "\n";
    if std::env::var_os("UPDATE_FIXTURES").is_some() {
        std::fs::write(path, &now).unwrap();
    }
    let saved: Vec<Case> = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    let fresh = cases();
    assert_eq!(saved.len(), fresh.len());
    for (i, (a, b)) in saved.iter().zip(&fresh).enumerate() {
        assert_eq!((a.plan.output_bytes, a.plan.floor_bytes, a.plan.guard), (b.plan.output_bytes, b.plan.floor_bytes, b.plan.guard), "case {i}");
    }
}

#[test]
fn only_heavy_mono_or_stereo_sound_is_made_lighter() {
    use vidsize_core::plan::copies_audio;
    let mut media = clip(1280, 720, 30.0, 8.0);
    media.has_audio = true;
    media.audio_codec = Some("aac".into());
    for (channels, bps, copied) in [
        (2, Some(320_000), false),
        (2, Some(160_000), true),
        (2, None, true),
        (1, Some(128_000), false),
        (1, Some(96_000), true),
        (6, Some(640_000), true),
    ] {
        media.audio_channels = channels;
        media.audio_bitrate_bps = bps;
        assert_eq!(copies_audio(&media, AudioMode::Compress), copied, "{channels} at {bps:?}");
        assert!(copies_audio(&media, AudioMode::Keep));
    }
}
