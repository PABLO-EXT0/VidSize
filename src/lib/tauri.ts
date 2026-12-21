import type {
  AppSettings,
  AppStats,
  HardwareCaps,
  HistoryEntry,
  JobOptions,
  MediaInfo,
  PreviewFrames,
  QueueJob,
  SmartPlan,
  UpdateInfo,
} from "../types/vidsize";
import {
  deriveIdleJobStatus,
  evaluateSmartGuard,
  formatResolutionLabel,
} from "./smartGuard";

declare global {
  interface Window {
    __TAURI_INTERNALS__?: unknown;
  }
}

export function isTauriRuntime(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.__TAURI_INTERNALS__ !== "undefined"
  );
}

async function tauriInvoke<T>(
  cmd: string,
  args?: Record<string, unknown>,
): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(cmd, args);
}

export const DEMO_HARDWARE_CAPS: HardwareCaps = {
  has_ffmpeg: true,
  has_ffprobe: true,
  ffmpeg_path: "/usr/bin/ffmpeg",
  ffprobe_path: "/usr/bin/ffprobe",
  has_nvenc_hevc: true,
  has_nvenc_h264: true,
  has_nvenc_av1: true,
  has_vaapi_hevc: false,
  has_qsv_hevc: false,
  has_amf_hevc: false,
  has_mediacodec_hevc: false,
  platform: "linux-x86_64",
  summary: "NVIDIA NVENC (HEVC / AV1 / H.264)",
};

export const DEFAULT_SETTINGS: AppSettings = {
  output_dir: "~/Videos/VidSize",
  delete_original_after_verify: false,
  concurrency: 2,
  default_profile: "medium",
  default_codec: "hevc",
};

export const DEMO_MEDIA_ITEMS: MediaInfo[] = [
  {
    path: "/home/demo/Videos/DJI_0412_Sunset_4K.mp4",
    file_name: "DJI_0412_Sunset_4K.mp4",
    duration_sec: 142,
    size_bytes: 1_140_000_000,
    width: 3840,
    height: 2160,
    fps: 59.94,
    bitrate_bps: 64_200_000,
    video_codec: "hevc",
    pix_fmt: "yuv420p10le",
    is_10bit_hdr: true,
    audio_codec: "aac",
    audio_bitrate_bps: 192_000,
    has_audio: true,
  },
  {
    path: "/home/demo/Videos/Studio_Demo_Keynote.mov",
    file_name: "Studio_Demo_Keynote.mov",
    duration_sec: 318,
    size_bytes: 685_000_000,
    width: 1920,
    height: 1080,
    fps: 30,
    bitrate_bps: 17_200_000,
    video_codec: "h264",
    pix_fmt: "yuv420p",
    is_10bit_hdr: false,
    audio_codec: "pcm_s16le",
    audio_bitrate_bps: 1_536_000,
    has_audio: true,
  },
  {
    path: "/home/demo/Videos/Discord_Clip_AlreadySmall.mp4",
    file_name: "Discord_Clip_AlreadySmall.mp4",
    duration_sec: 54,
    size_bytes: 11_800_000,
    width: 1920,
    height: 1080,
    fps: 30,
    bitrate_bps: 1_750_000,
    video_codec: "h264",
    pix_fmt: "yuv420p",
    is_10bit_hdr: false,
    audio_codec: "aac",
    audio_bitrate_bps: 128_000,
    has_audio: true,
  },
  {
    path: "/home/demo/Videos/ActionCam_MTB_Trail_4K.mp4",
    file_name: "ActionCam_MTB_Trail_4K.mp4",
    duration_sec: 204,
    size_bytes: 980_000_000,
    width: 3840,
    height: 2160,
    fps: 60,
    bitrate_bps: 38_400_000,
    video_codec: "h264",
    pix_fmt: "yuv420p",
    is_10bit_hdr: false,
    audio_codec: "aac",
    audio_bitrate_bps: 256_000,
    has_audio: true,
  },
];

