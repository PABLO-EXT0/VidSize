// Everything on screen, and what each button does to it.
import { create } from "zustand";
import { api, reason } from "../lib/api";
import { MB, MIN_TRIM_SEC, plan } from "../lib/plan";
import type {
  AppSettings,
  HardwareCaps,
  HistoryRecord,
  JobOptions,
  JobProgressEvent,
  JobStatusEvent,
  LifetimeStats,
  MediaInfo,
  Plan,
  PreviewFrames,
  UpdateInfo,
} from "../types/vidsize";

export type View = "press" | "shelf" | "settings";
export type JobState = "ready" | "queued" | "compressing" | "paused" | "success" | "failed";

export interface Job {
  id: string;
  media: MediaInfo;
  options: JobOptions;
  state: JobState;
  progress: number;
  speed: number | null;
  eta: number | null;
  /** Set once the job succeeds. */
  output: { path: string; size: number; encoder: string; note: string | null; deletedOriginal: boolean } | null;
  error: string | null;
  /** One large picture for the press, and small ones along the clip. Data URLs. */
  poster: string | null;
  strip: string[];
}

export interface Toast {
  id: number;
  text: string;
  bad: boolean;
}

export type Update =
  | { state: "idle" | "checking" | "current" | "installing"; info: UpdateInfo | null; error: null }
  | { state: "found"; info: UpdateInfo; error: null }
  | { state: "failed"; info: UpdateInfo | null; error: string };

export const POSTER_AT = 0.3;
export const STRIP = 7;
const NO_STATS: LifetimeStats = {
  total_saved_bytes: 0,
  total_original_bytes: 0,
  total_compressed_bytes: 0,
  jobs_completed: 0,
  avg_reduction_pct: 0,
};

interface State {
  ready: boolean;
  view: View;
  caps: HardwareCaps;
  version: string;
  settings: AppSettings;
  jobs: Job[];
  /** Pause all was pressed: queued videos wait for Start all. */
  held: boolean;
  selected: string | null;
  /** Files are being read. */
  adding: number;
  dragging: boolean;
  history: HistoryRecord[];
  stats: LifetimeStats;
  update: Update;
  toast: Toast | null;

  start(): Promise<void>;
  go(view: View): void;
  say(text: string, bad?: boolean): void;
  addPaths(paths: string[]): Promise<void>;
  pickVideos(): Promise<void>;
  pickFolder(): Promise<void>;
  select(id: string): void;
  setOptions(id: string, patch: Partial<JobOptions>): void;
  /** One drag for everything: close to a preset snaps to it, anything else is an exact size. */
  setSize(id: string, bytes: number, snap?: number): void;
  /** The plate was dragged to this share of the original. */
  dragTo(id: string, share: number): void;
  setTrim(id: string, start: number, end: number): void;
  /** Applies the fix the warning offers. */
  fix(id: string): void;
  press(ids: string[]): Promise<void>;
  pressAll(): Promise<void>;
  togglePause(id: string): Promise<void>;
  pauseAll(): Promise<void>;
  /** Carries on with what is paused and presses what has not been started. */
  startAll(): Promise<void>;
  stop(id: string): Promise<void>;
  /** Keeps only the new copy. Only ever called once the person has confirmed. */
  deleteOriginal(id: string): Promise<void>;
  /** Back to the press with the same options. */
  reset(id: string): void;
  remove(id: string): void;
  clearDone(): void;
  preview(id: string): Promise<PreviewFrames>;
  showFile(path: string): Promise<void>;
  clearHistory(): Promise<void>;
  saveSettings(patch: Partial<AppSettings>): Promise<void>;
  chooseOutputDir(): Promise<void>;
  checkUpdates(quiet?: boolean): Promise<void>;
  installUpdate(): Promise<void>;
}

export const isBusy = (job: Job): boolean => ["queued", "compressing", "paused"].includes(job.state);

const plans = new WeakMap<Job, { caps: HardwareCaps; plan: Plan }>();
/** The plan for a job, worked out once per change. */
export function planOf(job: Job, caps: HardwareCaps): Plan {
  const known = plans.get(job);
  if (known?.caps === caps) return known.plan;
  const fresh = plan(job.media, job.options, caps);
  plans.set(job, { caps, plan: fresh });
  return fresh;
}

export const isReady = (job: Job, caps: HardwareCaps): boolean =>
  job.state === "ready" && planOf(job, caps).guard === "safe" && planOf(job, caps).encoder !== null;

/** MB as shown and typed: finer steps for small files. */
const steps = (bytes: number): number => (bytes < 2 * MB ? 100 : bytes < 20 * MB ? 10 : 1);
export const tidyMb = (bytes: number): number =>
  Math.max(0.01, Math.round((bytes / MB) * steps(bytes)) / steps(bytes));
