// The moving pictures of a video. The app gives a short run of small stills from the
// middle of the clip; played in a loop they are what the water is made of.
import { api } from "../lib/api";
import type { HistoryRecord, MediaInfo } from "../types/vidsize";
import type { Rgb } from "./gl";
import { clamp } from "./spring";

/** How far into a clip its picture is taken. */
export const POSTER_AT = 0.3;
/** Stills along the whole clip, for trimming. */
export const STRIP = 12;

type Picture = HTMLImageElement | HTMLCanvasElement;
interface Sheet {
  image: HTMLCanvasElement;
  n: number;
  w: number;
  h: number;
}
export interface Colours {
  /** Deep, for the air. */
  dark: Rgb;
  avg: Rgb;
  /** Nearly white, for the skin of the water. */
  light: Rgb;
  vivid: Rgb;
  /** 0 to 1: how bright its brighter parts are. */
  bright: number;
}
const PLAIN: Colours = {
  dark: [0.07, 0.09, 0.1],
  avg: [0.2, 0.25, 0.27],
  light: [0.92, 0.95, 0.96],
  vivid: [0.6, 0.6, 0.6],
  bright: 0.5,
};

async function load(url: string): Promise<HTMLImageElement> {
  const image = new Image();
  image.src = url;
  await image.decode();
  return image;
}

const context = (canvas: HTMLCanvasElement, read = false): CanvasRenderingContext2D =>
  canvas.getContext("2d", { willReadFrequently: read }) as CanvasRenderingContext2D;

/** Small copies side by side, so a glass can show a moving picture for next to nothing. */
function sheetOf(pictures: Picture[], tall: number): Sheet {
  const h = Math.min(tall, pictures[0].height);
  const w = Math.max(1, Math.round((h * pictures[0].width) / pictures[0].height));
  const image = document.createElement("canvas");
  image.width = w * pictures.length;
  image.height = h;
  const g = context(image);
  pictures.forEach((p, i) => g.drawImage(p, i * w, 0, w, h));
  return { image, n: pictures.length, w, h };
}

/** The colours of the tank, taken from the picture. */
function taste(picture: Picture): Colours {
  const c = document.createElement("canvas");
  c.width = 32;
  c.height = 20;
  const g = context(c, true);
  g.drawImage(picture, 0, 0, c.width, c.height);
  const d = g.getImageData(0, 0, c.width, c.height).data;
  const sum = [0, 0, 0];
  const lights: number[] = [];
  let vivid: Rgb = PLAIN.vivid;
  let best = 0;
  for (let i = 0; i < d.length; i += 4) {
    const p: Rgb = [d[i] / 255, d[i + 1] / 255, d[i + 2] / 255];
    p.forEach((v, k) => (sum[k] += v));
    lights.push(0.3 * p[0] + 0.59 * p[1] + 0.11 * p[2]);
    const high = Math.max(...p);
    const strength = (high - Math.min(...p)) * high;
    if (strength > best) [best, vivid] = [strength, p];
  }
  const avg = sum.map((v) => v / lights.length) as Rgb;
  const top = Math.max(...avg, 0.004);
  lights.sort((a, b) => a - b);
  return {
    avg,
    vivid,
    dark: avg.map((v) => (v / top) * 0.15) as Rgb,
    light: avg.map((v) => 0.88 + (v / top) * 0.12) as Rgb,
    bright: lights[Math.floor(lights.length * 0.86)],
  };
}

// One thing is read at a time, so a full queue does not start a crowd of decoders.
const line: (() => Promise<void>)[] = [];
let reading = false;
function wait(work: () => Promise<void>, first = false): void {
  if (first) line.unshift(work);
  else line.push(work);
  if (reading) return;
  reading = true;
  void (async () => {
    for (let next = line.shift(); next; next = line.shift()) {
      // The clip still works without its pictures.
      await next().catch(() => {});
    }
    reading = false;
  })();
}

export class Film {
  w = 16;
  h = 9;
  colours = PLAIN;
  /** Told when the colours are known. */
  onColours: (() => void) | null = null;
  strip: Sheet | null = null;
  private media: MediaInfo | null = null;
  private poster: Picture | null = null;
  private small: Sheet | null = null;
  private urls: string[] = [];
  private fps = 12;
  /** Full size, and only while it is the one in the tank. */
  private frames: HTMLImageElement[] = [];
  private playing = false;
  private asked = new Set<string>();
  private dropped = false;

  constructor(private find: () => Promise<MediaInfo | null>) {}

  private once(name: string, work: (media: MediaInfo) => Promise<void>, first = false): void {
    if (this.asked.has(name)) return;
    this.asked.add(name);
    wait(async () => {
      if (this.dropped) return;
      this.media ??= await this.find();
      if (!this.media || this.dropped) return;
      this.w = Math.max(1, this.media.width);
      this.h = Math.max(1, this.media.height);
      // A phone can be too busy to read a picture. Ask again when it next comes into view.
      await work(this.media).catch(() => void this.asked.delete(name));
    }, first);
  }