export const DEMO_HISTORY: HistoryEntry[] = [
  {
    id: "hist-1",
    file_name: "Kyoto_Night_Walk_4K.mp4",
    input_path: "/home/demo/Videos/Kyoto_Night_Walk_4K.mp4",
    output_path: "/home/demo/Videos/VidSize/Kyoto_Night_Walk_4K_vidsize_medium.mp4",
    original_size_bytes: 2_480_000_000,
    compressed_size_bytes: 790_000_000,
    saved_bytes: 1_690_000_000,
    reduction_pct: 68.1,
    profile: "medium",
    codec: "hevc",
    encoder: "hevc_nvenc",
    resolution_label: "4K",
    duration_sec: 265,
    completed_at: new Date(Date.now() - 1000 * 60 * 60 * 3).toISOString(),
    deleted_original: false,
  },
  {
    id: "hist-2",
    file_name: "Product_Teaser_Master.mov",
    input_path: "/home/demo/Videos/Product_Teaser_Master.mov",
    output_path: "/home/demo/Videos/VidSize/Product_Teaser_Master_vidsize_large.mp4",
    original_size_bytes: 1_320_000_000,
    compressed_size_bytes: 590_000_000,
    saved_bytes: 730_000_000,
    reduction_pct: 55.3,
    profile: "large",
    codec: "hevc",
    encoder: "hevc_nvenc",
    resolution_label: "1080p",
    duration_sec: 148,
    completed_at: new Date(Date.now() - 1000 * 60 * 60 * 22).toISOString(),
    deleted_original: false,
  },
  {
    id: "hist-3",
    file_name: "ScreenRecording_BugRepro.mp4",
    input_path: "/home/demo/Videos/ScreenRecording_BugRepro.mp4",
    output_path: "/home/demo/Videos/VidSize/ScreenRecording_BugRepro_vidsize_small.mp4",
    original_size_bytes: 342_000_000,
    compressed_size_bytes: 61_000_000,
    saved_bytes: 281_000_000,
    reduction_pct: 82.2,
    profile: "small",
    codec: "av1",
    encoder: "av1_nvenc",
    resolution_label: "1080p",
    duration_sec: 96,
    completed_at: new Date(Date.now() - 1000 * 60 * 60 * 48).toISOString(),
    deleted_original: false,
  },
];

export function computeStatsFromHistory(entries: HistoryEntry[]): AppStats {
  const total_original_bytes = entries.reduce(
    (sum, e) => sum + e.original_size_bytes,
    0,
  );
  const total_compressed_bytes = entries.reduce(
    (sum, e) => sum + e.compressed_size_bytes,
    0,
  );
  const total_saved_bytes = entries.reduce((sum, e) => sum + e.saved_bytes, 0);
  const avg_reduction_pct =
    entries.length > 0
      ? Math.round(
          (entries.reduce((sum, e) => sum + e.reduction_pct, 0) /
            entries.length) *
            10,
        ) / 10
      : 0;

  return {
    total_saved_bytes,
    jobs_completed: entries.length,
    avg_reduction_pct,
    total_original_bytes,
    total_compressed_bytes,
  };
}

export function buildDemoJobs(
  hwCaps: HardwareCaps,
  settings: AppSettings,
): QueueJob[] {
  return DEMO_MEDIA_ITEMS.map((media, idx) => {
    const profile =
      idx === 3 ? "small" : idx === 1 ? "large" : settings.default_profile;
    const options: JobOptions = {
      profile,
      custom_target_mb: 25,
      codec: settings.default_codec,
      audio_mode: idx === 1 ? "compress" : "keep",
      apply_smart_downscale: false,
      output_dir: settings.output_dir,
      delete_original_after_verify: settings.delete_original_after_verify,
    };
    const plan = evaluateSmartGuard(media, options, hwCaps);
    return {
      id: `demo-job-${idx + 1}`,
      media,
      options,
      plan,
      status: deriveIdleJobStatus(plan),
      progress_pct: 0,
      added_at: Date.now() - (DEMO_MEDIA_ITEMS.length - idx) * 60_000,
    };
  });
}

