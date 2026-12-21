import { CheckCircle2, ShieldCheck, SlidersHorizontal, Sparkles } from "lucide-react";
import { useVidSizeStore } from "../store/useVidSizeStore";
import type { CodecOverride, CompressionProfile } from "../types/vidsize";

const PROFILES: Array<{
  id: CompressionProfile;
  title: string;
  savings: string;
  desc: string;
  detail: string;
}> = [
  {
    id: "large",
    title: "Large — Archive Quality",
    savings: "~40–55% smaller",
    desc: "Virtually lossless perceptual quality for masters, travel reels, and 10-bit HDR clips.",
    detail: "Targets high bpp & Main10 preservation.",
  },
  {
    id: "medium",
    title: "Medium — Balanced Studio",
    savings: "~60–72% smaller",
    desc: "Recommended default for everyday storage savings without visible softness or banding.",
    detail: "Ideal blend of speed, size, and crispness.",
  },
  {
    id: "small",
    title: "Small — Share & Mobile",
    savings: "~75–85% smaller",
    desc: "Maximum shrink for messaging, cloud sync, and mobile libraries. Smart Guard auto-suggests 1080p for 4K sources.",
    detail: "Downscale-guarded against blocking.",
  },
  {
    id: "custom",
    title: "Target MB — Exact Budget",
    savings: "2-Pass VBR",
    desc: "Hit an exact upload cap (e.g. 10 MB, 25 MB, or 50 MB) with automatic bpp floor warnings.",
    detail: "Computes video + audio budget precisely.",
  },
];

const CODECS: Array<{
  id: CodecOverride;
  title: string;
  badge: string;
  desc: string;
}> = [
  {
    id: "hevc",
    title: "HEVC (H.265)",
    badge: "Default",
    desc: "Fastest hardware support on modern GPUs and phones with great 10-bit HDR compression.",
  },
  {
    id: "h264",
    title: "H.264 (AVC)",
    badge: "Universal",
    desc: "Plays everywhere including older TVs, browsers, and embedded devices.",
  },
  {
    id: "av1",
    title: "AV1",
    badge: "Max Shrink",
    desc: "Newest generation efficiency for lowest file sizes (hardware encode on RTX 40+ or CPU fallback).",
  },
];

export function ProfilesView() {
  const settings = useVidSizeStore((s) => s.settings);
  const updateSettings = useVidSizeStore((s) => s.updateSettings);

  return (
    <div className="flex flex-col gap-4 overflow-y-auto obsidian-scroll pr-1 pb-2">
      <div className="glass-panel rounded-2xl p-5">
        <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.14em] text-[#e5c158]">
          <SlidersHorizontal className="w-3.5 h-3.5" />
          Smart Quality-Guarded Profiles
        </div>
        <h2 className="text-lg font-semibold text-[#f8f4ea] mt-1">
          Choose your default compression baseline
        </h2>
        <p className="text-[12.5px] text-[#9b9487] mt-1 max-w-2xl">
          Every new video dropped into VidSize inherits these defaults. Smart
          Quality Guard continuously checks bitrate density (bpp) and warns
          before re-encoding can harm image quality.
        </p>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 mt-4">
          {PROFILES.map((profile) => {
            const isDefault = settings.default_profile === profile.id;
            return (
              <button
                key={profile.id}
                type="button"
                onClick={() =>
                  void updateSettings({ default_profile: profile.id })
                }
                className={`text-left rounded-2xl p-4 transition-all cursor-pointer border ${
                  isDefault
                    ? "glass-card-active"
                    : "glass-panel-subtle hover:border-[#d4af37]/32"
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="text-[14px] font-semibold text-[#f8f4ea]">
                      {profile.title}
                    </div>
                    <div className="text-[11.5px] font-medium text-[#34d399] mt-0.5">
                      {profile.savings}
                    </div>
                  </div>
                  {isDefault && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-semibold bg-[#d4af37]/20 text-[#f3d98b] border border-[#d4af37]/40 shrink-0">
                      <CheckCircle2 className="w-3 h-3" />
                      Default
                    </span>
                  )}
                </div>
                <p className="text-[12px] text-[#b9b2a4] mt-2 leading-relaxed">
                  {profile.desc}
                </p>
                <div className="flex items-center gap-1.5 text-[11px] text-[#8e887b] mt-2.5">
                  <ShieldCheck className="w-3.5 h-3.5 text-[#34d399]" />
                  {profile.detail}
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Default Codec */}
      <div className="glass-panel rounded-2xl p-5">
        <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.14em] text-[#e5c158]">
          <Sparkles className="w-3.5 h-3.5" />
          Default Video Codec
        </div>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 mt-3">
          {CODECS.map((codec) => {
            const active = settings.default_codec === codec.id;
            return (
              <button
                key={codec.id}
                type="button"
                onClick={() => void updateSettings({ default_codec: codec.id })}
                className={`text-left rounded-2xl p-4 transition-all cursor-pointer border ${
                  active
                    ? "glass-card-active"
                    : "glass-panel-subtle hover:border-[#d4af37]/32"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[13.5px] font-semibold text-[#f8f4ea]">
                    {codec.title}
                  </span>
                  <span className="text-[10px] font-semibold uppercase px-1.5 py-0.5 rounded bg-white/[0.06] text-[#e5c158]">
                    {codec.badge}
                  </span>
                </div>
                <p className="text-[11.5px] text-[#a6a094] mt-2 leading-relaxed">
                  {codec.desc}
                </p>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
