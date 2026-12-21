import { describe, expect, it } from "vitest";
import {
  deriveIdleJobStatus,
  evaluateSmartGuard,
  filterHistoryEntries,
  filterQueueJobs,
  formatBitrate,
  formatBytes,
  formatDuration,
  formatResolutionLabel,
  pickEncoder,
} from "../lib/smartGuard";
import type {
  HardwareCaps,
  HistoryEntry,
  JobOptions,
  MediaInfo,
  QueueJob,
} from "../types/vidsize";

const NVENC_CAPS: HardwareCaps = {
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
  summary: "NVIDIA NVENC",
};

const CPU_CAPS: HardwareCaps = {
  ...NVENC_CAPS,
  has_nvenc_hevc: false,
  has_nvenc_h264: false,
  has_nvenc_av1: false,
  summary: "CPU Fallback",
};

const MEDIA_4K: MediaInfo = {
  path: "/videos/drone_4k.mp4",
  file_name: "drone_4k.mp4",
  duration_sec: 120,
  size_bytes: 900_000_000,
  width: 3840,
  height: 2160,
  fps: 60,
  bitrate_bps: 60_000_000,
  video_codec: "h264",
  pix_fmt: "yuv420p",
  is_10bit_hdr: false,
  audio_codec: "aac",
  audio_bitrate_bps: 192_000,
  has_audio: true,
};

const MEDIA_ALREADY_COMPRESSED: MediaInfo = {
  path: "/videos/small_clip.mp4",
  file_name: "small_clip.mp4",
  duration_sec: 60,
  size_bytes: 12_000_000,
  width: 1920,
  height: 1080,
  fps: 30,
  bitrate_bps: 1_600_000,
  video_codec: "h264",
  pix_fmt: "yuv420p",
  is_10bit_hdr: false,
  audio_codec: "aac",
  audio_bitrate_bps: 128_000,
  has_audio: true,
};

describe("formatting helpers", () => {
  it("formats bytes cleanly across units", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1024 * 1024)).toBe("1.00 MB");
    expect(formatBytes(2.5 * 1024 * 1024 * 1024)).toBe("2.50 GB");
  });

  it("formats durations with and without hours", () => {
    expect(formatDuration(0)).toBe("0:00");
    expect(formatDuration(125)).toBe("2:05");
    expect(formatDuration(3661)).toBe("1:01:01");
  });

  it("formats bitrates and resolution labels", () => {
    expect(formatBitrate(128_000)).toBe("128 kbps");
    expect(formatBitrate(12_500_000)).toBe("12.5 Mbps");
    expect(formatResolutionLabel(3840, 2160)).toBe("4K");
    expect(formatResolutionLabel(1920, 1080)).toBe("1080p");
  });
});

describe("Smart Quality Guard", () => {
  it("selects NVENC encoders when available and falls back to CPU", () => {
    expect(pickEncoder("hevc", NVENC_CAPS)).toBe("hevc_nvenc");
    expect(pickEncoder("h264", NVENC_CAPS)).toBe("h264_nvenc");
    expect(pickEncoder("av1", NVENC_CAPS)).toBe("av1_nvenc");
    expect(pickEncoder("hevc", CPU_CAPS)).toBe("libx265");
    expect(pickEncoder("h264", CPU_CAPS)).toBe("libx264");
    expect(pickEncoder("av1", CPU_CAPS)).toBe("libsvtav1");
  });

  it("recommends 1080p downscale for 4K Small profile", () => {
    const options: JobOptions = {
      profile: "small",
      codec: "hevc",
      audio_mode: "keep",
      apply_smart_downscale: false,
    };
    const plan = evaluateSmartGuard(MEDIA_4K, options, NVENC_CAPS);
    expect(plan.guard_status).toBe("quality_risk_downscale");
    expect(plan.suggested_height).toBe(1080);
    expect(deriveIdleJobStatus(plan)).toBe("not_ready");

    const fixedPlan = evaluateSmartGuard(
      MEDIA_4K,
      { ...options, apply_smart_downscale: true },
      NVENC_CAPS,
    );
    expect(fixedPlan.guard_status).toBe("ready_safe");
    expect(fixedPlan.target_height).toBe(1080);
    expect(deriveIdleJobStatus(fixedPlan)).toBe("ready");
  });

  it("flags already-compressed low-bitrate 1080p files to skip", () => {
    const options: JobOptions = {
      profile: "medium",
      codec: "hevc",
      audio_mode: "keep",
    };
    const plan = evaluateSmartGuard(
      MEDIA_ALREADY_COMPRESSED,
      options,
      NVENC_CAPS,
    );
    expect(plan.guard_status).toBe("not_ready_already_compressed");
    expect(deriveIdleJobStatus(plan)).toBe("not_ready");
  });

  it("warns when custom Target MB falls below safe bpp floor", () => {
    const media1080: MediaInfo = {
      ...MEDIA_ALREADY_COMPRESSED,
      bitrate_bps: 18_000_000,
      size_bytes: 270_000_000,
      duration_sec: 120,
    };
    const options: JobOptions = {
      profile: "custom",
      custom_target_mb: 5,
      codec: "h264",
      audio_mode: "keep",
    };
    const plan = evaluateSmartGuard(media1080, options, NVENC_CAPS);
    expect(plan.guard_status).toBe("quality_risk_downscale");
    expect(plan.headline).toContain("Floor");
  });
});