export async function getHardwareCaps(): Promise<HardwareCaps> {
  if (isTauriRuntime()) {
    try {
      return await tauriInvoke<HardwareCaps>("get_hardware_caps");
    } catch {
      return DEMO_HARDWARE_CAPS;
    }
  }
  return DEMO_HARDWARE_CAPS;
}

export async function probeFiles(paths: string[]): Promise<MediaInfo[]> {
  if (isTauriRuntime()) {
    return tauriInvoke<MediaInfo[]>("probe_files", { paths });
  }
  return paths.map((p, idx) => {
    const name = p.split(/[/\\]/).pop() || `Video_${idx + 1}.mp4`;
    const is4K = /4k|uhd|dji|raw/i.test(name);
    const width = is4K ? 3840 : 1920;
    const height = is4K ? 2160 : 1080;
    const duration_sec = 95 + idx * 37;
    const bitrate_bps = is4K ? 46_000_000 : 14_500_000;
    const size_bytes = Math.round((bitrate_bps * duration_sec) / 8);
    return {
      path: p,
      file_name: name,
      duration_sec,
      size_bytes,
      width,
      height,
      fps: is4K ? 60 : 30,
      bitrate_bps,
      video_codec: is4K ? "hevc" : "h264",
      pix_fmt: is4K ? "yuv420p10le" : "yuv420p",
      is_10bit_hdr: is4K,
      audio_codec: "aac",
      audio_bitrate_bps: 192_000,
      has_audio: true,
    };
  });
}

export async function analyzeJob(
  media: MediaInfo,
  options: JobOptions,
  hwCaps: HardwareCaps,
): Promise<SmartPlan> {
  if (isTauriRuntime()) {
    try {
      return await tauriInvoke<SmartPlan>("analyze_job", { media, options });
    } catch {
      return evaluateSmartGuard(media, options, hwCaps);
    }
  }
  return evaluateSmartGuard(media, options, hwCaps);
}

export async function enqueueJobs(
  jobs: Array<{ id: string; media: MediaInfo; options: JobOptions }>,
): Promise<void> {
  if (isTauriRuntime()) {
    await tauriInvoke("enqueue_jobs", { jobs });
  }
}

export async function startQueue(): Promise<void> {
  if (isTauriRuntime()) {
    await tauriInvoke("start_queue");
  }
}

export async function pauseJob(jobId: string): Promise<void> {
  if (isTauriRuntime()) {
    await tauriInvoke("pause_job", { jobId });
  }
}

export async function resumeJob(jobId: string): Promise<void> {
  if (isTauriRuntime()) {
    await tauriInvoke("resume_job", { jobId });
  }
}

export async function cancelJob(jobId: string): Promise<void> {
  if (isTauriRuntime()) {
    await tauriInvoke("cancel_job", { jobId });
  }
}

export async function removeJob(jobId: string): Promise<void> {
  if (isTauriRuntime()) {
    await tauriInvoke("remove_job", { jobId });
  }
}

export async function generatePreviewFrames(
  media: MediaInfo,
  options: JobOptions,
): Promise<PreviewFrames> {
  if (isTauriRuntime()) {
    try {
      return await tauriInvoke<PreviewFrames>("generate_preview_frames", {
        path: media.path,
        options,
      });
    } catch {
      // Fall through to SVG fallback labels
    }
  }
  return {
    before_label: `Original · ${formatResolutionLabel(media.width, media.height)} ${media.video_codec.toUpperCase()}`,
    after_label: `Preview · ${options.apply_smart_downscale && media.height >= 2160 ? "1080p" : formatResolutionLabel(media.width, media.height)} ${options.codec.toUpperCase()}`,
    generated_at: Date.now(),
  };
}

export async function getHistory(): Promise<HistoryEntry[]> {
  if (isTauriRuntime()) {
    try {
      return await tauriInvoke<HistoryEntry[]>("get_history");
    } catch {
      return DEMO_HISTORY;
    }
  }
  return DEMO_HISTORY;
}

export async function clearHistory(): Promise<void> {
  if (isTauriRuntime()) {
    await tauriInvoke("clear_history");
  }
}

