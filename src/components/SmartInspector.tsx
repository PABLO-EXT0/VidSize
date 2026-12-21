import { useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  RefreshCw,
  Scissors,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Volume2,
  VolumeX,
  Wand2,
} from "lucide-react";
import { useVidSizeStore } from "../store/useVidSizeStore";
import {
  formatBitrate,
  formatBytes,
  formatDuration,
  formatResolutionLabel,
} from "../lib/smartGuard";
import { BeforeAfterSlider } from "./BeforeAfterSlider";
import type {
  AudioMode,
  CodecOverride,
  CompressionProfile,
} from "../types/vidsize";

const PROFILE_CARDS: Array<{
  id: CompressionProfile;
  title: string;
  subtitle: string;
}> = [
  { id: "large", title: "Large", subtitle: "Best fidelity" },
  { id: "medium", title: "Medium", subtitle: "Balanced" },
  { id: "small", title: "Small", subtitle: "Max shrink" },
  { id: "custom", title: "Target MB", subtitle: "Exact size" },
];

const CODEC_OPTIONS: Array<{ id: CodecOverride; label: string; tag: string }> =
  [
    { id: "hevc", label: "HEVC", tag: "Default" },
    { id: "h264", label: "H.264", tag: "Universal" },
    { id: "av1", label: "AV1", tag: "Smallest" },
  ];

const AUDIO_OPTIONS: Array<{ id: AudioMode; label: string }> = [
  { id: "keep", label: "Keep" },
  { id: "compress", label: "Compress" },
  { id: "mute", label: "Mute" },
];

