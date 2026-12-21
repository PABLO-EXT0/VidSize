export interface MediaInfo {
  path: string;
  file_name: string;
  duration_sec: number;
  size_bytes: number;
  width: number;
  height: number;
  fps: number;
  bitrate_bps: number;
  video_codec: string;
  pix_fmt: string;
  is_10bit_hdr: boolean;
  audio_codec: string;
  audio_bitrate_bps: number;
  has_audio: boolean;
}

export interface HardwareCaps {
  has_ffmpeg: boolean;
  has_ffprobe: boolean;
  ffmpeg_path: string;
  ffprobe_path: string;
  has_nvenc_hevc: boolean;
  has_nvenc_h264: boolean;
  has_nvenc_av1: boolean;
  has_vaapi_hevc: boolean;
  has_qsv_hevc: boolean;
  has_amf_hevc: boolean;
  has_mediacodec_hevc: boolean;
  platform: string;
  summary: string;
}

export type CompressionProfile = "large" | "medium" | "small" | "custom";
export type CodecOverride = "hevc" | "h264" | "av1";
export type AudioMode = "keep" | "compress" | "mute";

export interface JobOptions {
  profile: CompressionProfile;
  custom_target_mb?: number;
  codec: CodecOverride;
  audio_mode: AudioMode;
  trim_start_sec?: number;
  trim_end_sec?: number;
  apply_smart_downscale?: boolean;
  output_dir?: string;
  delete_original_after_verify?: boolean;
}

export type GuardStatusKind =
  | "ready_safe"
  | "quality_risk_downscale"
  | "not_ready_already_compressed";

export interface SmartPlan {
  guard_status: GuardStatusKind;
  headline: string;
  reason: string;
  suggested_height?: number;
  suggested_profile?: CompressionProfile;
  suggested_codec?: CodecOverride;
  target_height: number;
  target_width: number;
  effective_duration_sec: number;
  estimated_output_bytes: number;
  reduction_pct: number;
  target_video_bitrate_bps: number;
  estimated_bpp: number;
  selected_encoder: string;
  selected_codec: CodecOverride;
  estimated_ssim_hint: string;
  warnings: string[];
  preserve_10bit: boolean;
}

export type JobStatus =
  | "ready"
  | "queued"
  | "compressing"
  | "paused"
  | "success"
  | "failed"
  | "cancelled"
  | "not_ready";

export interface PreviewFrames {
  before_data_url?: string;
  after_data_url?: string;
  before_label?: string;
  after_label?: string;
  generated_at?: number;
}

export interface QueueJob {
  id: string;
  media: MediaInfo;
  options: JobOptions;
  plan: SmartPlan;
  status: JobStatus;
  progress_pct: number;
  speed_label?: string;
  eta_sec?: number;
  output_path?: string;
  output_size_bytes?: number;
  error_message?: string;
  preview?: PreviewFrames;
  added_at: number;
}

export interface HistoryEntry {
  id: string;
  file_name: string;
  input_path: string;
  output_path: string;
  original_size_bytes: number;
  compressed_size_bytes: number;
  saved_bytes: number;
  reduction_pct: number;
  profile: CompressionProfile;
  codec: CodecOverride;
  encoder: string;
  resolution_label: string;
  duration_sec: number;
  completed_at: string;
  deleted_original: boolean;
}

export interface AppStats {
  total_saved_bytes: number;
  jobs_completed: number;
  avg_reduction_pct: number;
  total_original_bytes: number;
  total_compressed_bytes: number;
}

export interface AppSettings {
  output_dir: string;
  delete_original_after_verify: boolean;
  concurrency: number;
  default_profile: CompressionProfile;
  default_codec: CodecOverride;
}

export interface UpdateInfo {
  current_version: string;
  latest_version: string;
  update_available: boolean;
  release_notes: string;
  published_at?: string;
  signature_verified: boolean;
  channel_url: string;
  download_url?: string;
  error?: string;
}

export type NavTab = "queue" | "history" | "profiles" | "settings";
export type StatusFilter = "all" | "ready" | "active" | "success" | "not_ready";
export type CodecFilter = "all" | CodecOverride;
export type ProfileFilter = "all" | CompressionProfile;