describe("Queue & History filtering", () => {
  const jobReady: QueueJob = {
    id: "j1",
    media: MEDIA_4K,
    options: { profile: "medium", codec: "hevc", audio_mode: "keep" },
    plan: evaluateSmartGuard(
      MEDIA_4K,
      { profile: "medium", codec: "hevc", audio_mode: "keep" },
      NVENC_CAPS,
    ),
    status: "ready",
    progress_pct: 0,
    added_at: 1,
  };

  const jobRisk: QueueJob = {
    id: "j2",
    media: MEDIA_ALREADY_COMPRESSED,
    options: { profile: "small", codec: "av1", audio_mode: "mute" },
    plan: evaluateSmartGuard(
      MEDIA_ALREADY_COMPRESSED,
      { profile: "small", codec: "av1", audio_mode: "mute" },
      NVENC_CAPS,
    ),
    status: "not_ready",
    progress_pct: 0,
    added_at: 2,
  };

  const jobDone: QueueJob = {
    id: "j3",
    media: {
      ...MEDIA_4K,
      file_name: "archive_done.mov",
      path: "/videos/archive_done.mov",
    },
    options: { profile: "large", codec: "h264", audio_mode: "keep" },
    plan: jobReady.plan,
    status: "success",
    progress_pct: 100,
    added_at: 3,
  };

  it("filters queue by search query, status, codec, and profile", () => {
    const all = [jobReady, jobRisk, jobDone];
    expect(
      filterQueueJobs(all, {
        search: "drone",
        status: "all",
        codec: "all",
        profile: "all",
      }),
    ).toHaveLength(1);

    expect(
      filterQueueJobs(all, {
        search: "",
        status: "not_ready",
        codec: "av1",
        profile: "small",
      }),
    ).toEqual([jobRisk]);

    expect(
      filterQueueJobs(all, {
        search: "",
        status: "success",
        codec: "all",
        profile: "all",
      }),
    ).toEqual([jobDone]);
  });

  it("filters history entries by filename or encoder", () => {
    const entries: HistoryEntry[] = [
      {
        id: "h1",
        file_name: "Kyoto_4K.mp4",
        input_path: "/a",
        output_path: "/b",
        original_size_bytes: 1000,
        compressed_size_bytes: 400,
        saved_bytes: 600,
        reduction_pct: 60,
        profile: "medium",
        codec: "hevc",
        encoder: "hevc_nvenc",
        resolution_label: "4K",
        duration_sec: 100,
        completed_at: "2026-01-01T00:00:00Z",
        deleted_original: false,
      },
      {
        id: "h2",
        file_name: "Tutorial.mov",
        input_path: "/c",
        output_path: "/d",
        original_size_bytes: 1000,
        compressed_size_bytes: 300,
        saved_bytes: 700,
        reduction_pct: 70,
        profile: "small",
        codec: "av1",
        encoder: "av1_nvenc",
        resolution_label: "1080p",
        duration_sec: 120,
        completed_at: "2026-01-02T00:00:00Z",
        deleted_original: false,
      },
    ];
    expect(filterHistoryEntries(entries, "kyoto")).toHaveLength(1);
    expect(filterHistoryEntries(entries, "av1_nvenc")).toHaveLength(1);
    expect(filterHistoryEntries(entries, "")).toHaveLength(2);
  });
});
