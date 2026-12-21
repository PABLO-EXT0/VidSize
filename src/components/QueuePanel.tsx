import {
  AlertTriangle,
  CheckCircle2,
  Film,
  Pause,
  Play,
  Search,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { useMemo } from "react";
import { useVidSizeStore } from "../store/useVidSizeStore";
import {
  filterQueueJobs,
  formatBytes,
  formatDuration,
  formatEta,
  formatResolutionLabel,
} from "../lib/smartGuard";
import type {
  CodecFilter,
  ProfileFilter,
  QueueJob,
  StatusFilter,
} from "../types/vidsize";

const STATUS_PILLS: Array<{ id: StatusFilter; label: string }> = [
  { id: "all", label: "All" },
  { id: "ready", label: "Ready" },
  { id: "active", label: "Active" },
  { id: "success", label: "Success" },
  { id: "not_ready", label: "Not Ready" },
];

export function QueuePanel() {
  const queue = useVidSizeStore((s) => s.queue);
  const selectedJobId = useVidSizeStore((s) => s.selectedJobId);
  const selectJob = useVidSizeStore((s) => s.selectJob);
  const searchQuery = useVidSizeStore((s) => s.searchQuery);
  const setSearchQuery = useVidSizeStore((s) => s.setSearchQuery);
  const statusFilter = useVidSizeStore((s) => s.statusFilter);
  const setStatusFilter = useVidSizeStore((s) => s.setStatusFilter);
  const codecFilter = useVidSizeStore((s) => s.codecFilter);
  const setCodecFilter = useVidSizeStore((s) => s.setCodecFilter);
  const profileFilter = useVidSizeStore((s) => s.profileFilter);
  const setProfileFilter = useVidSizeStore((s) => s.setProfileFilter);

  const pauseJob = useVidSizeStore((s) => s.pauseJob);
  const resumeJob = useVidSizeStore((s) => s.resumeJob);
  const cancelJob = useVidSizeStore((s) => s.cancelJob);
  const removeJob = useVidSizeStore((s) => s.removeJob);

  const filtered = useMemo(
    () =>
      filterQueueJobs(queue, {
        search: searchQuery,
        status: statusFilter,
        codec: codecFilter,
        profile: profileFilter,
      }),
    [queue, searchQuery, statusFilter, codecFilter, profileFilter],
  );

  return (
    <section className="glass-panel rounded-2xl p-4 flex flex-col min-h-0 flex-1">
      {/* Search + Dropdown Filters */}
      <div className="flex flex-col gap-3 mb-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative flex-1 min-w-[180px]">
            <Search className="w-3.5 h-3.5 text-[#8e887b] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search videos, codec, or path..."
              className="w-full bg-black/35 border border-white/[0.1] focus:border-[#d4af37]/50 rounded-xl pl-9 pr-3 py-2 text-[12.5px] text-[#f3efe6] placeholder:text-[#7c766a] outline-none transition-colors"
            />
          </div>

          <select
            aria-label="Filter by codec"
            value={codecFilter}
            onChange={(e) => setCodecFilter(e.target.value as CodecFilter)}
            className="bg-black/35 border border-white/[0.1] focus:border-[#d4af37]/50 rounded-xl px-2.5 py-2 text-[12px] text-[#e6dfd2] outline-none cursor-pointer"
          >
            <option value="all" className="bg-[#0e1017]">
              All Codecs
            </option>
            <option value="hevc" className="bg-[#0e1017]">
              HEVC (H.265)
            </option>
            <option value="h264" className="bg-[#0e1017]">
              H.264
            </option>
            <option value="av1" className="bg-[#0e1017]">
              AV1
            </option>
          </select>

          <select
            aria-label="Filter by profile"
            value={profileFilter}
            onChange={(e) => setProfileFilter(e.target.value as ProfileFilter)}
            className="bg-black/35 border border-white/[0.1] focus:border-[#d4af37]/50 rounded-xl px-2.5 py-2 text-[12px] text-[#e6dfd2] outline-none cursor-pointer"
          >
            <option value="all" className="bg-[#0e1017]">
              All Profiles
            </option>
            <option value="large" className="bg-[#0e1017]">
              Large
            </option>
            <option value="medium" className="bg-[#0e1017]">
              Medium
            </option>
            <option value="small" className="bg-[#0e1017]">
              Small
            </option>
            <option value="custom" className="bg-[#0e1017]">
              Target MB
            </option>
          </select>
        </div>

        {/* Status Filter Pills */}
        <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
          {STATUS_PILLS.map((pill) => {
            const active = statusFilter === pill.id;
            return (
              <button
                key={pill.id}
                type="button"
                onClick={() => setStatusFilter(pill.id)}
                className={`px-3 py-1 rounded-full text-[11.5px] font-medium whitespace-nowrap transition-all cursor-pointer border ${
                  active
                    ? "bg-[#d4af37]/18 text-[#f6e29c] border-[#d4af37]/45"
                    : "bg-white/[0.03] text-[#a0998b] border-white/[0.07] hover:bg-white/[0.07] hover:text-[#f3efe6]"
                }`}
              >
                {pill.label}
              </button>
            );
          })}
          <span className="ml-auto text-[11px] text-[#8e887b] whitespace-nowrap pl-2">
            {filtered.length} of {queue.length}
          </span>
        </div>
      </div>

      {/* Queue List */}
      <div className="flex-1 overflow-y-auto obsidian-scroll space-y-2.5 pr-1">
        {filtered.length === 0 ? (
          <div className="h-44 rounded-xl border border-dashed border-[#d4af37]/20 flex flex-col items-center justify-center text-center p-4">
            <Film className="w-7 h-7 text-[#d4af37]/45 mb-2" />
            <div className="text-[13px] font-medium text-[#d8d1c3]">
              No videos match your current view
            </div>
            <div className="text-[11.5px] text-[#8e887b] mt-0.5">
              Drop files above or clear your search/filter pills.
            </div>
          </div>
        ) : (
          filtered.map((job) => (
            <QueueCard
              key={job.id}
              job={job}
              selected={job.id === selectedJobId}
              onSelect={() => selectJob(job.id)}
              onPause={() => void pauseJob(job.id)}
              onResume={() => void resumeJob(job.id)}
              onCancel={() => void cancelJob(job.id)}
              onRemove={() => void removeJob(job.id)}
            />
          ))
        )}
      </div>
    </section>
  );
}

interface QueueCardProps {
  job: QueueJob;
  selected: boolean;
  onSelect: () => void;
  onPause: () => void;
  onResume: () => void;
  onCancel: () => void;
  onRemove: () => void;
}

function QueueCard({
  job,
  selected,
  onSelect,
  onPause,
  onResume,
  onCancel,
  onRemove,
}: QueueCardProps) {
  const isRisk =
    job.status === "not_ready" ||
    job.status === "failed" ||
    job.status === "cancelled";
  const isSuccess = job.status === "success";
  const isCompressing = job.status === "compressing";
  const isPaused = job.status === "paused";
  const isActive = isCompressing || isPaused || job.status === "queued";

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onSelect}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") onSelect();
      }}
      className={`rounded-xl p-3 transition-all cursor-pointer group ${
        selected
          ? "glass-card-active"
          : "glass-panel-subtle hover:border-[#d4af37]/30"
      }`}
    >
      <div className="flex items-start justify-between gap-2.5">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-[13px] font-semibold text-[#f8f4ea] truncate">
              {job.media.file_name}
            </span>
            {job.media.is_10bit_hdr && (
              <span className="text-[9.5px] font-semibold px-1.5 py-0.5 rounded bg-[#d4af37]/15 text-[#f3d98b] border border-[#d4af37]/30 shrink-0">
                10-bit HDR
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-[#9b9487] mt-1">
            <span>
              {formatResolutionLabel(job.media.width, job.media.height)}
            </span>
            <span>·</span>
            <span>{Math.round(job.media.fps)} fps</span>
            <span>·</span>
            <span>{formatDuration(job.media.duration_sec)}</span>
            <span>·</span>
            <span>{formatBytes(job.media.size_bytes)}</span>
            <span>→</span>
            <span className="text-[#f3efe6] font-medium">
              {formatBytes(
                job.output_size_bytes ?? job.plan.estimated_output_bytes,
              )}
            </span>
          </div>
        </div>

        <StatusBadge status={job.status} />
      </div>

      {/* Progress bar when active or completed */}
      {(isActive || isSuccess) && (
        <div className="mt-2.5">
          <div className="h-1.5 w-full rounded-full bg-white/[0.08] overflow-hidden">
            <div
              className={`h-full rounded-full transition-all duration-200 ${
                isSuccess
                  ? "bg-[#34d399]"
                  : "bg-gradient-to-r from-[#d4af37] via-[#f3d98b] to-[#34d399]"
              }`}
              style={{ width: `${Math.max(2, job.progress_pct)}%` }}
            />
          </div>
          <div className="flex items-center justify-between text-[10.5px] mt-1">
            <span className={isSuccess ? "text-[#34d399]" : "text-[#e5c158]"}>
              {isSuccess
                ? `Done · saved ${Math.max(0, job.plan.reduction_pct)}%`
                : isPaused
                  ? `Paused at ${Math.round(job.progress_pct)}%`
                  : job.status === "queued"
                    ? "Queued for encoder..."
                    : `${Math.round(job.progress_pct)}% · ${job.speed_label ?? "—"}`}
            </span>
            {!isSuccess && (
              <span className="text-[#8e887b]">
                ETA {formatEta(job.eta_sec)}
              </span>
            )}
          </div>
        </div>
      )}

      {/* Meta Row & Controls */}
      <div className="flex items-center justify-between mt-2.5 pt-2 border-t border-white/[0.06]">
        <div className="flex items-center gap-1.5">
          <span className="text-[10px] font-medium uppercase tracking-wider px-1.5 py-0.5 rounded bg-white/[0.05] text-[#cfc7b8]">
            {job.options.codec}
          </span>
          <span className="text-[10px] font-medium uppercase tracking-wider px-1.5 py-0.5 rounded bg-white/[0.05] text-[#cfc7b8]">
            {job.options.profile === "custom"
              ? `${job.options.custom_target_mb ?? 25} MB`
              : job.options.profile}
          </span>
          {job.options.apply_smart_downscale && (
            <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-[#34d399]/14 text-[#6ee7b7]">
              1080p Fix
            </span>
          )}
          {!isRisk && !isActive && !isSuccess && job.plan.reduction_pct > 0 && (
            <span className="text-[10.5px] font-semibold text-[#34d399]">
              -{job.plan.reduction_pct}%
            </span>
          )}
        </div>

        <div
          className="flex items-center gap-1"
          onClick={(e) => e.stopPropagation()}
        >
          {isCompressing && (
            <button
              type="button"
              title="Pause"
              onClick={onPause}
              className="p-1.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.12] text-[#e5c158] transition-colors cursor-pointer"
            >
              <Pause className="w-3.5 h-3.5" />
            </button>
          )}
          {isPaused && (
            <button
              type="button"
              title="Resume"
              onClick={onResume}
              className="p-1.5 rounded-lg bg-[#34d399]/15 hover:bg-[#34d399]/25 text-[#34d399] transition-colors cursor-pointer"
            >
              <Play className="w-3.5 h-3.5" />
            </button>
          )}
          {isActive && (
            <button
              type="button"
              title="Cancel"
              onClick={onCancel}
              className="p-1.5 rounded-lg bg-[#f87171]/12 hover:bg-[#f87171]/24 text-[#f87171] transition-colors cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
          <button
            type="button"
            title="Remove from queue"
            onClick={onRemove}
            className="p-1.5 rounded-lg bg-transparent hover:bg-white/[0.08] text-[#8e887b] hover:text-[#f87171] transition-colors cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
}

function StatusBadge({ status }: { status: QueueJob["status"] }) {
  if (status === "ready") {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-semibold bg-[#34d399]/15 text-[#34d399] border border-[#34d399]/30 shrink-0">
        <CheckCircle2 className="w-3 h-3" />
        Ready
      </span>
    );
  }
  if (status === "success") {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-semibold bg-[#34d399]/20 text-[#6ee7b7] border border-[#34d399]/40 shrink-0">
        <Sparkles className="w-3 h-3" />
        Success
      </span>
    );
  }
  if (status === "compressing" || status === "queued" || status === "paused") {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-semibold bg-[#d4af37]/18 text-[#f3d98b] border border-[#d4af37]/38 shrink-0">
        {status === "paused"
          ? "Paused"
          : status === "queued"
            ? "Queued"
            : "Active"}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-semibold bg-[#f87171]/15 text-[#f87171] border border-[#f87171]/35 shrink-0">
      <AlertTriangle className="w-3 h-3" />
      {status === "failed"
        ? "Failed"
        : status === "cancelled"
          ? "Cancelled"
          : "Not Ready"}
    </span>
  );
}
