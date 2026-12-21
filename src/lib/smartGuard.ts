import type {
  CodecFilter,
  CodecOverride,
  CompressionProfile,
  HardwareCaps,
  HistoryEntry,
  JobOptions,
  MediaInfo,
  ProfileFilter,
  QueueJob,
  SmartPlan,
  StatusFilter,
} from "../types/vidsize";

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const idx = Math.min(
    Math.floor(Math.log(bytes) / Math.log(1024)),
    units.length - 1,
  );
  const value = bytes / Math.pow(1024, idx);
  const decimals = idx === 0 ? 0 : value >= 100 ? 0 : value >= 10 ? 1 : 2;
  return `${value.toFixed(decimals)} ${units[idx]}`;
}

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const total = Math.floor(seconds);
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

export function formatBitrate(bps: number): string {
  if (!Number.isFinite(bps) || bps <= 0) return "0 kbps";
  if (bps >= 1_000_000) {
    const mbps = bps / 1_000_000;
    return `${mbps >= 10 ? mbps.toFixed(1) : mbps.toFixed(2)} Mbps`;
  }
  return `${Math.round(bps / 1000)} kbps`;
}

export function formatEta(seconds?: number): string {
  if (!Number.isFinite(seconds) || (seconds ?? 0) <= 0) return "—";
  return formatDuration(seconds as number);
}

export function formatResolutionLabel(width: number, height: number): string {
  if (height >= 2160 || width >= 3840) return "4K";
  if (height >= 1440 || width >= 2560) return "1440p";
  if (height >= 1080 || width >= 1920) return "1080p";
  if (height >= 720 || width >= 1280) return "720p";
  if (height >= 480) return "480p";
  return `${width}×${height}`;
}

export function computeEffectiveDuration(
  media: MediaInfo,
  options: JobOptions,
): number {
  const start = Math.max(0, options.trim_start_sec ?? 0);
  const end =
    options.trim_end_sec !== undefined && options.trim_end_sec > start
      ? Math.min(media.duration_sec, options.trim_end_sec)
      : media.duration_sec;
  return Math.max(0.5, end - start);
}

export function pickEncoder(
  codec: CodecOverride,
  hwCaps: HardwareCaps,
): string {
  if (codec === "av1") {
    if (hwCaps.has_nvenc_av1) return "av1_nvenc";
    return "libsvtav1";
  }
  if (codec === "h264") {
    if (hwCaps.has_nvenc_h264) return "h264_nvenc";
    return "libx264";
  }
  // Default: hevc
  if (hwCaps.has_nvenc_hevc) return "hevc_nvenc";
  if (hwCaps.has_vaapi_hevc) return "hevc_vaapi";
  if (hwCaps.has_qsv_hevc) return "hevc_qsv";
  if (hwCaps.has_amf_hevc) return "hevc_amf";
  if (hwCaps.has_mediacodec_hevc) return "hevc_mediacodec";
  return "libx265";
}

function getProfileRatio(
  profile: CompressionProfile,
  codec: CodecOverride,
): number {
  const base =
    profile === "large"
      ? 0.52
      : profile === "medium"
        ? 0.34
        : profile === "small"
          ? 0.2
          : 0.34;
  if (codec === "av1") return base * 0.78;
  if (codec === "h264") return Math.min(0.86, base * 1.24);
  return base;
}

function getAudioBitrateBps(media: MediaInfo, options: JobOptions): number {
  if (!media.has_audio || options.audio_mode === "mute") return 0;
  if (options.audio_mode === "compress") return 128_000;
  return media.audio_bitrate_bps > 0 ? media.audio_bitrate_bps : 192_000;
}

function getSafeMinBpp(codec: CodecOverride): number {
  if (codec === "av1") return 0.028;
  if (codec === "h264") return 0.055;
  return 0.038;
}

