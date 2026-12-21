import { useMemo, useState } from "react";
import { FolderOpen, History, Search, Trash2 } from "lucide-react";
import { useVidSizeStore } from "../store/useVidSizeStore";
import { filterHistoryEntries, formatBytes, formatDuration } from "../lib/smartGuard";
import { openPathInExplorer } from "../lib/tauri";

export function HistoryView() {
  const history = useVidSizeStore((s) => s.history);
  const stats = useVidSizeStore((s) => s.stats);
  const clearAllHistory = useVidSizeStore((s) => s.clearAllHistory);
  const showToast = useVidSizeStore((s) => s.showToast);
  const [query, setQuery] = useState("");

  const filtered = useMemo(
    () => filterHistoryEntries(history, query),
    [history, query],
  );

  const handleOpenFolder = async (path: string) => {
    try {
      await openPathInExplorer(path);
    } catch {
      showToast("info", `Output path: ${path}`);
    }
  };

  return (
    <div className="flex flex-col gap-4 h-full min-h-0">
      {/* Header & Lifetime Stats */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="glass-emerald rounded-2xl p-4">
          <div className="text-[10.5px] font-semibold uppercase tracking-[0.14em] text-[#6ee7b7]/80">
            Total Storage Saved
          </div>
          <div className="text-2xl font-bold text-[#34d399] mt-1">
            {formatBytes(stats.total_saved_bytes)}
          </div>
        </div>
        <div className="glass-panel rounded-2xl p-4">
          <div className="text-[10.5px] font-semibold uppercase tracking-[0.14em] text-[#a6a094]">
            Completed Jobs
          </div>
          <div className="text-2xl font-bold text-[#f8f4ea] mt-1">
            {stats.jobs_completed}
          </div>
        </div>
        <div className="glass-panel rounded-2xl p-4">
          <div className="text-[10.5px] font-semibold uppercase tracking-[0.14em] text-[#a6a094]">
            Average Reduction
          </div>
          <div className="text-2xl font-bold gold-text mt-1">
            {stats.avg_reduction_pct}%
          </div>
        </div>
      </div>

      {/* History Log Panel */}
      <div className="glass-panel rounded-2xl p-4 flex flex-col flex-1 min-h-0">
        <div className="flex flex-wrap items-center justify-between gap-2.5 mb-3">
          <div className="relative flex-1 min-w-[200px]">
            <Search className="w-3.5 h-3.5 text-[#8e887b] absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search completed compressions..."
              className="w-full bg-black/35 border border-white/[0.1] focus:border-[#d4af37]/50 rounded-xl pl-9 pr-3 py-2 text-[12.5px] text-[#f3efe6] placeholder:text-[#7c766a] outline-none"
            />
          </div>
          {history.length > 0 && (
            <button
              type="button"
              onClick={() => void clearAllHistory()}
              className="px-3 py-2 rounded-xl text-[12px] font-medium bg-[#f87171]/10 hover:bg-[#f87171]/20 border border-[#f87171]/30 text-[#fca5a5] flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Clear History
            </button>
          )}
        </div>

        <div className="flex-1 overflow-y-auto obsidian-scroll space-y-2 pr-1">
          {filtered.length === 0 ? (
            <div className="h-44 rounded-xl border border-dashed border-[#d4af37]/20 flex flex-col items-center justify-center text-center p-4">
              <History className="w-7 h-7 text-[#d4af37]/45 mb-2" />
              <div className="text-[13px] font-medium text-[#d8d1c3]">
                No compression history yet
              </div>
              <div className="text-[11.5px] text-[#8e887b] mt-0.5">
                Completed jobs and storage savings will appear here.
              </div>
            </div>
          ) : (
            filtered.map((entry) => (
              <div
                key={entry.id}
                className="glass-panel-subtle rounded-xl p-3.5 flex flex-wrap items-center justify-between gap-3"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="text-[13px] font-semibold text-[#f8f4ea] truncate">
                      {entry.file_name}
                    </span>
                    <span className="text-[10px] font-semibold uppercase px-1.5 py-0.5 rounded bg-white/[0.06] text-[#d9d2c4]">
                      {entry.codec}
                    </span>
                    <span className="text-[10px] font-medium uppercase px-1.5 py-0.5 rounded bg-[#d4af37]/14 text-[#f3d98b]">
                      {entry.profile}
                    </span>
                  </div>
                  <div className="text-[11.5px] text-[#9b9487] mt-1 flex flex-wrap items-center gap-x-2">
                    <span>{formatBytes(entry.original_size_bytes)}</span>
                    <span>→</span>
                    <span className="text-[#f3efe6] font-medium">
                      {formatBytes(entry.compressed_size_bytes)}
                    </span>
                    <span>·</span>
                    <span className="text-[#34d399] font-semibold">
                      -{entry.reduction_pct}% ({formatBytes(entry.saved_bytes)})
                    </span>
                    <span>·</span>
                    <span>{entry.encoder}</span>
                    <span>·</span>
                    <span>{formatDuration(entry.duration_sec)}</span>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => void handleOpenFolder(entry.output_path)}
                  className="px-3 py-1.5 rounded-lg text-[11.5px] font-medium bg-white/[0.05] hover:bg-white/[0.11] border border-white/[0.1] text-[#e6dfd2] flex items-center gap-1.5 transition-colors cursor-pointer shrink-0"
                >
                  <FolderOpen className="w-3.5 h-3.5 text-[#e5c158]" />
                  Open Folder
                </button>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
