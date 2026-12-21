import {
  AlertTriangle,
  CheckCircle2,
  Cpu,
  Download,
  FolderOpen,
  RefreshCw,
  ShieldCheck,
} from "lucide-react";
import { useVidSizeStore } from "../store/useVidSizeStore";
import { isTauriRuntime, pickFolderDialog } from "../lib/tauri";

export function SettingsView() {
  const settings = useVidSizeStore((s) => s.settings);
  const updateSettings = useVidSizeStore((s) => s.updateSettings);
  const hardwareCaps = useVidSizeStore((s) => s.hardwareCaps);
  const updateInfo = useVidSizeStore((s) => s.updateInfo);
  const checkingUpdates = useVidSizeStore((s) => s.checkingUpdates);
  const installingUpdate = useVidSizeStore((s) => s.installingUpdate);
  const checkForUpdates = useVidSizeStore((s) => s.checkForUpdates);
  const triggerInstallUpdate = useVidSizeStore((s) => s.triggerInstallUpdate);

  const handlePickOutputDir = async () => {
    if (isTauriRuntime()) {
      const folder = await pickFolderDialog();
      if (folder) await updateSettings({ output_dir: folder });
    }
  };

  return (
    <div className="flex flex-col gap-4 overflow-y-auto obsidian-scroll pr-1 pb-2">
      {/* Output & Safety */}
      <div className="glass-panel rounded-2xl p-5 space-y-4">
        <div>
          <h2 className="text-[15px] font-semibold text-[#f8f4ea]">
            Output & Safety Controls
          </h2>
          <p className="text-[12px] text-[#9b9487] mt-0.5">
            VidSize writes non-destructive copies by default so your original
            files stay safe.
          </p>
        </div>

        {/* Output Folder Picker */}
        <div className="glass-panel-subtle rounded-xl p-3.5 flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="text-[12px] font-medium text-[#e6dfd2]">
              Output Folder
            </div>
            <input
              type="text"
              value={settings.output_dir}
              onChange={(e) =>
                void updateSettings({ output_dir: e.target.value })
              }
              className="w-full mt-1 bg-black/35 border border-white/[0.1] rounded-lg px-2.5 py-1.5 text-[12px] text-[#f3efe6] outline-none focus:border-[#d4af37]/50"
            />
          </div>
          <button
            type="button"
            onClick={() => void handlePickOutputDir()}
            className="px-3 py-2 rounded-xl text-[12px] font-medium bg-white/[0.06] hover:bg-white/[0.11] border border-[#d4af37]/25 text-[#f3efe6] flex items-center gap-1.5 cursor-pointer shrink-0"
          >
            <FolderOpen className="w-3.5 h-3.5 text-[#e5c158]" />
            Browse
          </button>
        </div>

        {/* Delete Original Opt-in Toggle */}
        <div
          className={`rounded-xl p-3.5 border transition-colors ${
            settings.delete_original_after_verify
              ? "glass-crimson"
              : "glass-panel-subtle"
          }`}
        >
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="text-[12.5px] font-semibold text-[#f8f4ea] flex items-center gap-1.5">
                {settings.delete_original_after_verify && (
                  <AlertTriangle className="w-4 h-4 text-[#f87171]" />
                )}
                Delete Original After Verified Output
              </div>
              <p className="text-[11.5px] text-[#b5aea0] mt-1 leading-relaxed">
                Opt-in only. Deletes source video strictly after the compressed
                output exists, is non-empty, and passes{" "}
                <code className="text-[#f3d98b]">ffprobe</code> verification.
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={settings.delete_original_after_verify}
              onClick={() =>
                void updateSettings({
                  delete_original_after_verify:
                    !settings.delete_original_after_verify,
                })
              }
              className={`w-10 h-5 rounded-full transition-colors relative shrink-0 cursor-pointer mt-0.5 ${
                settings.delete_original_after_verify
                  ? "bg-[#f87171]"
                  : "bg-white/15"
              }`}
            >
              <span
                className={`absolute top-0.5 h-4 w-4 rounded-full bg-[#090a0d] transition-transform ${
                  settings.delete_original_after_verify
                    ? "left-[22px]"
                    : "left-0.5"
                }`}
              />
            </button>
          </div>
        </div>

        {/* Queue Concurrency Slider */}
        <div className="glass-panel-subtle rounded-xl p-3.5">
          <div className="flex items-center justify-between mb-2">
            <div>
              <div className="text-[12.5px] font-medium text-[#f3efe6]">
                Queue Concurrency
              </div>
              <div className="text-[11px] text-[#9b9487]">
                Simultaneous FFmpeg encode sessions
              </div>
            </div>
            <span className="text-[13px] font-bold text-[#f3d98b]">
              {settings.concurrency} job{settings.concurrency === 1 ? "" : "s"}
            </span>
          </div>
          <input
            type="range"
            min={1}
            max={4}
            step={1}
            value={settings.concurrency}
            onChange={(e) =>
              void updateSettings({ concurrency: Number(e.target.value) })
            }
            className="gold-slider w-full"
          />
          <div className="flex justify-between text-[10px] text-[#8e887b] mt-1">
            <span>1 (Quiet)</span>
            <span>2 (Balanced)</span>
            <span>3</span>
            <span>4 (Max)</span>
          </div>
        </div>
      </div>

      {/* Hardware Acceleration Readout */}
      <div className="glass-panel rounded-2xl p-5">
        <div className="flex items-center gap-2 text-[14px] font-semibold text-[#f8f4ea]">
          <Cpu className="w-4 h-4 text-[#e5c158]" />
          Hardware Acceleration
        </div>
        <p className="text-[12px] text-[#9b9487] mt-1">
          {hardwareCaps.summary} · Platform: {hardwareCaps.platform}
        </p>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mt-3">
          {[
            { label: "NVENC HEVC", ok: hardwareCaps.has_nvenc_hevc },
            { label: "NVENC H.264", ok: hardwareCaps.has_nvenc_h264 },
            { label: "NVENC AV1", ok: hardwareCaps.has_nvenc_av1 },
            { label: "VAAPI HEVC", ok: hardwareCaps.has_vaapi_hevc },
            { label: "Intel QSV", ok: hardwareCaps.has_qsv_hevc },
            { label: "AMD AMF", ok: hardwareCaps.has_amf_hevc },
            { label: "MediaCodec", ok: hardwareCaps.has_mediacodec_hevc },
            { label: "FFmpeg", ok: hardwareCaps.has_ffmpeg },
          ].map((cap) => (
            <div
              key={cap.label}
              className="glass-panel-subtle rounded-xl px-3 py-2 flex items-center justify-between gap-2"
            >
              <span className="text-[11.5px] text-[#cfc7b8] truncate">
                {cap.label}
              </span>
              <span
                className={`h-2 w-2 rounded-full shrink-0 ${
                  cap.ok
                    ? "bg-[#34d399] shadow-[0_0_8px_rgba(52,211,153,0.65)]"
                    : "bg-white/15"
                }`}
              />
            </div>
          ))}
        </div>
      </div>

      {/* Ed25519 Signed Updater Card */}
      <div className="glass-panel rounded-2xl p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 text-[14px] font-semibold text-[#f8f4ea]">
              <ShieldCheck className="w-4 h-4 text-[#34d399]" />
              Ed25519-Signed Updates
            </div>
            <p className="text-[12px] text-[#9b9487] mt-0.5">
              Verifies cryptographic minisign signatures before installing any
              release from <code className="text-[#f3d98b]">vidsize-channel</code>.
            </p>
          </div>
          <button
            type="button"
            disabled={checkingUpdates}
            onClick={() => void checkForUpdates()}
            className="px-3.5 py-2 rounded-xl text-[12px] font-semibold bg-white/[0.06] hover:bg-white/[0.11] border border-[#d4af37]/30 text-[#f3efe6] flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 text-[#e5c158] ${checkingUpdates ? "animate-spin" : ""}`}
            />
            {checkingUpdates ? "Checking..." : "Check for Updates"}
          </button>
        </div>

        {updateInfo && (
          <div
            className={`mt-4 rounded-xl p-3.5 border ${
              updateInfo.error
                ? "glass-crimson"
                : updateInfo.update_available
                  ? "glass-emerald"
                  : "glass-panel-subtle"
            }`}
          >
            {updateInfo.error ? (
              <div className="text-[12px] text-[#fca5a5]">
                Update check failed: {updateInfo.error}
              </div>
            ) : (
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <CheckCircle2 className="w-4 h-4 text-[#34d399]" />
                    <span className="text-[13px] font-semibold text-[#f8f4ea]">
                      {updateInfo.update_available
                        ? `Version ${updateInfo.latest_version} available`
                        : `You're up to date (v${updateInfo.current_version})`}
                    </span>
                    {updateInfo.signature_verified && (
                      <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-[#34d399]/20 text-[#6ee7b7] border border-[#34d399]/35">
                        Signature Verified
                      </span>
                    )}
                  </div>
                  {updateInfo.update_available && (
                    <button
                      type="button"
                      disabled={installingUpdate}
                      onClick={() => void triggerInstallUpdate()}
                      className="gold-cta px-3 py-1.5 rounded-lg text-[11.5px] font-bold flex items-center gap-1.5 cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5" />
                      {installingUpdate ? "Installing..." : "Install Update"}
                    </button>
                  )}
                </div>
                {updateInfo.release_notes && (
                  <pre className="whitespace-pre-wrap font-sans text-[11.5px] text-[#d9d2c4]/90 leading-relaxed bg-black/25 rounded-lg p-2.5 border border-white/[0.06]">
                    {updateInfo.release_notes}
                  </pre>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
