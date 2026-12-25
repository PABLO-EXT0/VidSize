// Answers for the app when the interface runs in a plain browser (npm run dev).
// Never part of a build: see api().
import type { Api, Handlers } from "./api";
import type { AppSettings, HardwareCaps, HistoryRecord, MediaInfo } from "../types/vidsize";
import { MB, plan } from "./plan";

const clip = (file_name: string, mb: number, sec: number, w: number, h: number, more: Partial<MediaInfo> = {}): MediaInfo => ({
  path: `/videos/${file_name}`,
  file_name,
  duration_sec: sec,
  size_bytes: mb * MB,
  width: w,
  height: h,
  fps: 30,
  bitrate_bps: (mb * MB * 8) / sec,
  video_codec: "h264",
  pix_fmt: "yuv420p",
  is_10bit: false,
  is_hdr: false,
  is_interlaced: false,
  video_stream: 0,
  has_audio: true,
  audio_codec: "aac",
  audio_bitrate_bps: 192_000,
  audio_channels: 2,
  audio_tracks: 1,
  subtitle_tracks: 0,
  ...more,
});
const CLIPS = [
  clip("holiday.mp4", 1400, 312, 3840, 2160, { is_hdr: true, is_10bit: true, video_codec: "hevc" }),
  clip("talk.mov", 820, 1260, 1920, 1080),
  clip("upright from my phone with a rather long name.mp4", 96, 41, 1080, 1920, { fps: 60 }),
  clip("already small.mp4", 6, 95, 1280, 720),
  clip("tiny.mp4", 1.4, 6, 640, 360),
];

function paint(media: MediaInfo, at: number, height: number, quality = 0.9): string {
  const c = document.createElement("canvas");
  c.height = height;
  c.width = Math.round((height * media.width) / media.height);
  const g = c.getContext("2d") as CanvasRenderingContext2D;
  const hue = media.file_name.length * 47;
  const sky = g.createLinearGradient(0, 0, 0, height);
  sky.addColorStop(0, `hsl(${hue} 60% 30%)`);
  sky.addColorStop(1, `hsl(${hue + 60} 80% 70%)`);
  g.fillStyle = sky;
  g.fillRect(0, 0, c.width, height);
  g.fillStyle = "#fff2c4";
  g.beginPath();
  g.arc(c.width * (0.3 + 0.4 * (at / media.duration_sec)), height * 0.4, height * 0.12, 0, 7);
  g.fill();
  for (let i = 0; i < 4; i++) {
    g.fillStyle = `hsl(${hue + 200} 35% ${40 - i * 9}%)`;
    g.beginPath();
    g.moveTo(0, height);
    for (let x = 0; x <= c.width; x += 4) g.lineTo(x, height * (0.6 + i * 0.09 + 0.05 * Math.sin((x / height) * (3 + i) + i * 2 + at * (1 + i * 0.4))));
    g.lineTo(c.width, height);
    g.fill();
  }
  return c.toDataURL("image/jpeg", quality);
}

const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