/** Rounded up, so a size chosen to be safe stays safe. */
const safeMb = (bytes: number): number => Math.ceil((bytes / MB) * steps(bytes)) / steps(bytes);

let toastTimer: ReturnType<typeof setTimeout> | undefined;
let counter = 0;

export const usePress = create<State>((set, get) => {
  const change = (id: string, patch: Partial<Job> | ((job: Job) => Partial<Job>)) =>
    set((s) => ({
      jobs: s.jobs.map((j) => (j.id === id ? { ...j, ...(typeof patch === "function" ? patch(j) : patch) } : j)),
    }));
  const find = (id: string) => get().jobs.find((j) => j.id === id);
  const refreshHistory = async () => {
    const a = await api();
    const [history, stats] = await Promise.all([a.history(), a.stats()]);
    set({ history, stats });
  };

  // A pause does not outlive the videos it was holding.
  const settle = () => {
    if (get().held && !get().jobs.some(isBusy)) set({ held: false });
  };

  const onStatus = (e: JobStatusEvent) => {
    const job = find(e.job_id);
    if (!job) return;
    switch (e.status) {
      // Also how a phone reports a video that was stopped part way and will start over.
      case "queued":
        change(job.id, { state: "queued", progress: 0, speed: null, eta: null });
        break;
      case "compressing":
      case "paused":
        change(job.id, { state: e.status });
        break;
      case "cancelled":
        change(job.id, { state: "ready", progress: 0, speed: null, eta: null });
        break;
      case "failed":
        change(job.id, { state: "failed", error: e.error_message ?? "It stopped without saying why." });
        break;
      case "success":
        change(job.id, {
          state: "success",
          progress: 100,
          output: {
            path: e.output_path ?? "",
            size: e.output_size_bytes ?? 0,
            encoder: e.encoder ?? "",
            note: e.note,
            deletedOriginal: e.deleted_original,
          },
        });
        void refreshHistory().catch(() => {});
        break;
    }
    settle();
  };
  const onProgress = (e: JobProgressEvent) =>
    change(e.job_id, (j) => (j.state === "compressing" ? { progress: e.progress_pct, speed: e.speed, eta: e.eta_sec } : {}));

  const loadPictures = async (job: Job) => {
    const a = await api();
    const length = job.media.duration_sec;
    try {
      const [poster] = await a.frames(job.media, [length * POSTER_AT], 720);
      change(job.id, { poster });
      const strip = await a.frames(job.media, Array.from({ length: STRIP }, (_, i) => (length * (i + 0.5)) / STRIP), 120);
      change(job.id, { strip });
    } catch {
      // The clip still works without its pictures.
    }
  };

  return {
    ready: false,
    view: "press",
    caps: {
      encoders: [],
      vaapi_device: null,
      can_tonemap: false,
      ffmpeg_path: null,
      ffprobe_path: null,
      platform: "",
      can_pause: true,
    },
    version: "",
    settings: {
      output_dir: null,
      delete_original_after_verify: false,
      concurrency: 2,
      default_profile: "medium",
      default_codec: "hevc",
    },
    jobs: [],
    held: false,
    selected: null,
    adding: 0,
    dragging: false,
    history: [],
    stats: NO_STATS,
    update: { state: "idle", info: null, error: null },
    toast: null,

    start: async () => {
      const a = await api();
      await a.listen({
        onStatus,
        onProgress,
        isBusy: () => get().jobs.some(isBusy),
        onDrag: (state, dropped) => {
          set({ dragging: state === "over" });
          if (dropped?.length) void get().addPaths(dropped);
        },
      });
      const [settings, version] = await Promise.all([a.settings(), a.version()]);
      set({ settings, version });
      await Promise.all([refreshHistory().catch(() => {}), a.caps().then((caps) => set({ caps }))]);
      set({ ready: true });
      void get().checkUpdates(true);
    },

    go: (view) => set({ view }),

    say: (text, bad = false) => {
      clearTimeout(toastTimer);
      set({ toast: { id: ++counter, text, bad } });
      toastTimer = setTimeout(() => set({ toast: null }), bad ? 7000 : 4200);
    },

    addPaths: async (paths) => {
      if (!paths.length) return;
      set((s) => ({ view: "press", adding: s.adding + 1 }));
      try {
        const results = await (await api()).probe(paths);
        const { settings, jobs } = get();
        const known = new Set(jobs.map((j) => j.media.path));
        const good = results.flatMap((r) => (r.media ? [r.media] : []));
        const fresh = good
          .filter((m) => !known.has(m.path) && known.add(m.path))
          .map((media): Job => ({
            id: crypto.randomUUID(),
            media,
            options: {
              profile: settings.default_profile,
              custom_target_mb: settings.default_profile === "custom" ? tidyMb(media.size_bytes * 0.34) : null,
              codec: settings.default_codec,
              audio_mode: "keep",
              trim_start_sec: null,
              trim_end_sec: null,
              downscale_1080: false,
              output_dir: settings.output_dir,
              delete_original: settings.delete_original_after_verify,
            },
            state: "ready",
            progress: 0,
            speed: null,
            eta: null,
            output: null,
            error: null,
            poster: null,
            strip: [],
          }))
          .map((job) => {
            // Where the usual size would break up, start at the smallest that looks right.
            const { guard, floor_bytes } = planOf(job, get().caps);
            if (guard === "safe" || guard === "leave") return job;
            return { ...job, options: { ...job.options, profile: "custom", custom_target_mb: safeMb(floor_bytes * 1.02) } } satisfies Job;
          });
        const again = good.length > fresh.length ? get().jobs.find((j) => j.media.path === good[0].path) : undefined;
        set((s) => ({ jobs: [...s.jobs, ...fresh], selected: fresh[0]?.id ?? again?.id ?? s.selected }));

        const bad = results.filter((r) => r.error);
        if (bad.length === 1) {
          // A phone's picker hands over an address, which ends in a number and not a name.
          const name = bad[0].path.startsWith("content:") ? "That video" : bad[0].path.split(/[/\\]/).pop();
          get().say(`${name}: ${bad[0].error}`, true);
        } else if (bad.length) get().say(`${bad.length} files could not be opened as videos`, true);
        else if (!results.length) get().say("There are no videos in there", true);
        else if (!fresh.length) get().say(good.length === 1 ? "That video is already here" : "Those videos are already here");
        // One at a time, in the order they are shown.
        void (async () => {
          for (const job of fresh) if (find(job.id)) await loadPictures(job);
        })();
      } catch (e) {
        get().say(reason(e), true);
      } finally {
        set((s) => ({ adding: s.adding - 1 }));
      }
    },

    pickVideos: async () => {
      // Android reports a closed picker as an error.
      const paths = await (await api()).pickVideos().catch(() => null);
      if (paths) await get().addPaths(paths);
    },
    pickFolder: async () => {
      const path = await (await api()).pickFolder().catch(() => null);
      if (path) await get().addPaths([path]);
    },

    select: (selected) => set({ selected }),

    setOptions: (id, patch) =>
      change(id, (j) =>
        isBusy(j) ? {} : { options: { ...j.options, ...patch }, state: "ready", progress: 0, output: null, error: null },
      ),

    setSize: (id, bytes, snap = 0.02) => {
      const job = find(id);
      if (!job) return;
      const p = planOf(job, get().caps);
      const presets = { large: p.large_bytes, medium: p.medium_bytes, small: p.small_bytes } as const;
      for (const profile of ["large", "medium", "small"] as const) {
        if (Math.abs(bytes - presets[profile]) < p.source_bytes * snap) {
          if (job.options.profile !== profile) get().setOptions(id, { profile, custom_target_mb: null });
          return;
        }
      }
      const mb = tidyMb(bytes);
      if (job.options.profile !== "custom" || job.options.custom_target_mb !== mb) {
        get().setOptions(id, { profile: "custom", custom_target_mb: mb });
      }
    },

    dragTo: (id, share) => {
      const job = find(id);
      if (!job) return;
      const p = planOf(job, get().caps);
      const at = Math.min(0.98, Math.max(0.012, share));
      const limit = p.floor_bytes / p.source_bytes;
      // The red stops hold until you push well past them.
      if (p.guard !== "leave" && at < limit * 1.02 && at > limit * 0.5) {
        const mb = safeMb(p.floor_bytes * 1.002);
        if (job.options.custom_target_mb !== mb) get().setOptions(id, { profile: "custom", custom_target_mb: mb });
      } else get().setSize(id, at * p.source_bytes);
    },

    setTrim: (id, start, end) => {
      const job = find(id);
      if (!job) return;
      const total = job.media.duration_sec;
      const least = Math.min(total, Math.max(MIN_TRIM_SEC, 1));
      const from = Math.max(0, Math.min(start, total - least));
      const to = Math.min(total, Math.max(end, from + least));
      get().setOptions(id, {
        trim_start_sec: from > 0.05 ? from : null,
        trim_end_sec: to < total - 0.05 ? to : null,
      });
    },

    fix: (id) => {
      const step = () => {
        const job = find(id);
        return job && planOf(job, get().caps);
      };
      if (step()?.guard === "downscale") get().setOptions(id, { downscale_1080: true });
      const p = step();
      if (p?.guard === "tight") {
        get().setOptions(id, { profile: "custom", custom_target_mb: safeMb(p.floor_bytes * 1.02) });
      }
    },

    press: async (ids) => {
      const { settings } = get();
      const jobs = get().jobs.filter((j) => ids.includes(j.id) && !isBusy(j));
      if (!jobs.length) return;
      for (const j of jobs) {
        change(j.id, {
          state: "queued",
          progress: 0,
          speed: null,
          eta: null,
          output: null,
          error: null,
          // Settings changed after the clip was added still count.
          options: { ...j.options, output_dir: settings.output_dir, delete_original: settings.delete_original_after_verify },
        });
      }
      try {
        await (await api()).enqueue(jobs.flatMap(({ id }) => find(id) ?? []).map(({ id, media, options }) => ({ id, media, options })));
      } catch (e) {
        for (const j of jobs) change(j.id, { state: "ready" });
        settle();
        get().say(reason(e), true);
        return;
      }
      if (get().held) get().say("Added, but everything is paused. Press Start all to carry on.");
    },
    pressAll: () => get().press(get().jobs.filter((j) => isReady(j, get().caps)).map((j) => j.id)),

    togglePause: async (id) => {
      const a = await api();
      const paused = find(id)?.state === "paused";
      await (paused ? a.resume(id) : a.pause(id)).catch((e) => get().say(reason(e), true));
    },
    pauseAll: async () => {
      if (!get().jobs.some(isBusy)) return;
      const restarts = !get().caps.can_pause && get().jobs.some((j) => j.state === "compressing");
      // Set first, so the reports that follow already read as paused.
      set({ held: true });
      try {
        await (await api()).pauseAll();
        if (restarts) get().say("Paused. The phone cannot pause part way, so that video will start over.");
      } catch (e) {
        get().say(reason(e), true);
      }
    },
    startAll: async () => {
      set({ held: false });
      try {
        await (await api()).resumeAll();
      } catch (e) {
        get().say(reason(e), true);
      }
      await get().pressAll();
    },
    stop: async (id) => {
      await (await api()).cancel(id).catch((e) => get().say(reason(e), true));
    },
    deleteOriginal: async (id) => {
      try {
        if (!(await (await api()).deleteOriginal(id))) return;
        change(id, (j) => (j.output ? { output: { ...j.output, deletedOriginal: true } } : {}));
        get().say("Original deleted. Only the new copy is left.");
        await refreshHistory().catch(() => {});
      } catch (e) {
        get().say(reason(e), true);
      }
    },
    reset: (id) => change(id, (j) => (isBusy(j) ? {} : { state: "ready", progress: 0, output: null, error: null })),

    remove: (id) => {
      const at = get().jobs.findIndex((j) => j.id === id);
      if (at < 0) return;
      if (isBusy(get().jobs[at])) void get().stop(id);
      set((s) => {
        const jobs = s.jobs.filter((j) => j.id !== id);
        return { jobs, selected: s.selected === id ? ((jobs[at] ?? jobs[at - 1])?.id ?? null) : s.selected };
      });
      settle();
    },
    clearDone: () => {
      for (const j of get().jobs) if (j.state === "success") get().remove(j.id);
    },

    preview: async (id) => {
      const job = find(id);
      if (!job) throw new Error("That video is gone");
      const p = planOf(job, get().caps);
      return (await api()).preview(job.media, job.options, p.start_sec + p.duration_sec * POSTER_AT);
    },
    showFile: async (path) => {
      await (await api()).showFile(path).catch((e) => get().say(reason(e), true));
    },

    clearHistory: async () => {
      try {
        await (await api()).clearHistory();
        set({ history: [], stats: NO_STATS });
        get().say("History cleared. The videos themselves are untouched.");
      } catch (e) {
        get().say(reason(e), true);
      }
    },

    saveSettings: async (patch) => {
      const before = get().settings;
      const settings = { ...before, ...patch };
      set({ settings });
      try {
        await (await api()).saveSettings(settings);
      } catch (e) {
        set({ settings: before });
        get().say(reason(e), true);
      }
    },
    chooseOutputDir: async () => {
      const dir = await (await api()).pickFolder().catch(() => null);
      if (dir) await get().saveSettings({ output_dir: dir });
    },

    checkUpdates: async (quiet = false) => {
      set({ update: { state: "checking", info: null, error: null } });
      try {
        const info = await (await api()).checkUpdates();
        set({ update: { state: info.update_available ? "found" : "current", info, error: null } });
      } catch (e) {
        set({ update: quiet ? { state: "idle", info: null, error: null } : { state: "failed", info: null, error: reason(e) } });
      }
    },
    installUpdate: async () => {
      const { info } = get().update;
      if (!info) return;
      if (!info.can_install) {
        await (await api()).openPage(info.download_page).catch((e) => get().say(reason(e), true));
        return;
      }
      set({ update: { state: "installing", info, error: null } });
      try {
        await (await api()).installUpdate();
        // Android's installer takes over from here and may be dismissed.
        set({ update: { state: "found", info, error: null } });
      } catch (e) {
        set({ update: { state: "failed", info, error: reason(e) } });
      }
    },
  };
});
