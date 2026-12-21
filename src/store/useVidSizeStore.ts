import { create } from "zustand";
import type {
  AppSettings,
  AppStats,
  CodecFilter,
  HardwareCaps,
  HistoryEntry,
  JobOptions,
  MediaInfo,
  NavTab,
  ProfileFilter,
  QueueJob,
  StatusFilter,
  UpdateInfo,
} from "../types/vidsize";
import {
  deriveIdleJobStatus,
  evaluateSmartGuard,
  formatResolutionLabel,
} from "../lib/smartGuard";
import {
  DEFAULT_SETTINGS,
  DEMO_HARDWARE_CAPS,
  buildDemoJobs,
  cancelJob as tauriCancelJob,
  checkUpdates as tauriCheckUpdates,
  clearHistory as tauriClearHistory,
  computeStatsFromHistory,
  enqueueJobs as tauriEnqueueJobs,
  generatePreviewFrames,
  getHardwareCaps,
  getHistory,
  getSettings,
  getStats,
  installUpdate as tauriInstallUpdate,
  isTauriRuntime,
  pauseJob as tauriPauseJob,
  probeFiles,
  removeJob as tauriRemoveJob,
  resumeJob as tauriResumeJob,
  saveSettings as tauriSaveSettings,
  startQueue as tauriStartQueue,
  subscribeTauriEvents,
} from "../lib/tauri";

const demoTimers = new Map<string, ReturnType<typeof setInterval>>();

function clearDemoTimer(jobId: string) {
  const existing = demoTimers.get(jobId);
  if (existing) {
    clearInterval(existing);
    demoTimers.delete(jobId);
  }
}

export interface ToastNotice {
  id: string;
  kind: "success" | "info" | "warning" | "error";
  message: string;
}

interface VidSizeState {
  initialized: boolean;
  isDemoMode: boolean;
  activeTab: NavTab;
  hardwareCaps: HardwareCaps;
  settings: AppSettings;
  queue: QueueJob[];
  selectedJobId: string | null;
  history: HistoryEntry[];
  stats: AppStats;
  updateInfo: UpdateInfo | null;
  checkingUpdates: boolean;
  installingUpdate: boolean;
  generatingPreviewId: string | null;

  // Filters
  searchQuery: string;
  statusFilter: StatusFilter;
  codecFilter: CodecFilter;
  profileFilter: ProfileFilter;

  // Toast
  toast: ToastNotice | null;

  // Actions
  init: () => Promise<void>;
  setActiveTab: (tab: NavTab) => void;
  setSearchQuery: (q: string) => void;
  setStatusFilter: (status: StatusFilter) => void;
  setCodecFilter: (codec: CodecFilter) => void;
  setProfileFilter: (profile: ProfileFilter) => void;
  selectJob: (id: string | null) => void;
  showToast: (kind: ToastNotice["kind"], message: string) => void;
  dismissToast: () => void;

  // Queue & job mutations
  addPaths: (paths: string[]) => Promise<void>;
  addDemoSamples: () => void;
  updateJobOptions: (jobId: string, patch: Partial<JobOptions>) => void;
  applySmartFix: (jobId: string) => void;
  compressJob: (jobId: string) => Promise<void>;
  compressAllReady: () => Promise<void>;
  pauseJob: (jobId: string) => Promise<void>;
  resumeJob: (jobId: string) => Promise<void>;
  cancelJob: (jobId: string) => Promise<void>;
  removeJob: (jobId: string) => Promise<void>;
  refreshPreviewFrames: (jobId: string) => Promise<void>;

  // History / Settings / Updater
  clearAllHistory: () => Promise<void>;
  updateSettings: (patch: Partial<AppSettings>) => Promise<void>;
  checkForUpdates: () => Promise<void>;
  triggerInstallUpdate: () => Promise<void>;
}