  /** A still, and then the moving picture. For anything that comes into view. */
  wake(first = false): void {
    // The one asked for last goes first, so the order here is the wrong way round on purpose.
    if (first) this.once("footage", (m) => this.readFootage(m), true);
    this.once("poster", (m) => this.readPoster(m), first);
    this.once("footage", (m) => this.readFootage(m));
  }
  private async readPoster(m: MediaInfo): Promise<void> {
    const [url] = await (await api()).frames(m, [m.duration_sec * POSTER_AT], 720);
    this.poster = await load(url);
    this.colours = taste(this.poster);
    this.onColours?.();
  }
  private async readFootage(m: MediaInfo): Promise<void> {
    const footage = await (await api()).footage(m, m.duration_sec * POSTER_AT, m.height > m.width ? 800 : 480);
    if (footage.frames.length < 2) return;
    this.urls = footage.frames;
    this.fps = footage.fps;
    const every = await Promise.all(this.urls.filter((_, i) => i % 2 === 0).map(load));
    this.small = sheetOf(every, 108);
    if (this.playing) await this.fill();
  }
  /** Pictures from start to end, for the trim. */
  wakeStrip(): void {
    this.once(
      "strip",
      async (m) => {
        const at = Array.from({ length: STRIP }, (_, i) => (m.duration_sec * (i + 0.5)) / STRIP);
        const urls = await (await api()).frames(m, at, 180);
        this.strip = sheetOf(await Promise.all(urls.map(load)), 180);
      },
      true,
    );
  }

  play(): void {
    if (this.playing) return;
    this.playing = true;
    this.wake(true);
    void this.fill().catch(() => {});
  }
  pause(): void {
    this.playing = false;
    this.frames = [];
  }
  private async fill(): Promise<void> {
    if (!this.urls.length || this.frames.length) return;
    const frames = await Promise.all(this.urls.map(load));
    if (this.playing) this.frames = frames;
  }
  drop(): void {
    this.dropped = true;
    this.pause();
    this.urls = [];
    this.small = this.strip = this.poster = null;
  }
  get blank(): boolean {
    return !this.poster && !this.small;
  }

  /** Paints what is in the tank at t seconds, if that differs from `last`. Returns what it painted. */
  paint(canvas: HTMLCanvasElement, t: number, last: string): string {
    const all = this.frames;
    if (!all.length) {
      if (!this.poster) return last;
      if (last !== "poster") {
        [canvas.width, canvas.height] = [this.poster.width, this.poster.height];
        context(canvas).drawImage(this.poster, 0, 0);
      }
      return "poster";
    }
    // The end melts into the start, so the loop has no seam.
    const melt = Math.min(9, Math.floor(all.length / 3));
    const long = all.length - melt;
    const i = Math.floor(t * this.fps) % long;
    if (last === String(i)) return last;
    const { width, height } = all[i];
    if (canvas.width !== width || canvas.height !== height) [canvas.width, canvas.height] = [width, height];
    const g = context(canvas);
    g.globalAlpha = 1;
    g.drawImage(all[i], 0, 0, width, height);
    if (i < melt) {
      g.globalAlpha = 1 - (i + 1) / (melt + 1);
      g.drawImage(all[long + i], 0, 0, width, height);
      g.globalAlpha = 1;
    }
    return String(i);
  }
  /** Paints the moment at this share of the clip. */
  paintAt(canvas: HTMLCanvasElement, share: number, last: string): string {
    const s = this.strip;
    if (!s) return this.paint(canvas, 0, last);
    const i = clamp(Math.floor(share * s.n), 0, s.n - 1);
    if (last === `at ${i}`) return last;
    [canvas.width, canvas.height] = [s.w, s.h];
    context(canvas).drawImage(s.image, i * s.w, 0, s.w, s.h, 0, 0, s.w, s.h);
    return `at ${i}`;
  }

  /** Fills a box with the small moving picture, cropped to fit. */
  draw(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, t: number): void {
    const s = this.small;
    if (s) return cover(g, s, Math.floor((t * this.fps) / 2) % s.n, x, y, w, h);
    if (this.poster)
      return cover(g, { image: this.poster, n: 1, w: this.poster.width, h: this.poster.height }, 0, x, y, w, h);
    g.fillStyle = `rgb(${this.colours.avg.map((v) => Math.round(v * 255)).join(",")})`;
    g.fillRect(x, y, w, h);
  }
  /** The same from the strip: still number i of STRIP. */
  drawStill(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, i: number): void {
    if (this.strip) cover(g, this.strip, clamp(i, 0, this.strip.n - 1), x, y, w, h);
    else this.draw(g, x, y, w, h, 0);
  }
}

function cover(
  g: CanvasRenderingContext2D,
  s: { image: Picture; n: number; w: number; h: number },
  i: number,
  x: number,
  y: number,
  w: number,
  h: number,
): void {
  if (w <= 0 || h <= 0) return;
  const scale = Math.max(w / s.w, h / s.h);
  const [cw, ch] = [w / scale, h / scale];
  g.drawImage(s.image, i * s.w + (s.w - cw) / 2, (s.h - ch) / 2, cw, ch, x, y, w, h);
}

const films = new Map<string, Film>();
export function filmOf(media: MediaInfo): Film {
  let film = films.get(media.path);
  if (!film) films.set(media.path, (film = new Film(async () => media)));
  return film;
}
/** Lets go of the pictures of videos that are no longer here. */
export function keepFilms(paths: Set<string>): void {
  for (const [path, film] of films) {
    if (paths.has(path)) continue;
    film.drop();
    films.delete(path);
  }
}

const SHELF_FILMS = 48;
const past = new Map<string, Film>();
/** Read from the finished file, which may be long gone. Only the last ones seen are kept. */
export function filmOfRecord(h: HistoryRecord): Film {
  let film = past.get(h.id);
  if (film) past.delete(h.id);
  else film = new Film(async () => (await (await api()).probe([h.output_path]))[0]?.media ?? null);
  past.set(h.id, film);
  for (const [id, old] of past) {
    if (past.size <= SHELF_FILMS) break;
    old.drop();
    past.delete(id);
  }
  return film;
}
