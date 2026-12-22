import type { MediaInfo } from "../types/vidsize";
import { MB } from "./plan";

const GB = MB * 1024;

export function bytes(b: number): string {
  if (!(b > 0)) return "0 MB";
  if (b >= GB) return `${(b / GB).toFixed(2)} GB`;
  const m = b / MB;
  return `${m.toFixed(m >= 100 ? 0 : m >= 10 ? 1 : 2)} MB`;
}

export function time(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

export const rate = (bps: number): string =>
  bps >= 1e6 ? `${(bps / 1e6).toFixed(bps >= 1e7 ? 0 : 1)} Mbps` : `${Math.round(bps / 1e3)} kbps`;

/** A file name as start and end, so a narrow space can cut the start and keep
 *  what tells files apart: the last letters, any size suffix and the extension. */
export function ends(name: string): [string, string] {
  const letters = Array.from(name);
  const at = Math.max(0, letters.length - 10);
  return [letters.slice(0, at).join(""), letters.slice(at).join("")];
}

/** "4K", "1080p": named by the short side, so upright video reads the same. */
export function resolution(width: number, height: number): string {
  const short = Math.min(width, height);
  return short >= 2160 ? "4K" : `${short}p`;
}

const CODEC_NAMES: Record<string, string> = {
  h264: "H.264",
  hevc: "H.265",
  av1: "AV1",
  vp9: "VP9",
  vp8: "VP8",
  mpeg4: "MPEG-4",
  mpeg2video: "MPEG-2",
  prores: "ProRes",
  dnxhd: "DNxHD",
  mjpeg: "MJPEG",
};
export const codecName = (codec: string): string => CODEC_NAMES[codec] ?? codec.toUpperCase();

const ENCODER_NAMES: [suffix: string, name: string][] = [
  ["_nvenc", "NVIDIA graphics card"],
  ["_qsv", "Intel graphics"],
  ["_amf", "AMD graphics card"],
  ["_vaapi", "graphics card"],
  ["_mediacodec", "phone's video chip"],
];
/** What does the work, in words that fit after "on the". */
export const encoderPlace = (encoder: string | null): string =>
  ENCODER_NAMES.find(([suffix]) => encoder?.endsWith(suffix))?.[1] ?? "processor";

export const facts = (m: MediaInfo): string =>
  [
    resolution(m.width, m.height),
    time(m.duration_sec),
    m.fps > 0 && `${Math.round(m.fps)} fps`,
    codecName(m.video_codec),
    m.is_hdr && "HDR",
  ]
    .filter(Boolean)
    .join(" · ");

export function day(iso: string, now = new Date()): string {
  const midnight = (d: Date) => new Date(d).setHours(0, 0, 0, 0);
  const n = Math.round((midnight(now) - midnight(new Date(iso))) / 864e5);
  return n <= 0 ? "Today" : n === 1 ? "Yesterday" : `${n} days ago`;
}
