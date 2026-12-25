// Everything the interface asks of the app. In a plain browser (npm run dev)
// a stand-in answers instead, so screens can be worked on without Tauri.
import type {
  AppSettings,
  EnqueueRequest,
  FolderFile,
  FolderScan,
  Footage,
  HardwareCaps,
  HistoryRecord,
  JobOptions,
  JobProgressEvent,
  JobStatusEvent,
  LifetimeStats,
  MediaInfo,
  PreviewClips,
  ProbeResult,
  UpdateInfo,
} from "../types/vidsize";

export interface Handlers {
  onStatus: (event: JobStatusEvent) => void;
  onProgress: (event: JobProgressEvent) => void;
  /** Files dragged over the window at x, let go, or dragged away. */
  onDrag: (state: "over" | "gone", dropped?: string[], x?: number) => void;
  /** The app is in front again, so another app may have sent it something. */
  onReturn: () => void;
  /** Asked before the window closes. */
  isBusy: () => boolean;
}

/** An app videos can be handed to. `locked` is Sleeve's Locked. */
export type OtherApp = "boxcar" | "sleeve" | "locked";
export interface Sent {
  /** False when the app is not here, or is too old to take them. */
  installed: boolean;
  sent: number;
  /** No longer where they were. */
  gone: number;
}

export interface Api {
  caps(): Promise<HardwareCaps>;
  version(): Promise<string>;
  probe(paths: string[]): Promise<ProbeResult[]>;
  /** Videos another app sent here, each given once. */
  takeShared(): Promise<string[]>;
  sendVideos(to: OtherApp, paths: string[]): Promise<Sent>;
  /** Opens the place to install it from. */
  getApp(name: "boxcar" | "sleeve"): Promise<void>;
  scanFolder(folder: string): Promise<FolderScan>;
  /** Removed or shrunk: not to be offered from the folder again. */
  setDoneWith(files: FolderFile[]): Promise<void>;
  /** Into the "Save to" folder, as it is. Returns where it ended up. */
  moveToOutput(path: string, size: number): Promise<string>;
  frames(media: MediaInfo, at: number[], height: number): Promise<string[]>;
  /** A few moving seconds, starting there. */
  footage(media: MediaInfo, from: number, height: number): Promise<Footage>;
  preview(
    media: MediaInfo,
    options: JobOptions,
    at: number,
    ticket: string,
    onProgress: (share: number) => void,
  ): Promise<PreviewClips>;
  cancelPreview(ticket: string): Promise<void>;
  enqueue(jobs: EnqueueRequest[]): Promise<void>;
  pause(id: string): Promise<void>;
  resume(id: string): Promise<void>;
  cancel(id: string): Promise<void>;
  pauseAll(): Promise<void>;
  resumeAll(): Promise<void>;
  /** For a finished job. False when the person says no to the system's own question. */
  deleteOriginal(id: string): Promise<boolean>;
  history(): Promise<HistoryRecord[]>;
  clearHistory(): Promise<void>;
  stats(): Promise<LifetimeStats>;
  settings(): Promise<AppSettings>;
  saveSettings(settings: AppSettings): Promise<void>;
  showFile(path: string): Promise<void>;
  checkUpdates(): Promise<UpdateInfo>;
  installUpdate(): Promise<void>;
  openPage(url: string): Promise<void>;
  /** Both return null when the person closes the picker. */
  pickVideos(): Promise<string[] | null>;
  pickFolder(): Promise<string | null>;
  listen(handlers: Handlers): Promise<void>;
}

const VIDEO_EXTENSIONS = [
  "mp4", "m4v", "mov", "mkv", "webm", "avi", "ts", "mts", "m2ts", "mpg", "mpeg", "wmv", "flv", "3gp", "ogv", "mxf", "vob",
];