export function estimateOutput(
  media: MediaInfo,
  options: JobOptions,
  hwCaps: HardwareCaps,
): {
  effectiveDuration: number;
  targetWidth: number;
  targetHeight: number;
  targetVideoBitrateBps: number;
  audioBitrateBps: number;
  estimatedOutputBytes: number;
  reductionPct: number;
  estimatedBpp: number;
  encoder: string;
} {
  const effectiveDuration = computeEffectiveDuration(media, options);
  const fps = media.fps > 0 ? media.fps : 30;
  const trimRatio =
    media.duration_sec > 0
      ? Math.min(1, effectiveDuration / media.duration_sec)
      : 1;

  const is4K = media.height >= 2160 || media.width >= 3840;
  const shouldDownscale = Boolean(options.apply_smart_downscale && is4K);
  const targetHeight = shouldDownscale ? 1080 : media.height;
  const targetWidth = shouldDownscale
    ? Math.max(2, Math.round((media.width * (1080 / media.height)) / 2) * 2)
    : media.width;

  const audioBitrateBps = getAudioBitrateBps(media, options);
  const sourceVideoBps = Math.max(
    250_000,
    media.bitrate_bps - (media.has_audio ? media.audio_bitrate_bps : 0),
  );

  let targetVideoBitrateBps: number;
  if (options.profile === "custom" && (options.custom_target_mb ?? 0) > 0) {
    const targetBytes = (options.custom_target_mb ?? 25) * 1024 * 1024;
    const totalBps = (targetBytes * 8) / effectiveDuration;
    targetVideoBitrateBps = Math.max(180_000, totalBps - audioBitrateBps);
  } else {
    const ratio = getProfileRatio(options.profile, options.codec);
    const resolutionFactor = shouldDownscale ? 0.56 : 1;
    targetVideoBitrateBps = Math.max(
      250_000,
      sourceVideoBps * ratio * resolutionFactor,
    );
  }

  const totalOutBps = targetVideoBitrateBps + audioBitrateBps;
  const estimatedOutputBytes = Math.max(
    128 * 1024,
    Math.round((totalOutBps * effectiveDuration) / 8),
  );
  const scaledOriginalBytes = Math.max(1, media.size_bytes * trimRatio);
  const rawReduction =
    ((scaledOriginalBytes - estimatedOutputBytes) / scaledOriginalBytes) * 100;
  const reductionPct = Math.round(rawReduction * 10) / 10;

  const estimatedBpp =
    targetVideoBitrateBps / Math.max(1, targetWidth * targetHeight * fps);

  return {
    effectiveDuration,
    targetWidth,
    targetHeight,
    targetVideoBitrateBps: Math.round(targetVideoBitrateBps),
    audioBitrateBps,
    estimatedOutputBytes,
    reductionPct,
    estimatedBpp: Math.round(estimatedBpp * 1000) / 1000,
    encoder: pickEncoder(options.codec, hwCaps),
  };
}

export function evaluateSmartGuard(
  media: MediaInfo,
  options: JobOptions,
  hwCaps: HardwareCaps,
): SmartPlan {
  const est = estimateOutput(media, options, hwCaps);
  const fps = media.fps > 0 ? media.fps : 30;
  const sourceCodec = media.video_codec.toLowerCase();
  const isAlreadyEfficientCodec =
    sourceCodec.includes("hevc") ||
    sourceCodec.includes("h265") ||
    sourceCodec.includes("av1") ||
    sourceCodec.includes("h264") ||
    sourceCodec.includes("avc");
  const sourceBpp =
    media.bitrate_bps / Math.max(1, media.width * media.height * fps);

  const is4K = media.height >= 2160 || media.width >= 3840;
  const minSafeBpp = getSafeMinBpp(options.codec);
  const warnings: string[] = [];

  if (media.is_10bit_hdr) {
    warnings.push("10-bit HDR metadata preserved with Main10 pipeline.");
  }
  if (est.encoder.startsWith("lib")) {
    warnings.push(
      `Using CPU fallback encoder (${est.encoder}) — slower than hardware acceleration.`,
    );
  }

  // Rule 1: Already compressed / low-bitrate source should be skipped to prevent generation loss
  const isLowBitrate1080OrBelow =
    media.height <= 1080 && media.bitrate_bps < 2_200_000;
  const isLowSourceBpp = isAlreadyEfficientCodec && sourceBpp < 0.04;

  if (isLowBitrate1080OrBelow || isLowSourceBpp) {
    return {
      guard_status: "not_ready_already_compressed",
      headline: "Already Efficient — Skip Recommended",
      reason: `Source is already ${formatBitrate(media.bitrate_bps)} (${sourceBpp.toFixed(3)} bpp). Re-encoding risks visible blocking and generation loss.`,
      suggested_profile: "large",
      target_height: est.targetHeight,
      target_width: est.targetWidth,
      effective_duration_sec: est.effectiveDuration,
      estimated_output_bytes: est.estimatedOutputBytes,
      reduction_pct: est.reductionPct,
      target_video_bitrate_bps: est.targetVideoBitrateBps,
      estimated_bpp: est.estimatedBpp,
      selected_encoder: est.encoder,
      selected_codec: options.codec,
      estimated_ssim_hint: "Risk < 0.91",
      warnings: [
        ...warnings,
        "Smart Quality Guard recommends keeping the original file untouched.",
      ],
      preserve_10bit: media.is_10bit_hdr,
    };
  }

  // Rule 2: 4K Small profile or aggressive Custom MB floor -> recommend 1080p downscale
  const isAggressive4K =
    is4K &&
    !options.apply_smart_downscale &&
    (options.profile === "small" ||
      (options.profile === "custom" && est.estimatedBpp < minSafeBpp * 1.15));

  if (isAggressive4K) {
    return {
      guard_status: "quality_risk_downscale",
      headline: "Quality Risk at 4K — Downscale to 1080p",
      reason: `At ${est.estimatedBpp.toFixed(3)} bpp, keeping native 4K resolution would cause blocking and shadow banding. Smart Fix downscales to 1080p for sharper detail.`,
      suggested_height: 1080,
      suggested_profile: options.profile === "small" ? "small" : "medium",
      target_height: est.targetHeight,
      target_width: est.targetWidth,
      effective_duration_sec: est.effectiveDuration,
      estimated_output_bytes: est.estimatedOutputBytes,
      reduction_pct: est.reductionPct,
      target_video_bitrate_bps: est.targetVideoBitrateBps,
      estimated_bpp: est.estimatedBpp,
      selected_encoder: est.encoder,
      selected_codec: options.codec,
      estimated_ssim_hint: "Risk ~0.92",
      warnings: [
        ...warnings,
        "Apply Smart Fix to enable crisp 1080p Lanczos downscale.",
      ],
      preserve_10bit: media.is_10bit_hdr,
    };
  }

  // Rule 3: Custom target MB floor too aggressive at current resolution
  if (options.profile === "custom" && est.estimatedBpp < minSafeBpp) {
    const safeMinMb = Math.max(
      2,
      Math.ceil(
        ((minSafeBpp * est.targetWidth * est.targetHeight * fps +
          est.audioBitrateBps) *
          est.effectiveDuration) /
          (8 * 1024 * 1024),
      ),
    );
    return {
      guard_status: "quality_risk_downscale",
      headline: `Target Size Too Aggressive (Floor: ~${safeMinMb} MB)`,
      reason: `Selected target MB drops bitrate to ${formatBitrate(est.targetVideoBitrateBps)} (${est.estimatedBpp.toFixed(3)} bpp), below the ${minSafeBpp.toFixed(3)} bpp perceptual floor for ${options.codec.toUpperCase()}.`,
      suggested_height: is4K ? 1080 : undefined,
      suggested_profile: "medium",
      target_height: est.targetHeight,
      target_width: est.targetWidth,
      effective_duration_sec: est.effectiveDuration,
      estimated_output_bytes: est.estimatedOutputBytes,
      reduction_pct: est.reductionPct,
      target_video_bitrate_bps: est.targetVideoBitrateBps,
      estimated_bpp: est.estimatedBpp,
      selected_encoder: est.encoder,
      selected_codec: options.codec,
      estimated_ssim_hint: "Risk ~0.90",
      warnings: [
        ...warnings,
        `Raise Target MB to at least ${safeMinMb} MB or enable downscaling.`,
      ],
      preserve_10bit: media.is_10bit_hdr,
    };
  }

  const ssimHint =
    est.estimatedBpp >= 0.09
      ? "~0.98 SSIM"
      : est.estimatedBpp >= 0.06
        ? "~0.96 SSIM"
        : "~0.94 SSIM";

  return {
    guard_status: "ready_safe",
    headline: "Quality Safe — Ready to Compress",
    reason: `Estimated ${formatBytes(est.estimatedOutputBytes)} (${est.reductionPct > 0 ? `-${est.reductionPct}%` : "similar size"}) at ${formatBitrate(est.targetVideoBitrateBps)} using ${est.encoder}.`,
    target_height: est.targetHeight,
    target_width: est.targetWidth,
    effective_duration_sec: est.effectiveDuration,
    estimated_output_bytes: est.estimatedOutputBytes,
    reduction_pct: est.reductionPct,
    target_video_bitrate_bps: est.targetVideoBitrateBps,
    estimated_bpp: est.estimatedBpp,
    selected_encoder: est.encoder,
    selected_codec: options.codec,
    estimated_ssim_hint: ssimHint,
    warnings,
    preserve_10bit: media.is_10bit_hdr,
  };
}