export const useVidSizeStore = create<VidSizeState>((set, get) => ({
  initialized: false,
  isDemoMode: !isTauriRuntime(),
  activeTab: "queue",
  hardwareCaps: DEMO_HARDWARE_CAPS,
  settings: DEFAULT_SETTINGS,
  queue: [],
  selectedJobId: null,
  history: [],
  stats: computeStatsFromHistory([]),
  updateInfo: null,
  checkingUpdates: false,
  installingUpdate: false,
  generatingPreviewId: null,

  searchQuery: "",
  statusFilter: "all",
  codecFilter: "all",
  profileFilter: "all",

  toast: null,

  init: async () => {
    if (get().initialized) return;
    const [hardwareCaps, settings, history] = await Promise.all([
      getHardwareCaps(),
      getSettings(),
      getHistory(),
    ]);
    const stats = await getStats(history);
    const demoMode = !isTauriRuntime();
    const initialQueue = demoMode ? buildDemoJobs(hardwareCaps, settings) : [];

    set({
      initialized: true,
      isDemoMode: demoMode,
      hardwareCaps,
      settings,
      history,
      stats,
      queue: initialQueue,
      selectedJobId: initialQueue[0]?.id ?? null,
    });

    if (!demoMode) {
      await subscribeTauriEvents({
        onProgress: ({ job_id, progress_pct, speed_label, eta_sec }) => {
          set((state) => ({
            queue: state.queue.map((job) =>
              job.id === job_id
                ? {
                    ...job,
                    status: "compressing",
                    progress_pct: Math.max(0, Math.min(100, progress_pct)),
                    speed_label,
                    eta_sec,
                  }
                : job,
            ),
          }));
        },
        onStatus: ({
          job_id,
          status,
          output_path,
          output_size_bytes,
          error_message,
        }) => {
          const prevJob = get().queue.find((j) => j.id === job_id);
          set((state) => ({
            queue: state.queue.map((job) =>
              job.id === job_id
                ? {
                    ...job,
                    status,
                    progress_pct: status === "success" ? 100 : job.progress_pct,
                    output_path: output_path ?? job.output_path,
                    output_size_bytes:
                      output_size_bytes ?? job.output_size_bytes,
                    error_message,
                  }
                : job,
            ),
          }));

          if (status === "success" && prevJob) {
            void getHistory().then(async (freshHistory) => {
              const freshStats = await getStats(freshHistory);
              set({ history: freshHistory, stats: freshStats });
            });
            get().showToast(
              "success",
              `Compressed ${prevJob.media.file_name}`,
            );
          } else if (status === "failed" && prevJob) {
            get().showToast(
              "error",
              error_message || `Failed to compress ${prevJob.media.file_name}`,
            );
          }
        },
      });
    }
  },

  setActiveTab: (tab) => set({ activeTab: tab }),
  setSearchQuery: (searchQuery) => set({ searchQuery }),
  setStatusFilter: (statusFilter) => set({ statusFilter }),
  setCodecFilter: (codecFilter) => set({ codecFilter }),
  setProfileFilter: (profileFilter) => set({ profileFilter }),
  selectJob: (selectedJobId) => set({ selectedJobId }),

  showToast: (kind, message) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    set({ toast: { id, kind, message } });
    setTimeout(() => {
      if (get().toast?.id === id) {
        set({ toast: null });
      }
    }, 3600);
  },

  dismissToast: () => set({ toast: null }),

  addPaths: async (paths) => {
    if (!paths.length) return;
    const { hardwareCaps, settings } = get();
    try {
      const probed = await probeFiles(paths);
      const now = Date.now();
      const newJobs: QueueJob[] = probed.map((media: MediaInfo, idx) => {
        const options: JobOptions = {
          profile: settings.default_profile,
          custom_target_mb: 25,
          codec: settings.default_codec,
          audio_mode: "keep",
          apply_smart_downscale: false,
          output_dir: settings.output_dir,
          delete_original_after_verify: settings.delete_original_after_verify,
        };
        const plan = evaluateSmartGuard(media, options, hardwareCaps);
        return {
          id: `job-${now}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
          media,
          options,
          plan,
          status: deriveIdleJobStatus(plan),
          progress_pct: 0,
          added_at: now + idx,
        };
      });

      set((state) => ({
        queue: [...newJobs, ...state.queue],
        selectedJobId: newJobs[0]?.id ?? state.selectedJobId,
      }));
      get().showToast(
        "success",
        `Added ${newJobs.length} video${newJobs.length === 1 ? "" : "s"} to queue`,
      );
    } catch (err) {
      get().showToast(
        "error",
        err instanceof Error ? err.message : "Could not probe selected files",
      );
    }
  },

  addDemoSamples: () => {
    const { hardwareCaps, settings } = get();
    const samples = buildDemoJobs(hardwareCaps, settings).map((j, i) => ({
      ...j,
      id: `sample-${Date.now()}-${i}`,
      media: {
        ...j.media,
        file_name: `${j.media.file_name.replace(/\.(\w+)$/, "")}_copy.$1`,
      },
    }));
    set((state) => ({
      queue: [...samples.slice(0, 2), ...state.queue],
      selectedJobId: samples[0]?.id ?? state.selectedJobId,
    }));
    get().showToast("info", "Added 2 sample clips to preview queue");
  },

  updateJobOptions: (jobId, patch) => {
    const { hardwareCaps } = get();
    set((state) => ({
      queue: state.queue.map((job) => {
        if (job.id !== jobId) return job;
        const nextOptions: JobOptions = { ...job.options, ...patch };
        const nextPlan = evaluateSmartGuard(
          job.media,
          nextOptions,
          hardwareCaps,
        );
        const isActive =
          job.status === "compressing" ||
          job.status === "queued" ||
          job.status === "paused";
        const nextStatus =
          isActive || job.status === "success"
            ? job.status
            : deriveIdleJobStatus(nextPlan);
        return {
          ...job,
          options: nextOptions,
          plan: nextPlan,
          status: nextStatus,
        };
      }),
    }));
  },

  applySmartFix: (jobId) => {
    const job = get().queue.find((j) => j.id === jobId);
    if (!job) return;
    if (job.plan.guard_status === "quality_risk_downscale") {
      if (job.plan.suggested_height === 1080) {
        get().updateJobOptions(jobId, { apply_smart_downscale: true });
        get().showToast("success", "Smart Fix applied: 1080p Lanczos downscale");
      } else {
        get().updateJobOptions(jobId, {
          profile: job.plan.suggested_profile ?? "medium",
        });
        get().showToast("success", "Smart Fix applied: switched to safe profile");
      }
    } else if (job.plan.guard_status === "not_ready_already_compressed") {
      get().showToast(
        "warning",
        "Already optimal — skipping avoids quality loss",
      );
    }
  },

  compressJob: async (jobId) => {
    const job = get().queue.find((j) => j.id === jobId);
    if (!job) return;
    if (job.status === "compressing" || job.status === "queued") return;

    if (!isTauriRuntime()) {
      startDemoSimulation(jobId);
      return;
    }

    set((state) => ({
      queue: state.queue.map((j) =>
        j.id === jobId
          ? { ...j, status: "queued", progress_pct: 0, error_message: undefined }
          : j,
      ),
    }));
    await tauriEnqueueJobs([
      { id: job.id, media: job.media, options: job.options },
    ]);
    await tauriStartQueue();
    get().showToast("info", `Started compressing ${job.media.file_name}`);
  },

  compressAllReady: async () => {
    const readyJobs = get().queue.filter((j) => j.status === "ready");
    if (!readyJobs.length) {
      get().showToast("warning", "No ready jobs to compress");
      return;
    }

    if (!isTauriRuntime()) {
      readyJobs.forEach((j) => startDemoSimulation(j.id));
      get().showToast(
        "info",
        `Started ${readyJobs.length} job${readyJobs.length === 1 ? "" : "s"}`,
      );
      return;
    }

    set((state) => ({
      queue: state.queue.map((j) =>
        j.status === "ready"
          ? { ...j, status: "queued", progress_pct: 0, error_message: undefined }
          : j,
      ),
    }));
    await tauriEnqueueJobs(
      readyJobs.map((j) => ({ id: j.id, media: j.media, options: j.options })),
    );
    await tauriStartQueue();
  },

  pauseJob: async (jobId) => {
    if (!isTauriRuntime()) {
      clearDemoTimer(jobId);
      set((state) => ({
        queue: state.queue.map((j) =>
          j.id === jobId ? { ...j, status: "paused", speed_label: "Paused" } : j,
        ),
      }));
      return;
    }
    await tauriPauseJob(jobId);
    set((state) => ({
      queue: state.queue.map((j) =>
        j.id === jobId ? { ...j, status: "paused" } : j,
      ),
    }));
  },

  resumeJob: async (jobId) => {
    if (!isTauriRuntime()) {
      startDemoSimulation(jobId, true);
      return;
    }
    await tauriResumeJob(jobId);
    set((state) => ({
      queue: state.queue.map((j) =>
        j.id === jobId ? { ...j, status: "compressing" } : j,
      ),
    }));
  },

  cancelJob: async (jobId) => {
    clearDemoTimer(jobId);
    if (isTauriRuntime()) {
      await tauriCancelJob(jobId);
    }
    set((state) => ({
      queue: state.queue.map((j) =>
        j.id === jobId
          ? {
              ...j,
              status: "cancelled",
              progress_pct: 0,
              speed_label: undefined,
              eta_sec: undefined,
            }
          : j,
      ),
    }));
  },

  removeJob: async (jobId) => {
    clearDemoTimer(jobId);
    if (isTauriRuntime()) {
      await tauriRemoveJob(jobId);
    }
    set((state) => {
      const nextQueue = state.queue.filter((j) => j.id !== jobId);
      const nextSelected =
        state.selectedJobId === jobId
          ? (nextQueue[0]?.id ?? null)
          : state.selectedJobId;
      return { queue: nextQueue, selectedJobId: nextSelected };
    });
  },

  refreshPreviewFrames: async (jobId) => {
    const job = get().queue.find((j) => j.id === jobId);
    if (!job) return;
    set({ generatingPreviewId: jobId });
    try {
      const preview = await generatePreviewFrames(job.media, job.options);
      set((state) => ({
        queue: state.queue.map((j) =>
          j.id === jobId ? { ...j, preview } : j,
        ),
        generatingPreviewId: null,
      }));
    } catch {
      set({ generatingPreviewId: null });
    }
  },

  clearAllHistory: async () => {
    await tauriClearHistory();
    const stats = computeStatsFromHistory([]);
    set({ history: [], stats });
    get().showToast("info", "Compression history cleared");
  },

  updateSettings: async (patch) => {
    const next = { ...get().settings, ...patch };
    set({ settings: next });
    await tauriSaveSettings(next);
    get().showToast("success", "Settings saved");
  },

  checkForUpdates: async () => {
    set({ checkingUpdates: true });
    const updateInfo = await tauriCheckUpdates();
    set({ updateInfo, checkingUpdates: false });
  },

  triggerInstallUpdate: async () => {
    set({ installingUpdate: true });
    await tauriInstallUpdate();
    set({ installingUpdate: false });
    get().showToast("success", "Update verified and staged for install");
  },
}));

function startDemoSimulation(jobId: string, resume = false) {
  clearDemoTimer(jobId);
  const store = useVidSizeStore;
  const target = store.getState().queue.find((j) => j.id === jobId);
  if (!target) return;

  const startPct = resume ? Math.max(2, target.progress_pct) : 0;
  store.setState((state) => ({
    queue: state.queue.map((j) =>
      j.id === jobId
        ? {
            ...j,
            status: "compressing",
            progress_pct: startPct,
            speed_label: "4.8x",
            eta_sec: Math.max(3, Math.round(((100 - startPct) / 100) * 18)),
            error_message: undefined,
          }
        : j,
    ),
  }));

  const timer = setInterval(() => {
    const current = store.getState().queue.find((j) => j.id === jobId);
    if (!current || current.status !== "compressing") {
      clearDemoTimer(jobId);
      return;
    }
    const nextPct = Math.min(100, current.progress_pct + 5.5 + Math.random() * 4);
    const speed = (4.2 + Math.random() * 2.4).toFixed(1);
    const remainingSec = Math.max(0, Math.round(((100 - nextPct) / 100) * 16));

    if (nextPct >= 100) {
      clearDemoTimer(jobId);
      const outputBytes = current.plan.estimated_output_bytes;
      const savedBytes = Math.max(0, current.media.size_bytes - outputBytes);
      const outPath = `${store.getState().settings.output_dir}/${current.media.file_name.replace(/\.(\w+)$/, "")}_vidsize_${current.options.profile}.mp4`;

      const entry: HistoryEntry = {
        id: `hist-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        file_name: current.media.file_name,
        input_path: current.media.path,
        output_path: outPath,
        original_size_bytes: current.media.size_bytes,
        compressed_size_bytes: outputBytes,
        saved_bytes: savedBytes,
        reduction_pct: Math.max(0, current.plan.reduction_pct),
        profile: current.options.profile,
        codec: current.options.codec,
        encoder: current.plan.selected_encoder,
        resolution_label: formatResolutionLabel(
          current.plan.target_width,
          current.plan.target_height,
        ),
        duration_sec: current.plan.effective_duration_sec,
        completed_at: new Date().toISOString(),
        deleted_original: Boolean(current.options.delete_original_after_verify),
      };

      store.setState((state) => {
        const nextHistory = [entry, ...state.history];
        return {
          queue: state.queue.map((j) =>
            j.id === jobId
              ? {
                  ...j,
                  status: "success",
                  progress_pct: 100,
                  speed_label: `${speed}x`,
                  eta_sec: 0,
                  output_path: outPath,
                  output_size_bytes: outputBytes,
                }
              : j,
          ),
          history: nextHistory,
          stats: computeStatsFromHistory(nextHistory),
        };
      });
      store
        .getState()
        .showToast("success", `Compressed ${current.media.file_name}`);
    } else {
      store.setState((state) => ({
        queue: state.queue.map((j) =>
          j.id === jobId
            ? {
                ...j,
                progress_pct: nextPct,
                speed_label: `${speed}x`,
                eta_sec: remainingSec,
              }
            : j,
        ),
      }));
    }
  }, 240);

  demoTimers.set(jobId, timer);
}