export function SmartInspector() {
  const queue = useVidSizeStore((s) => s.queue);
  const selectedJobId = useVidSizeStore((s) => s.selectedJobId);
  const updateJobOptions = useVidSizeStore((s) => s.updateJobOptions);
  const applySmartFix = useVidSizeStore((s) => s.applySmartFix);
  const compressJob = useVidSizeStore((s) => s.compressJob);
  const refreshPreviewFrames = useVidSizeStore((s) => s.refreshPreviewFrames);
  const generatingPreviewId = useVidSizeStore((s) => s.generatingPreviewId);

  const job = queue.find((j) => j.id === selectedJobId) ?? null;
  const [trimEnabled, setTrimEnabled] = useState(false);

  useEffect(() => {
    if (!job) return;
    setTrimEnabled(
      (job.options.trim_start_sec ?? 0) > 0 ||
        (job.options.trim_end_sec ?? 0) > 0,
    );
  }, [job?.id]);

  if (!job) {
    return (
      <aside className="glass-panel rounded-2xl p-6 flex flex-col items-center justify-center text-center min-h-[320px]">
        <Sparkles className="w-8 h-8 text-[#d4af37]/50 mb-3" />
        <h3 className="text-[15px] font-semibold text-[#f8f4ea]">
          Select a video to inspect
        </h3>
        <p className="text-[12.5px] text-[#9b9487] mt-1 max-w-xs">
          Smart Quality Guard estimates SSIM, bitrate density, and safe
          downscaling before you compress.
        </p>
      </aside>
    );
  }

  const isSafe = job.plan.guard_status === "ready_safe";
  const isDownscaleRisk = job.plan.guard_status === "quality_risk_downscale";
  const isBusy = job.status === "compressing" || job.status === "queued";

  const beforeLabel =
    job.preview?.before_label ??
    `Original · ${formatResolutionLabel(job.media.width, job.media.height)} ${job.media.video_codec.toUpperCase()}`;
  const afterLabel =
    job.preview?.after_label ??
    `After · ${formatResolutionLabel(job.plan.target_width, job.plan.target_height)} ${job.options.codec.toUpperCase()}`;

  const customMb = job.options.custom_target_mb ?? 25;
  const maxCustomMb = Math.max(
    50,
    Math.min(500, Math.round(job.media.size_bytes / (1024 * 1024))),
  );

  return (
    <aside className="glass-panel rounded-2xl p-4 flex flex-col gap-3.5 overflow-y-auto obsidian-scroll min-h-0">
      {/* Header */}
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="text-[10.5px] font-semibold uppercase tracking-[0.14em] text-[#e5c158]">
            Smart Inspector
          </div>
          <h2 className="text-[14.5px] font-semibold text-[#f8f4ea] truncate mt-0.5">
            {job.media.file_name}
          </h2>
          <div className="text-[11px] text-[#9b9487] mt-0.5">
            {job.media.width}×{job.media.height} ·{" "}
            {formatBitrate(job.media.bitrate_bps)} ·{" "}
            {formatDuration(job.media.duration_sec)}
          </div>
        </div>
        <button
          type="button"
          onClick={() => void refreshPreviewFrames(job.id)}
          disabled={generatingPreviewId === job.id}
          title="Extract preview comparison frames"
          className="px-2.5 py-1.5 rounded-lg text-[11px] font-medium bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.09] text-[#d8d1c3] flex items-center gap-1.5 transition-colors cursor-pointer shrink-0 disabled:opacity-50"
        >
          <RefreshCw
            className={`w-3 h-3 text-[#e5c158] ${generatingPreviewId === job.id ? "animate-spin" : ""}`}
          />
          Frames
        </button>
      </div>

      {/* Smart Quality Guard Banner */}
      <div
        className={`rounded-xl p-3 ${isSafe ? "glass-emerald" : "glass-crimson"}`}
      >
        <div className="flex items-start gap-2.5">
          {isSafe ? (
            <ShieldCheck className="w-4 h-4 text-[#34d399] shrink-0 mt-0.5" />
          ) : (
            <ShieldAlert className="w-4 h-4 text-[#f87171] shrink-0 mt-0.5" />
          )}
          <div className="min-w-0 flex-1">
            <div
              className={`text-[12.5px] font-semibold ${isSafe ? "text-[#6ee7b7]" : "text-[#fca5a5]"}`}
            >
              {job.plan.headline}
            </div>
            <p className="text-[11.5px] text-[#e7e1d6]/85 leading-relaxed mt-0.5">
              {job.plan.reason}
            </p>
            {!isSafe && isDownscaleRisk && (
              <button
                type="button"
                onClick={() => applySmartFix(job.id)}
                className="mt-2 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-[#f87171]/20 hover:bg-[#f87171]/32 border border-[#f87171]/45 text-[#ffe4e4] transition-colors cursor-pointer"
              >
                <Wand2 className="w-3 h-3" />
                Apply Smart Fix
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Before / After Slider */}
      <BeforeAfterSlider
        preview={job.preview}
        beforeLabel={beforeLabel}
        afterLabel={afterLabel}
        qualityHint={job.plan.estimated_ssim_hint}
      />

      {/* Profile Selector Cards */}
      <div>
        <div className="flex items-center justify-between mb-1.5">
          <span className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[#a6a094]">
            Compression Profile
          </span>
          <span className="text-[11px] font-medium text-[#34d399]">
            Est. {formatBytes(job.plan.estimated_output_bytes)}
          </span>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
          {PROFILE_CARDS.map((card) => {
            const active = job.options.profile === card.id;
            return (
              <button
                key={card.id}
                type="button"
                onClick={() =>
                  updateJobOptions(job.id, {
                    profile: card.id,
                    apply_smart_downscale:
                      card.id === "custom"
                        ? job.options.apply_smart_downscale
                        : false,
                  })
                }
                className={`rounded-xl px-2.5 py-2 text-left transition-all cursor-pointer border ${
                  active
                    ? "bg-[#d4af37]/16 border-[#e5c158]/55 text-[#f8e3a1] shadow-[inset_0_1px_0_rgba(255,240,196,0.2)]"
                    : "bg-white/[0.03] border-white/[0.08] text-[#cfc7b8] hover:bg-white/[0.06]"
                }`}
              >
                <div className="text-[12px] font-semibold">{card.title}</div>
                <div className="text-[10px] text-[#9b9487]">
                  {card.subtitle}
                </div>
              </button>
            );
          })}
        </div>

        {/* Custom MB Slider */}
        {job.options.profile === "custom" && (
          <div className="mt-2.5 glass-panel-subtle rounded-xl p-3">
            <div className="flex items-center justify-between text-[11.5px] mb-1.5">
              <span className="text-[#c5bdb0]">Target File Size</span>
              <span className="font-semibold text-[#f3d98b]">
                {customMb} MB
              </span>
            </div>
            <input
              type="range"
              min={5}
              max={maxCustomMb}
              step={1}
              value={Math.min(maxCustomMb, customMb)}
              onChange={(e) =>
                updateJobOptions(job.id, {
                  custom_target_mb: Number(e.target.value),
                })
              }
              className="gold-slider w-full"
            />
            <div className="flex justify-between text-[10px] text-[#8e887b] mt-1">
              <span>5 MB</span>
              <span>{job.plan.estimated_bpp.toFixed(3)} bpp</span>
              <span>{maxCustomMb} MB</span>
            </div>
          </div>
        )}
      </div>

      {/* Codec & Audio */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        <div>
          <div className="text-[10.5px] font-semibold uppercase tracking-[0.12em] text-[#a6a094] mb-1.5">
            Codec
          </div>
          <div className="grid grid-cols-3 gap-1">
            {CODEC_OPTIONS.map((c) => {
              const active = job.options.codec === c.id;
              return (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => updateJobOptions(job.id, { codec: c.id })}
                  className={`rounded-lg py-1.5 px-1 text-center border transition-colors cursor-pointer ${
                    active
                      ? "bg-[#d4af37]/16 border-[#e5c158]/50 text-[#f8e3a1]"
                      : "bg-white/[0.03] border-white/[0.08] text-[#bcb4a6] hover:bg-white/[0.07]"
                  }`}
                >
                  <div className="text-[11.5px] font-semibold">{c.label}</div>
                </button>
              );
            })}
          </div>
        </div>

        <div>
          <div className="text-[10.5px] font-semibold uppercase tracking-[0.12em] text-[#a6a094] mb-1.5 flex items-center gap-1">
            {job.options.audio_mode === "mute" ? (
              <VolumeX className="w-3 h-3" />
            ) : (
              <Volume2 className="w-3 h-3" />
            )}
            Audio
          </div>
          <div className="grid grid-cols-3 gap-1">
            {AUDIO_OPTIONS.map((a) => {
              const active = job.options.audio_mode === a.id;
              return (
                <button
                  key={a.id}
                  type="button"
                  onClick={() =>
                    updateJobOptions(job.id, { audio_mode: a.id })
                  }
                  className={`rounded-lg py-1.5 px-1 text-center border transition-colors cursor-pointer ${
                    active
                      ? "bg-[#d4af37]/16 border-[#e5c158]/50 text-[#f8e3a1]"
                      : "bg-white/[0.03] border-white/[0.08] text-[#bcb4a6] hover:bg-white/[0.07]"
                  }`}
                >
                  <div className="text-[11.5px] font-semibold">{a.label}</div>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Trim Toggle & Inputs */}
      <div className="glass-panel-subtle rounded-xl p-3">
        <div className="flex items-center justify-between">
          <span className="flex items-center gap-1.5 text-[12px] font-medium text-[#e6dfd2]">
            <Scissors className="w-3.5 h-3.5 text-[#e5c158]" />
            Trim Clip
          </span>
          <button
            type="button"
            role="switch"
            aria-checked={trimEnabled}
            onClick={() => {
              const next = !trimEnabled;
              setTrimEnabled(next);
              if (!next) {
                updateJobOptions(job.id, {
                  trim_start_sec: undefined,
                  trim_end_sec: undefined,
                });
              } else {
                updateJobOptions(job.id, {
                  trim_start_sec: 0,
                  trim_end_sec: Math.max(
                    1,
                    Math.round(job.media.duration_sec),
                  ),
                });
              }
            }}
            className={`w-9 h-5 rounded-full transition-colors relative cursor-pointer ${
              trimEnabled ? "bg-[#d4af37]" : "bg-white/15"
            }`}
          >
            <span
              className={`absolute top-0.5 h-4 w-4 rounded-full bg-[#090a0d] transition-transform ${
                trimEnabled ? "left-[18px]" : "left-0.5"
              }`}
            />
          </button>
        </div>

        {trimEnabled && (
          <div className="grid grid-cols-2 gap-2 mt-2.5">
            <label className="block">
              <span className="text-[10px] text-[#9b9487] uppercase tracking-wider">
                Start (sec)
              </span>
              <input
                type="number"
                min={0}
                max={Math.max(0, job.media.duration_sec - 1)}
                value={job.options.trim_start_sec ?? 0}
                onChange={(e) =>
                  updateJobOptions(job.id, {
                    trim_start_sec: Math.max(0, Number(e.target.value)),
                  })
                }
                className="w-full mt-1 bg-black/40 border border-white/[0.1] rounded-lg px-2.5 py-1.5 text-[12px] text-[#f3efe6] outline-none focus:border-[#d4af37]/50"
              />
            </label>
            <label className="block">
              <span className="text-[10px] text-[#9b9487] uppercase tracking-wider">
                End (sec)
              </span>
              <input
                type="number"
                min={1}
                max={Math.ceil(job.media.duration_sec)}
                value={
                  job.options.trim_end_sec ?? Math.ceil(job.media.duration_sec)
                }
                onChange={(e) =>
                  updateJobOptions(job.id, {
                    trim_end_sec: Math.max(1, Number(e.target.value)),
                  })
                }
                className="w-full mt-1 bg-black/40 border border-white/[0.1] rounded-lg px-2.5 py-1.5 text-[12px] text-[#f3efe6] outline-none focus:border-[#d4af37]/50"
              />
            </label>
          </div>
        )}
      </div>

      {/* Encoder Telemetry Summary */}
      <div className="grid grid-cols-3 gap-1.5 text-center">
        <div className="glass-panel-subtle rounded-lg py-2 px-1">
          <div className="text-[9.5px] uppercase tracking-wider text-[#8e887b]">
            Encoder
          </div>
          <div className="text-[11px] font-semibold text-[#f3efe6] truncate mt-0.5">
            {job.plan.selected_encoder}
          </div>
        </div>
        <div className="glass-panel-subtle rounded-lg py-2 px-1">
          <div className="text-[9.5px] uppercase tracking-wider text-[#8e887b]">
            Output
          </div>
          <div className="text-[11px] font-semibold text-[#34d399] mt-0.5">
            {job.plan.reduction_pct > 0
              ? `-${job.plan.reduction_pct}%`
              : "Same"}
          </div>
        </div>
        <div className="glass-panel-subtle rounded-lg py-2 px-1">
          <div className="text-[9.5px] uppercase tracking-wider text-[#8e887b]">
            Density
          </div>
          <div className="text-[11px] font-semibold text-[#f3d98b] mt-0.5">
            {job.plan.estimated_bpp.toFixed(3)} bpp
          </div>
        </div>
      </div>

      {job.plan.warnings.length > 0 && (
        <div className="text-[11px] text-[#c8bfaf] flex items-start gap-1.5 px-1">
          {isSafe ? (
            <CheckCircle2 className="w-3.5 h-3.5 text-[#34d399] shrink-0 mt-0.5" />
          ) : (
            <AlertTriangle className="w-3.5 h-3.5 text-[#f3d98b] shrink-0 mt-0.5" />
          )}
          <span>{job.plan.warnings[0]}</span>
        </div>
      )}

      {/* Primary Gold Compress CTA */}
      <button
        type="button"
        disabled={isBusy}
        onClick={() => void compressJob(job.id)}
        className="gold-cta w-full py-3 rounded-xl text-[13px] font-bold tracking-wide flex items-center justify-center gap-2 cursor-pointer mt-auto"
      >
        <Sparkles className="w-4 h-4" />
        {isBusy
          ? `Compressing ${Math.round(job.progress_pct)}%...`
          : job.status === "success"
            ? "Compress Again"
            : isSafe
              ? "Compress with Smart Guard"
              : "Compress Anyway"}
      </button>
    </aside>
  );
}
