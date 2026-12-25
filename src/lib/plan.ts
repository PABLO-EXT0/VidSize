// The same sums as crates/vidsize-core/src/plan.rs, so the press can answer
// while you drag. Both are checked against fixtures/plan_cases.json.
import type { AudioMode, Codec, EncoderCaps, JobOptions, MediaInfo, Note, Plan, Profile } from "../types/vidsize";

export const MB = 1024 * 1024;
const TARGET_SHARE = 0.985;
const MIN_VIDEO_BPS = 100_000;
const STEREO_AUDIO_BPS = 128_000;
const MONO_AUDIO_BPS = 80_000;
const HEAVY_SOUND = 1.25;
const ASSUMED_AUDIO_BPS = 192_000;
export const MIN_TRIM_SEC = 0.5;

const ENCODERS: Record<Codec, string[]> = {
  hevc: ["hevc_mediacodec", "hevc_nvenc", "hevc_qsv", "hevc_amf", "hevc_vaapi", "libx265"],
  h264: ["h264_mediacodec", "h264_nvenc", "h264_qsv", "h264_amf", "h264_vaapi", "libx264"],
  av1: ["av1_mediacodec", "av1_nvenc", "av1_qsv", "av1_amf", "av1_vaapi", "libsvtav1", "libaom-av1"],
};
const RATIO: Record<Profile, number> = { large: 0.52, medium: 0.34, small: 0.2, custom: 0.34 };
const FLOOR: Record<Codec, number> = { hevc: 0.038, h264: 0.055, av1: 0.028 };

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export const pickEncoder = (codec: Codec, caps: EncoderCaps): string | null =>
  ENCODERS[codec].find((e) => caps.encoders.includes(e)) ?? null;

function keptRange(media: MediaInfo, o: JobOptions): [start: number, duration: number, trimmed: boolean] {
  const total = Math.max(0, media.duration_sec);
  const start = clamp(o.trim_start_sec ?? 0, 0, total);
  const end = clamp(o.trim_end_sec ?? total, 0, total);
  const trimmed = start > 0.05 || end < total - 0.05;
  return trimmed && end - start >= MIN_TRIM_SEC ? [start, end - start, true] : [0, Math.max(total, 0.1), false];
}

function targetSize(media: MediaInfo, down: boolean): [number, number] {
  const w = Math.max(2, media.width);
  const h = Math.max(2, media.height);
  const short = Math.min(w, h);
  if (!down || short <= 1080) return [w - (w % 2), h - (h % 2)];
  const even = (v: number) => Math.round((v * 1080) / short / 2) * 2;
  return [even(w), even(h)];
}

const canCopyAudio = (codec: string | null) =>
  codec !== null && ["aac", "mp3", "ac3", "eac3", "alac", "opus"].includes(codec);

const sourceAudioBps = (media: MediaInfo) => (media.has_audio ? media.audio_bitrate_bps || ASSUMED_AUDIO_BPS : 0);

function copiesAudio(media: MediaInfo, mode: AudioMode): boolean {
  const target = media.audio_channels === 1 ? MONO_AUDIO_BPS : STEREO_AUDIO_BPS;
  const heavy = media.audio_channels <= 2 && (media.audio_bitrate_bps ?? 0) > target * HEAVY_SOUND;
  return canCopyAudio(media.audio_codec) && (mode === "keep" || (mode === "compress" && !heavy));
}

function audioBps(media: MediaInfo, mode: AudioMode): number {
  if (!media.has_audio || mode === "mute") return 0;
  const source = sourceAudioBps(media);
  if (copiesAudio(media, mode)) return source;
  const target = media.audio_channels === 1 ? MONO_AUDIO_BPS : STEREO_AUDIO_BPS;
  return Math.min(source, mode === "compress" ? target : ASSUMED_AUDIO_BPS);
}

function detailRate(width: number, height: number, rate: number): number {
  const fps = rate > 0 ? rate : 30;
  return width * height * (fps > 30 ? 30 * (fps / 30) ** 0.6 : fps);
}

export function plan(media: MediaInfo, o: JobOptions, caps: EncoderCaps): Plan {
  const [start, duration, trimmed] = keptRange(media, o);
  const source = media.size_bytes * (trimmed ? duration / media.duration_sec : 1);
  const sourceTotalBps = media.duration_sec > 0 ? (media.size_bytes * 8) / media.duration_sec : media.bitrate_bps;
  const sourceVideoBps = Math.max(sourceTotalBps - sourceAudioBps(media), sourceTotalBps * 0.25, 1);

  const big = Math.min(media.width, media.height) > 1080;
  const down = o.downscale_1080 && big;
  const [width, height] = targetSize(media, down);
  const audio = audioBps(media, o.audio_mode);
  const bytes = (video: number) => ((video + audio) * duration) / 8;

  const preset = (profile: Profile) => {
    const base = RATIO[profile];
    const ratio = o.codec === "av1" ? base * 0.78 : o.codec === "h264" ? Math.min(base * 1.24, 0.86) : base;
    return Math.max(sourceVideoBps * ratio * (down ? 0.56 : 1), Math.min(MIN_VIDEO_BPS, sourceVideoBps));
  };
  const exact = o.profile === "custom" && (o.custom_target_mb ?? 0) > 0 ? (o.custom_target_mb as number) * MB : null;
  const video =
    exact === null ? preset(o.profile) : Math.max((exact * 8 * TARGET_SHARE) / duration - audio, MIN_VIDEO_BPS);
  const output = exact === null ? bytes(video) : Math.max(exact, bytes(video));

  const minBpp = big && !down ? Math.max(FLOOR[o.codec], 0.055) : FLOOR[o.codec];
  const floorVideo = minBpp * detailRate(width, height, media.fps);
  const floor = bytes(floorVideo);
  const quality = video / floorVideo;
  const guard =
    floor >= source * 0.7 ? "leave" : quality >= 0.999 ? "safe" : big && !down ? "downscale" : "tight";

  const encoder = pickEncoder(o.codec, caps);
  const isHardware = encoder !== null && !encoder.startsWith("lib");
  const notes: Note[] = [];
  if (encoder === null) notes.push("no_encoder");
  else if (!isHardware) notes.push("processor_only");
  if (media.is_hdr) {
    notes.push(o.codec !== "h264" ? "hdr_kept" : caps.can_tonemap ? "hdr_to_sdr" : "hdr_looks_flat");
  }
  if (media.has_audio && o.audio_mode === "keep" && !canCopyAudio(media.audio_codec)) notes.push("audio_converted");
  if (media.audio_tracks > 1 && o.audio_mode !== "mute") notes.push("extra_audio_dropped");
  if (media.subtitle_tracks > 0) notes.push("subtitles_dropped");

  return {
    guard,
    notes,
    encoder,
    is_hardware: isHardware,
    start_sec: start,
    duration_sec: duration,
    is_trimmed: trimmed,
    target_width: width,
    target_height: height,
    can_downscale: big,
    video_bps: Math.round(video),
    audio_bps: Math.round(audio),
    source_bytes: Math.round(source),
    output_bytes: Math.round(output),
    reduction_pct: source > 0 ? (1 - output / source) * 100 : 0,
    floor_bytes: Math.round(floor),
    large_bytes: Math.round(bytes(preset("large"))),
    medium_bytes: Math.round(bytes(preset("medium"))),
    small_bytes: Math.round(bytes(preset("small"))),
    quality,
  };
}