export function standIn(): Api {
  const caps: HardwareCaps = {
    encoders: ["hevc_nvenc", "h264_nvenc", "libx265", "libx264", "libsvtav1"],
    vaapi_device: null,
    can_tonemap: true,
    ffmpeg_path: "ffmpeg",
    ffprobe_path: "ffprobe",
    platform: new URLSearchParams(location.search).get("platform") ?? "linux",
    can_pause: true,
  };
  let settings: AppSettings = {
    output_dir: null,
    watch_folder: null,
    delete_original_after_verify: false,
    concurrency: 2,
    default_profile: "medium",
    default_codec: "hevc",
  };
  let history: HistoryRecord[] = [];
  let on: Handlers | null = null;
  let held = false;
  const running = new Map<string, "on" | "paused">();
  const status = (job_id: string, state: Parameters<Handlers["onStatus"]>[0]["status"], more = {}) =>
    on?.onStatus({
      job_id,
      status: state,
      output_path: null,
      output_size_bytes: null,
      encoder: null,
      error_message: null,
      note: null,
      deleted_original: false,
      ...more,
    });
  const calledOff = new Set<string>();
  /** Five seconds of a quiet hum, so there is something to hear. */
  const tone = (hz: number) => {
    const rate = 8000;
    const n = rate * 5;
    const view = new DataView(new ArrayBuffer(44 + n * 2));
    const text = (at: number, t: string) => [...t].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
    text(0, "RIFF");
    view.setUint32(4, 36 + n * 2, true);
    text(8, "WAVEfmt ");
    [16, 0x10001, rate, rate * 2, 0x100002].forEach((v, i) => view.setUint32(16 + i * 4, v, true));
    text(36, "data");
    view.setUint32(40, n * 2, true);
    for (let i = 0; i < n; i++) view.setInt16(44 + i * 2, Math.sin((i * hz * 2 * Math.PI) / rate) * 2000, true);
    return `data:audio/wav;base64,${btoa(String.fromCharCode(...new Uint8Array(view.buffer)))}`;
  };
  return {
    caps: async () => caps,
    version: async () => "0.0.0",
    probe: async (paths) =>
      paths.map((path) => {
        const from = history.find((h) => h.output_path === path)?.input_path ?? path;
        const media = CLIPS.find((c) => c.path === from) ?? null;
        return { path, media, error: media ? null : "This is not a video VidSize can read." };
      }),
    frames: async (media, at, height) => at.map((t) => paint(media, t, height)),
    footage: async (media, from, height) => ({
      fps: 12,
      frames: Array.from({ length: 48 }, (_, i) => paint(media, from + i / 12, height, 0.8)),
    }),
    preview: async (media, _, at, ticket, progress) => {
      for (let i = 1; i <= 8; i++) {
        await wait(150);
        if (calledOff.has(ticket)) throw "Cancelled";
        progress(i / 8);
      }
      const clip = (rough: number) => Array.from({ length: 60 }, (_, i) => paint(media, at + i / 12, 720, rough));
      return { fps: 12, before: clip(0.9), after: clip(0.1), sound_before: tone(440), sound_after: tone(440) };
    },
    cancelPreview: async (ticket) => void calledOff.add(ticket),
    enqueue: async (jobs) => {
      for (const { id, media, options } of jobs) {
        running.set(id, "on");
        void (async () => {
          status(id, "queued");
          await wait(300);
          status(id, "compressing");
          for (let pct = 0; pct < 100; pct += 2) {
            await wait(80);
            while (held || running.get(id) === "paused") await wait(80);
            if (!running.has(id)) return status(id, "cancelled");
            on?.onProgress({ job_id: id, progress_pct: pct, speed: 3.2, eta_sec: (100 - pct) / 25 });
          }
          running.delete(id);
          if (media.file_name === "tiny.mp4") return status(id, "failed", { error_message: "The file is damaged after 0:02." });
          const p = plan(media, options, caps);
          const output_path = media.path.replace(/\.\w+$/, "_vidsize_medium.mp4");
          history = [
            {
              id,
              input_path: media.path,
              output_path,
              file_name: media.file_name,
              original_size_bytes: p.source_bytes,
              compressed_size_bytes: p.output_bytes,
              saved_bytes: p.source_bytes - p.output_bytes,
              reduction_pct: p.reduction_pct,
              codec: options.codec,
              profile: options.profile,
              encoder: p.encoder ?? "",
              width: p.target_width,
              height: p.target_height,
              duration_sec: p.duration_sec,
              elapsed_sec: 4,
              completed_at: new Date().toISOString(),
              deleted_original: false,
            },
            ...history,
          ];
          status(id, "success", { output_path, output_size_bytes: p.output_bytes, encoder: p.encoder });
        })();
      }
    },
    pause: async (id) => {
      running.set(id, "paused");
      status(id, "paused");
    },
    resume: async (id) => {
      running.set(id, "on");
      status(id, "compressing");
    },
    cancel: async (id) => void running.delete(id),
    pauseAll: async () => {
      held = true;
      for (const id of running.keys()) status(id, "paused");
    },
    resumeAll: async () => {
      held = false;
      for (const id of running.keys()) {
        running.set(id, "on");
        status(id, "compressing");
      }
    },
    deleteOriginal: async (id) => {
      history = history.map((h) => (h.id === id ? { ...h, deleted_original: true } : h));
      return true;
    },
    history: async () => history,
    clearHistory: async () => void (history = []),
    stats: async () => {
      const sum = (f: (h: HistoryRecord) => number) => history.reduce((n, h) => n + f(h), 0);
      return {
        total_saved_bytes: sum((h) => h.saved_bytes),
        total_original_bytes: sum((h) => h.original_size_bytes),
        total_compressed_bytes: sum((h) => h.compressed_size_bytes),
        jobs_completed: history.length,
        avg_reduction_pct: sum((h) => h.reduction_pct) / Math.max(1, history.length),
      };
    },
    settings: async () => settings,
    saveSettings: async (next) => void (settings = next),
    showFile: async () => {},
    checkUpdates: async () => {
      throw "There are no updates in a browser.";
    },
    installUpdate: async () => {},
    openPage: async () => {},
    pickVideos: async () => CLIPS.map((c) => c.path),
    pickFolder: async () => "/videos",
    takeShared: async () => [],
    sendVideos: async (_, paths) => ({ installed: true, sent: paths.length, gone: 0 }),
    getApp: async () => {},
    scanFolder: async () => ({ ready: CLIPS.map((c) => ({ path: c.path, size: 1 })), waiting: 0 }),
    setDoneWith: async () => {},
    moveToOutput: async (path) => path.replace(/^.*\//, `${settings.output_dir}/`),
    listen: async (handlers) => void (on = handlers),
  };
}
