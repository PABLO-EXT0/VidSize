import {
  Cpu,
  History,
  Layers,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
} from "lucide-react";
import type { NavTab } from "../types/vidsize";
import { useVidSizeStore } from "../store/useVidSizeStore";
import { formatBytes } from "../lib/smartGuard";

const NAV_ITEMS: Array<{
  id: NavTab;
  label: string;
  icon: typeof Layers;
}> = [
  { id: "queue", label: "Queue", icon: Layers },
  { id: "history", label: "History", icon: History },
  { id: "profiles", label: "Profiles", icon: SlidersHorizontal },
  { id: "settings", label: "Settings", icon: Settings },
];

export function Sidebar() {
  const activeTab = useVidSizeStore((s) => s.activeTab);
  const setActiveTab = useVidSizeStore((s) => s.setActiveTab);
  const stats = useVidSizeStore((s) => s.stats);
  const hardwareCaps = useVidSizeStore((s) => s.hardwareCaps);
  const queueCount = useVidSizeStore((s) => s.queue.length);
  const activeCount = useVidSizeStore(
    (s) => s.queue.filter((j) => j.status === "compressing").length,
  );
  const isDemoMode = useVidSizeStore((s) => s.isDemoMode);

  return (
    <>
      {/* Desktop Slim Glass Rail */}
      <aside className="hidden md:flex w-[228px] shrink-0 flex-col glass-panel rounded-2xl p-4 justify-between relative z-10">
        <div className="space-y-6">
          {/* Brand Emblem */}
          <div className="flex items-center gap-3 px-1">
            <div className="relative h-10 w-10 rounded-xl flex items-center justify-center bg-gradient-to-br from-[#f6de94] via-[#d4af37] to-[#9b7618] shadow-[0_6px_22px_rgba(212,175,55,0.34)] border border-[#fff2c6]/60">
              <span className="font-black text-sm tracking-tight text-[#08090c]">
                VS
              </span>
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="text-[15px] font-semibold tracking-tight text-[#f8f4ea]">
                  VidSize
                </span>
                {isDemoMode && (
                  <span className="text-[9px] font-semibold uppercase tracking-wider px-1.5 py-0.5 rounded-md bg-[#d4af37]/15 text-[#e5c158] border border-[#d4af37]/30">
                    Demo
                  </span>
                )}
              </div>
              <div className="flex items-center gap-1 text-[10px] text-[#34d399] font-medium mt-0.5">
                <ShieldCheck className="w-3 h-3 shrink-0" />
                <span className="truncate">Ed25519 Verified</span>
              </div>
            </div>
          </div>

          {/* Navigation */}
          <nav className="space-y-1.5" aria-label="Primary">
            {NAV_ITEMS.map(({ id, label, icon: Icon }) => {
              const isActive = activeTab === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setActiveTab(id)}
                  className={`w-full flex items-center justify-between px-3 py-2.5 rounded-xl text-[13px] font-medium transition-all cursor-pointer ${
                    isActive
                      ? "glass-card-active text-[#f6e29c]"
                      : "text-[#b6afa2] hover:text-[#f3efe6] hover:bg-white/[0.04] border border-transparent"
                  }`}
                >
                  <span className="flex items-center gap-2.5">
                    <Icon
                      className={`w-4 h-4 ${isActive ? "text-[#e5c158]" : "text-[#8e887b]"}`}
                    />
                    {label}
                  </span>
                  {id === "queue" && queueCount > 0 && (
                    <span
                      className={`text-[11px] font-semibold px-2 py-0.5 rounded-full ${
                        activeCount > 0
                          ? "bg-[#34d399]/20 text-[#34d399] border border-[#34d399]/35"
                          : isActive
                            ? "bg-[#d4af37]/20 text-[#f3d98b]"
                            : "bg-white/[0.06] text-[#a6a094]"
                      }`}
                    >
                      {activeCount > 0 ? `${activeCount} live` : queueCount}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        {/* Bottom Readouts */}
        <div className="space-y-2.5">
          {/* Lifetime Saved Emerald Card */}
          <div className="glass-emerald rounded-xl p-3">
            <div className="text-[10px] font-semibold uppercase tracking-[0.14em] text-[#6ee7b7]/80">
              Lifetime Saved
            </div>
            <div className="text-xl font-bold tracking-tight text-[#34d399] mt-0.5">
              {formatBytes(stats.total_saved_bytes)}
            </div>
            <div className="text-[11px] text-[#a7f3d0]/70 mt-0.5">
              {stats.jobs_completed} video
              {stats.jobs_completed === 1 ? "" : "s"} · avg{" "}
              {stats.avg_reduction_pct}% smaller
            </div>
          </div>

          {/* Hardware Acceleration Badge */}
          <div className="glass-panel-subtle rounded-xl p-2.5 flex items-start gap-2">
            <div className="h-7 w-7 rounded-lg bg-[#d4af37]/12 border border-[#d4af37]/25 flex items-center justify-center shrink-0 mt-0.5">
              <Cpu className="w-3.5 h-3.5 text-[#e5c158]" />
            </div>
            <div className="min-w-0">
              <div className="text-[10px] font-semibold uppercase tracking-[0.12em] text-[#a6a094]">
                HW Accel
              </div>
              <div className="text-[11.5px] font-medium text-[#f3efe6] truncate">
                {hardwareCaps.has_nvenc_hevc
                  ? "NVENC Ready"
                  : hardwareCaps.has_vaapi_hevc
                    ? "VAAPI Ready"
                    : hardwareCaps.has_qsv_hevc
                      ? "Intel QSV"
                      : hardwareCaps.has_amf_hevc
                        ? "AMD AMF"
                        : hardwareCaps.has_mediacodec_hevc
                          ? "MediaCodec"
                          : "CPU Fallback"}
              </div>
              <div className="text-[10px] text-[#8e887b] truncate">
                {hardwareCaps.summary}
              </div>
            </div>
          </div>
        </div>
      </aside>

      {/* Mobile / Android Bottom Glass Bar */}
      <nav
        aria-label="Mobile Navigation"
        className="md:hidden fixed bottom-3 left-3 right-3 z-40 glass-panel rounded-2xl px-2 py-1.5 flex items-center justify-around"
      >
        {NAV_ITEMS.map(({ id, label, icon: Icon }) => {
          const isActive = activeTab === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => setActiveTab(id)}
              className={`flex flex-col items-center gap-0.5 px-3 py-1.5 rounded-xl text-[10.5px] font-medium transition-colors cursor-pointer ${
                isActive
                  ? "text-[#f3d98b] bg-[#d4af37]/14"
                  : "text-[#9f988b]"
              }`}
            >
              <Icon className="w-4 h-4" />
              <span>{label}</span>
            </button>
          );
        })}
      </nav>
    </>
  );
}