export async function getStats(fallbackEntries: HistoryEntry[]): Promise<AppStats> {
  if (isTauriRuntime()) {
    try {
      return await tauriInvoke<AppStats>("get_stats");
    } catch {
      return computeStatsFromHistory(fallbackEntries);
    }
  }
  return computeStatsFromHistory(fallbackEntries);
}

export async function getSettings(): Promise<AppSettings> {
  if (isTauriRuntime()) {
    try {
      return await tauriInvoke<AppSettings>("get_settings");
    } catch {
      return DEFAULT_SETTINGS;
    }
  }
  return DEFAULT_SETTINGS;
}

export async function saveSettings(settings: AppSettings): Promise<void> {
  if (isTauriRuntime()) {
    await tauriInvoke("save_settings", { settings });
  }
}

export async function openPathInExplorer(path: string): Promise<void> {
  if (isTauriRuntime()) {
    await tauriInvoke("open_path_in_explorer", { path });
  }
}

export async function checkUpdates(): Promise<UpdateInfo> {
  if (isTauriRuntime()) {
    try {
      return await tauriInvoke<UpdateInfo>("check_updates");
    } catch (err) {
      return {
        current_version: "0.1.0",
        latest_version: "0.1.0",
        update_available: false,
        release_notes: "",
        signature_verified: false,
        channel_url:
          "https://github.com/PABLO-EXT0/VidSize/releases/download/vidsize-channel/latest.json",
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }
  // Demo browser preview response
  await new Promise((r) => setTimeout(r, 420));
  return {
    current_version: "0.1.0",
    latest_version: "0.1.2",
    update_available: true,
    published_at: new Date().toISOString(),
    signature_verified: true,
    channel_url:
      "https://github.com/PABLO-EXT0/VidSize/releases/download/vidsize-channel/latest.json",
    release_notes:
      "• Faster NVENC 10-bit HDR passthrough and improved 4K→1080p Lanczos sharpness.\n• Added Smart Quality Guard bpp floor hints for custom Target MB encodes.\n• Android Media3 hardware HEVC pipeline refinements.",
  };
}

export async function installUpdate(): Promise<boolean> {
  if (isTauriRuntime()) {
    await tauriInvoke("install_update");
    return true;
  }
  await new Promise((r) => setTimeout(r, 700));
  return true;
}

export async function pickVideoFilesDialog(): Promise<string[]> {
  if (isTauriRuntime()) {
    try {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const result = await open({
        multiple: true,
        directory: false,
        filters: [
          {
            name: "Video Files",
            extensions: [
              "mp4",
              "mov",
              "mkv",
              "webm",
              "avi",
              "m4v",
              "ts",
              "mts",
            ],
          },
        ],
      });
      if (!result) return [];
      return Array.isArray(result) ? result : [result];
    } catch {
      return [];
    }
  }
  return [];
}

export async function pickFolderDialog(): Promise<string | null> {
  if (isTauriRuntime()) {
    try {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const result = await open({ multiple: false, directory: true });
      return typeof result === "string" ? result : null;
    } catch {
      return null;
    }
  }
  return null;
}

export async function subscribeTauriEvents(handlers: {
  onProgress: (payload: {
    job_id: string;
    progress_pct: number;
    speed_label?: string;
    eta_sec?: number;
  }) => void;
  onStatus: (payload: {
    job_id: string;
    status: QueueJob["status"];
    output_path?: string;
    output_size_bytes?: number;
    error_message?: string;
  }) => void;
}): Promise<() => void> {
  if (!isTauriRuntime()) return () => {};
  const { listen } = await import("@tauri-apps/api/event");
  const unlistenProgress = await listen<{
    job_id: string;
    progress_pct: number;
    speed_label?: string;
    eta_sec?: number;
  }>("job-progress", (e) => handlers.onProgress(e.payload));
  const unlistenStatus = await listen<{
    job_id: string;
    status: QueueJob["status"];
    output_path?: string;
    output_size_bytes?: number;
    error_message?: string;
  }>("job-status", (e) => handlers.onStatus(e.payload));
  return () => {
    unlistenProgress();
    unlistenStatus();
  };
}