export function deriveIdleJobStatus(plan: SmartPlan): "ready" | "not_ready" {
  return plan.guard_status === "ready_safe" ? "ready" : "not_ready";
}

export function filterQueueJobs(
  jobs: QueueJob[],
  filters: {
    search: string;
    status: StatusFilter;
    codec: CodecFilter;
    profile: ProfileFilter;
  },
): QueueJob[] {
  const q = filters.search.trim().toLowerCase();
  return jobs.filter((job) => {
    if (q) {
      const hay = `${job.media.file_name} ${job.media.path} ${job.media.video_codec} ${job.options.codec}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }

    if (filters.status !== "all") {
      if (filters.status === "ready" && job.status !== "ready") return false;
      if (
        filters.status === "active" &&
        job.status !== "compressing" &&
        job.status !== "queued" &&
        job.status !== "paused"
      ) {
        return false;
      }
      if (filters.status === "success" && job.status !== "success") return false;
      if (
        filters.status === "not_ready" &&
        job.status !== "not_ready" &&
        job.status !== "failed" &&
        job.status !== "cancelled"
      ) {
        return false;
      }
    }

    if (filters.codec !== "all" && job.options.codec !== filters.codec) {
      return false;
    }

    if (filters.profile !== "all" && job.options.profile !== filters.profile) {
      return false;
    }

    return true;
  });
}

export function filterHistoryEntries(
  entries: HistoryEntry[],
  search: string,
): HistoryEntry[] {
  const q = search.trim().toLowerCase();
  if (!q) return entries;
  return entries.filter((entry) => {
    const hay = `${entry.file_name} ${entry.input_path} ${entry.output_path} ${entry.codec} ${entry.profile} ${entry.encoder}`.toLowerCase();
    return hay.includes(q);
  });
}