async function tauriApi(): Promise<Api> {
  const [{ invoke, Channel }, { listen }, { getCurrentWebview }, { getCurrentWindow }, { getVersion }, { confirm, open }, { openUrl }] = await Promise.all([
    import("@tauri-apps/api/core"),
    import("@tauri-apps/api/event"),
    import("@tauri-apps/api/webview"),
    import("@tauri-apps/api/window"),
    import("@tauri-apps/api/app"),
    import("@tauri-apps/plugin-dialog"),
    import("@tauri-apps/plugin-opener"),
  ]);
  return {
    caps: () => invoke("get_hardware_caps"),
    version: getVersion,
    probe: (paths) => invoke("probe_files", { paths }),
    scanFolder: (folder) => invoke("scan_folder", { folder }),
    setDoneWith: (files) => invoke("set_done_with", { files }),
    moveToOutput: (path, size) => invoke("move_to_output", { path, size }),
    frames: (media, at, height) => invoke("get_frames", { media, at, height }),
    footage: (media, from, height) => invoke("get_footage", { media, from, height }),
    preview: (media, options, at, ticket, progress) => {
      const onProgress = new Channel<number>();
      onProgress.onmessage = progress;
      return invoke("get_preview", { media, options, at, ticket, onProgress });
    },
    cancelPreview: (ticket) => invoke("cancel_preview", { ticket }),
    enqueue: (jobs) => invoke("enqueue_jobs", { jobs }),
    pause: (jobId) => invoke("pause_job", { jobId }),
    resume: (jobId) => invoke("resume_job", { jobId }),
    cancel: (jobId) => invoke("cancel_job", { jobId }),
    pauseAll: () => invoke("pause_all_jobs"),
    resumeAll: () => invoke("resume_all_jobs"),
    deleteOriginal: (jobId) => invoke("delete_original", { jobId }),
    history: () => invoke("get_history"),
    clearHistory: () => invoke("clear_history"),
    stats: () => invoke("get_stats"),
    settings: () => invoke("get_settings"),
    saveSettings: (settings) => invoke("save_settings", { settings }),
    showFile: (path) => invoke("show_file", { path }),
    checkUpdates: () => invoke("check_updates"),
    installUpdate: () => invoke("install_update"),
    openPage: (url) => openUrl(url),
    pickVideos: () =>
      open({
        multiple: true,
        pickerMode: "video",
        title: "Add videos",
        filters: [{ name: "Videos", extensions: [...VIDEO_EXTENSIONS, ...VIDEO_EXTENSIONS.map((e) => e.toUpperCase())] }],
      }),
    pickFolder: () => open({ directory: true }),
    takeShared: () => invoke("take_shared"),
    sendVideos: (to, paths) => invoke("send_videos", { to, paths }),
    getApp: (name) => invoke("get_app", { name }),
    listen: async ({ onStatus, onProgress, onDrag, onReturn, isBusy }) => {
      // Android resumes the page after it has taken in what another app sent.
      document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && onReturn());
      window.addEventListener("focus", () => onReturn());
      await Promise.all([
        // A second start of VidSize, by another app, while this window is open.
        listen("shared", () => onReturn()),
        listen<JobStatusEvent>("job-status", (e) => onStatus(e.payload)),
        listen<JobProgressEvent>("job-progress", (e) => onProgress(e.payload)),
        getCurrentWebview().onDragDropEvent(({ payload }) => {
          if (payload.type === "leave") onDrag("gone");
          else {
            const x = payload.position.x / window.devicePixelRatio;
            if (payload.type === "drop") onDrag("gone", payload.paths, x);
            else onDrag("over", undefined, x);
          }
        }),
        getCurrentWindow().onCloseRequested(async (event) => {
          if (!isBusy()) return;
          const leave = await confirm("A video is still being shrunk or moved. Closing stops it. The original stays as it is.", {
            title: "Close VidSize?",
            kind: "warning",
            okLabel: "Stop and close",
            cancelLabel: "Keep going",
          });
          if (!leave) event.preventDefault();
        }),
      ]);
    },
  };
}

let current: Promise<Api> | null = null;

export const isTauri = (): boolean => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export function api(): Promise<Api> {
  current ??= import.meta.env.DEV && !isTauri() ? import("./standIn").then((m) => m.standIn()) : tauriApi();
  return current;
}

/** Lets tests supply their own. */
export function replaceApi(replacement: Api): void {
  current = Promise.resolve(replacement);
}

/** Rust sends plain strings; anything else is a bug worth showing as it is. */
export const reason = (e: unknown): string => (typeof e === "string" ? e : e instanceof Error ? e.message : String(e));
