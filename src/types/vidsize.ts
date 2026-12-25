// Shapes shared with the Rust side: src-tauri/src/models.rs and crates/vidsize-core/src.
// src-tauri/tests/contract.rs and src/__tests__/contract.test.ts keep them in step.

export type Profile = "large" | "medium" | "small" | "custom";
export type Codec = "hevc" | "h264" | "av1";
export type AudioMode = "keep" | "compress" | "mute";

export interface MediaInfo {
  path: string;
  file_name: string;
  duration_sec: number;
  size_bytes: number;
  /** As displayed: an upright phone video is taller than it is wide. */
  width: number;
  height: number;
  fps: number;
  bitrate_bps: number;
  video_codec: string;
  pix_fmt: string;
  is_10bit: boolean;
  is_hdr: boolean;
  is_interlaced: boolean;
  video_stream: number;
  has_audio: boolean;
  audio_codec: string | null;
  audio_bitrate_bps: number | null;
  audio_channels: number;
  audio_tracks: number;
  subtitle_tracks: number;
}

export interface JobOptions {
  profile: Profile;
  custom_target_mb: number | null;
  codec: Codec;
  audio_mode: AudioMode;
  trim_start_sec: number | null;
  trim_end_sec: number | null;
  downscale_1080: boolean;
  output_dir: string | null;
  delete_original: boolean;
}

export interface EncoderCaps {
  /** Encoders that passed a real test on this machine. */
  encoders: string[];
  vaapi_device: string | null;
  can_tonemap: boolean;
}

export interface HardwareCaps extends EncoderCaps {
  ffmpeg_path: string | null;
  ffprobe_path: string | null;
  platform: string;
  can_pause: boolean;
}

export type Guard = "safe" | "downscale" | "tight" | "leave";
export type Note =
  | "hdr_kept"
  | "hdr_to_sdr"
  | "hdr_looks_flat"
  | "processor_only"
  | "no_encoder"
  | "audio_converted"
  | "extra_audio_dropped"
  | "subtitles_dropped";

export interface Plan {
  guard: Guard;
  notes: Note[];
  encoder: string | null;
  is_hardware: boolean;
  start_sec: number;
  duration_sec: number;
  is_trimmed: boolean;
  target_width: number;
  target_height: number;
  can_downscale: boolean;
  video_bps: number;
  audio_bps: number;
  /** Size of the kept part of the original. */
  source_bytes: number;
  output_bytes: number;
  reduction_pct: number;
  /** Smallest size that still looks right with these options. */
  floor_bytes: number;
  large_bytes: number;
  medium_bytes: number;
  small_bytes: number;
  /** Detail left compared with the safe limit. Below 1 is risky. */
  quality: number;
}

export type JobStatus = "queued" | "compressing" | "paused" | "success" | "failed" | "cancelled";

export interface JobStatusEvent {
  job_id: string;
  status: JobStatus;
  output_path: string | null;
  output_size_bytes: number | null;
  encoder: string | null;
  error_message: string | null;
  note: string | null;
  deleted_original: boolean;
}

export interface JobProgressEvent {
  job_id: string;
  progress_pct: number;
  speed: number | null;
  eta_sec: number | null;
}

export interface EnqueueRequest {
  id: string;
  media: MediaInfo;
  options: JobOptions;
}

export interface ProbeResult {
  path: string;
  media: MediaInfo | null;
  error: string | null;
}

/** A short run of stills to play in a loop, as data URLs. */
export interface Footage {
  fps: number;
  frames: string[];
}

export interface PreviewClips {
  fps: number;
  before: string[];
  after: string[];
  sound_before: string | null;
  sound_after: string | null;
}

export interface HistoryRecord {
  id: string;
  input_path: string;
  output_path: string;
  file_name: string;
  original_size_bytes: number;
  compressed_size_bytes: number;
  saved_bytes: number;
  reduction_pct: number;
  codec: Codec;
  profile: Profile;
  encoder: string;
  width: number;
  height: number;
  duration_sec: number;
  elapsed_sec: number;
  completed_at: string;
  deleted_original: boolean;
}

export interface LifetimeStats {
  total_saved_bytes: number;
  total_original_bytes: number;
  total_compressed_bytes: number;
  jobs_completed: number;
  avg_reduction_pct: number;
}

export interface AppSettings {
  /** null saves next to the original. */
  output_dir: string | null;
  delete_original_after_verify: boolean;
  concurrency: number;
  default_profile: Profile;
  default_codec: Codec;
  /** New videos in here, and in folders inside it, are picked up by themselves. */
  watch_folder: string | null;
}

export interface FolderFile {
  path: string;
  size: number;
  /** Milliseconds since 1970. */
  modified?: number;
}

export interface FolderScan {
  ready: FolderFile[];
  /** Videos that look as if they are still arriving. */
  waiting: number;
}

export interface UpdateInfo {
  current_version: string;
  latest_version: string;
  update_available: boolean;
  release_notes: string;
  published_at: string | null;
  can_install: boolean;
  download_page: string;
}
