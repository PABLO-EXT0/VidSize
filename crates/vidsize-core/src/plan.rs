use serde::{Deserialize, Serialize};

use crate::types::{is_software, AudioMode, Codec, EncoderCaps, JobOptions, MediaInfo, Profile};

pub const MB: f64 = 1024.0 * 1024.0;
/// Share of an exact-MB target left for the picture and sound; the rest is container overhead.
const TARGET_SHARE: f64 = 0.985;
const MIN_VIDEO_BPS: f64 = 100_000.0;
/// Light enough to save room, and high enough that AAC is hard to tell from the original.
const STEREO_AUDIO_BPS: f64 = 128_000.0;
const MONO_AUDIO_BPS: f64 = 80_000.0;
/// Sound is only encoded again when it is this much over the target.
const HEAVY_SOUND: f64 = 1.25;
const ASSUMED_AUDIO_BPS: f64 = 192_000.0;
/// A trim shorter than this is treated as no trim.
pub const MIN_TRIM_SEC: f64 = 0.5;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Guard {
    /// The picture keeps enough detail.
    Safe,
    /// Too small for this resolution, but fine at 1080p.
    Downscale,
    /// Too small for this clip at any setting offered.
    Tight,
    /// The source is already squeezed; pressing it saves little and costs quality.
    Leave,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Note {
    HdrKept,
    HdrToSdr,
    HdrLooksFlat,
    ProcessorOnly,
    NoEncoder,
    AudioConverted,
    ExtraAudioDropped,
    SubtitlesDropped,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Plan {
    pub guard: Guard,
    pub notes: Vec<Note>,
    pub encoder: Option<String>,
    pub is_hardware: bool,
    pub start_sec: f64,
    pub duration_sec: f64,
    pub is_trimmed: bool,
    pub target_width: u32,
    pub target_height: u32,
    /// The picture is above 1080p, so shrinking it is on offer.
    pub can_downscale: bool,
    pub video_bps: u64,
    pub audio_bps: u64,
    /// Size of the kept part of the original.
    pub source_bytes: u64,
    pub output_bytes: u64,
    pub reduction_pct: f64,
    /// Smallest size that still looks right with these options.
    pub floor_bytes: u64,
    pub large_bytes: u64,
    pub medium_bytes: u64,
    pub small_bytes: u64,
    /// How much detail is left compared with the safe limit. Below 1 is risky.
    pub quality: f64,
}

/// Start and length of the part to keep.
pub fn kept_range(media: &MediaInfo, options: &JobOptions) -> (f64, f64, bool) {
    let total = media.duration_sec.max(0.0);
    let start = options.trim_start_sec.unwrap_or(0.0).clamp(0.0, total);
    let end = options.trim_end_sec.unwrap_or(total).clamp(0.0, total);
    let trimmed = start > 0.05 || end < total - 0.05;
    if !trimmed || end - start < MIN_TRIM_SEC {
        (0.0, total.max(0.1), false)
    } else {
        (start, end - start, true)
    }
}

pub fn target_size(media: &MediaInfo, down: bool) -> (u32, u32) {
    let (w, h) = (media.width.max(2), media.height.max(2));
    let short = w.min(h);
    if !down || short <= 1080 {
        return (w - w % 2, h - h % 2);
    }
    let even = |v: u32| ((v as f64 * 1080.0 / short as f64 / 2.0).round() as u32) * 2;
    (even(w), even(h))
}

/// Containers other than MP4 can hold sound that MP4 players will not play.
pub fn can_copy_audio(codec: Option<&str>) -> bool {
    matches!(codec, Some("aac" | "mp3" | "ac3" | "eac3" | "alac" | "opus"))
}

fn audio_target(media: &MediaInfo) -> f64 {
    if media.audio_channels == 1 {
        MONO_AUDIO_BPS
    } else {
        STEREO_AUDIO_BPS
    }
}

/// Whether the sound goes into the new file untouched. "Smaller" only encodes
/// mono or stereo sound that is known to be heavy; surround is left as it is.
pub fn copies_audio(media: &MediaInfo, mode: AudioMode) -> bool {
    let heavy = media.audio_channels <= 2
        && media.audio_bitrate_bps.is_some_and(|b| b as f64 > audio_target(media) * HEAVY_SOUND);
    can_copy_audio(media.audio_codec.as_deref()) && (mode == AudioMode::Keep || (mode == AudioMode::Compress && !heavy))
}

pub fn audio_bps(media: &MediaInfo, mode: AudioMode) -> f64 {
    if !media.has_audio {
        return 0.0;
    }
    let source = source_audio_bps(media);
    match mode {
        AudioMode::Mute => 0.0,
        _ if copies_audio(media, mode) => source,
        AudioMode::Compress => source.min(audio_target(media)),
        AudioMode::Keep => source.min(ASSUMED_AUDIO_BPS),
    }
}

fn source_audio_bps(media: &MediaInfo) -> f64 {
    if !media.has_audio {
        return 0.0;
    }
    media.audio_bitrate_bps.filter(|b| *b > 0).map_or(ASSUMED_AUDIO_BPS, |b| b as f64)
}

fn min_bits_per_pixel(codec: Codec, above_1080: bool) -> f64 {
    let floor: f64 = match codec {
        Codec::Hevc => 0.038,
        Codec::H264 => 0.055,
        Codec::Av1 => 0.028,
    };
    if above_1080 { floor.max(0.055) } else { floor }
}

/// Extra frames look like their neighbours, so 60 fps needs about half as much
/// again as 30 fps, not twice as much.
fn detail_rate(width: u32, height: u32, fps: f64) -> f64 {
    let fps = if fps > 0.0 { fps } else { 30.0 };
    let counted = if fps > 30.0 { 30.0 * (fps / 30.0).powf(0.6) } else { fps };
    width as f64 * height as f64 * counted
}

pub fn plan(media: &MediaInfo, options: &JobOptions, caps: &EncoderCaps) -> Plan {
    let (start, duration, trimmed) = kept_range(media, options);
    let share = if trimmed { duration / media.duration_sec } else { 1.0 };
    let source_bytes = media.size_bytes as f64 * share;
    let source_total_bps = if media.duration_sec > 0.0 {
        media.size_bytes as f64 * 8.0 / media.duration_sec
    } else {
        media.bitrate_bps as f64
    };
    let source_video_bps = (source_total_bps - source_audio_bps(media)).max(source_total_bps * 0.25).max(1.0);

    let big = media.width.min(media.height) > 1080;
    let down = options.downscale_1080 && big;
    let (width, height) = target_size(media, down);
    let audio = audio_bps(media, options.audio_mode);
    let bytes = |video: f64| (video + audio) * duration / 8.0;

    let preset = |profile: Profile| {
        let base = match profile {
            Profile::Large => 0.52,
            Profile::Small => 0.2,
            Profile::Medium | Profile::Custom => 0.34,
        };
        let ratio = match options.codec {
            Codec::Av1 => base * 0.78,
            Codec::H264 => (base * 1.24_f64).min(0.86),
            Codec::Hevc => base,
        };
        let smaller_picture = if down { 0.56 } else { 1.0 };
        (source_video_bps * ratio * smaller_picture).max(MIN_VIDEO_BPS.min(source_video_bps))
    };
    let exact = options.custom_target_mb.filter(|mb| options.profile == Profile::Custom && *mb > 0.0);
    let video = match exact {
        Some(mb) => (mb * MB * 8.0 * TARGET_SHARE / duration - audio).max(MIN_VIDEO_BPS),
        None => preset(options.profile),
    };
    let output_bytes = match exact {
        Some(mb) => (mb * MB).max(bytes(video)),
        None => bytes(video),
    };

    let floor_video = min_bits_per_pixel(options.codec, big && !down) * detail_rate(width, height, media.fps);
    let floor_bytes = bytes(floor_video);
    let quality = video / floor_video;

    let guard = if floor_bytes >= source_bytes * 0.7 {
        Guard::Leave
    } else if quality >= 0.999 {
        Guard::Safe
    } else if big && !down {
        Guard::Downscale
    } else {
        Guard::Tight
    };

    let encoder = caps.pick(options.codec);
    let mut notes = Vec::new();
    match encoder {
        None => notes.push(Note::NoEncoder),
        Some(e) if is_software(e) => notes.push(Note::ProcessorOnly),
        _ => {}
    }
    if media.is_hdr {
        notes.push(match options.codec {
            Codec::H264 if caps.can_tonemap => Note::HdrToSdr,
            Codec::H264 => Note::HdrLooksFlat,
            _ => Note::HdrKept,
        });
    }
    if media.has_audio && options.audio_mode == AudioMode::Keep && !can_copy_audio(media.audio_codec.as_deref()) {
        notes.push(Note::AudioConverted);
    }
    if media.audio_tracks > 1 && options.audio_mode != AudioMode::Mute {
        notes.push(Note::ExtraAudioDropped);
    }
    if media.subtitle_tracks > 0 {
        notes.push(Note::SubtitlesDropped);
    }

    Plan {
        guard,
        notes,
        encoder: encoder.map(str::to_string),
        is_hardware: encoder.is_some_and(|e| !is_software(e)),
        start_sec: start,
        duration_sec: duration,
        is_trimmed: trimmed,
        target_width: width,
        target_height: height,
        can_downscale: big,
        video_bps: video.round() as u64,
        audio_bps: audio.round() as u64,
        source_bytes: source_bytes.round() as u64,
        output_bytes: output_bytes.round() as u64,
        reduction_pct: if source_bytes > 0.0 { (1.0 - output_bytes / source_bytes) * 100.0 } else { 0.0 },
        floor_bytes: floor_bytes.round() as u64,
        large_bytes: bytes(preset(Profile::Large)).round() as u64,
        medium_bytes: bytes(preset(Profile::Medium)).round() as u64,
        small_bytes: bytes(preset(Profile::Small)).round() as u64,
        quality,
    }
}
