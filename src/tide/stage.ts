// Holds the tank together: the water, the picture inside it, the number, and whoever paints them.
import { FlatPaint } from "./flat";
import { Film, type Colours } from "./film";
import { GLPaint, type Rgb, type Slot } from "./gl";
import { Ink } from "./ink";
import { clamp, mix } from "./spring";
import { Water } from "./water";

/** Where a picture lies: x, y, width, height. */
export type Box = [number, number, number, number];
type Tone = Record<"dark" | "avg" | "light" | "vivid", Rgb>;
const toneOf = ({ dark, avg, light, vivid }: Colours): Tone => ({
  dark: [...dark],
  avg: [...avg],
  light: [...light],
  vivid: [...vivid],
});
/** Without a graphics card the full water is far too slow. */
const SOFTWARE = /llvmpipe|softpipe|swiftshader|software rasterizer|microsoft basic/i;

export class Stage {
  readonly water = new Water();
  readonly ink = new Ink();
  paint: GLPaint | FlatPaint;
  tone: Tone = toneOf(new Film(async () => null).colours);
  toneTo: Tone = structuredClone(this.tone);
  /** Where words lie: the water behind them is kept dark enough to read on. */
  zone = { bottom: 600, right: 1e5, k: 1, line: 1, top: -100, topk: 0, dim: 0 };
  zoneTo = { k: 1, line: 1, dim: 0, topk: 0 };
  box: Box = [0, 0, 1, 1];
  boxNext: Box = [0, 0, 1, 1];
  expo = 1;
  private expoTo = 1;
  film: Film | null = null;
  private coming: Film | null = null;
  /** While trimming: the moment to show, as a share of the clip. */
  scrub: number | null = null;
  /** The two pictures of Compare. */
  pair: [HTMLCanvasElement, HTMLCanvasElement] | null = null;
  private awake = true;
  private clock = 0;
  private W = 1;
  private H = 1;
  private scale = 1;
  private inkFit: [number, number] | null = null;
  private tiny = document.createElement("canvas");
  private cell = document.createElement("canvas");
  private lastAmb = 0;
  private last = { film: "", next: "" };
  private slow = 16;
  private frames = 0;
  private quality = 1;

  constructor(private canvas: HTMLCanvasElement) {
    this.tiny.width = 16;
    this.tiny.height = 9;
    const paint = GLPaint.make(canvas);
    if (paint && !SOFTWARE.test(paint.renderer)) this.paint = paint;
    else {
      this.renew();
      this.paint = new FlatPaint(this.canvas);
    }
  }
  /** A canvas keeps the first kind of context it was asked for, so the other painter needs a new one. */
  private renew(): void {
    const fresh = this.canvas.cloneNode() as HTMLCanvasElement;
    this.canvas.replaceWith(fresh);
    this.canvas = fresh;
  }
  size(W: number, H: number): void {
    this.W = W;
    this.H = H;
    this.water.size(W, H);
    this.rescale();
  }
  private rescale(): void {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this.scale = Math.max(0.6, dpr * this.quality);
    this.paint.size(this.W, this.H, this.scale);
    if (this.inkFit) this.ink.fitTo(this.inkFit[0], this.inkFit[1], Math.max(1, dpr));
  }
  number(size: number, room: number): void {
    this.inkFit = [size, room];
    this.ink.fitTo(size, room, Math.max(1, Math.min(2, window.devicePixelRatio || 1)));
  }

  private colours(film: Film): void {
    const take = () => {
      this.toneTo = toneOf(film.colours);
      this.expoTo = clamp(0.6 / Math.max(film.colours.bright, 0.05), 0.62, 1.12);
    };
    take();
    film.onColours = take;
  }
  /** At once, for the very first picture. */
  settle(): void {
    this.tone = structuredClone(this.toneTo);
    this.expo = this.expoTo;
  }
  /** Puts a film in the tank at once. */
  show(film: Film): void {
    if (this.film === film) return;
    this.leave();
    this.film = film;
    this.last.film = "";
    this.colours(film);
    if (this.awake) film.play();
    else film.wake(true);
  }
  /** The film that was in the tank stops taking up room. */
  private leave(): void {
    if (!this.film) return;
    this.film.onColours = null;
    this.film.pause();
  }
  /** This one runs out through the floor while the next pours in from above. */
  pour(film: Film, x: number, onSwap: () => void, onDone: () => void): void {
    if (this.film === film && !this.coming) {
      onSwap();
      return;
    }
    if (this.water.still || !this.film) {
      this.show(film);
      onSwap();
      return;
    }
    if (this.coming !== film) this.coming?.pause();
    this.coming = film;
    this.last.next = "";
    this.colours(film);
    film.play();
    const w = this.water;
    if (w.pouring) return;
    w.pour(x, onSwap, () => {
      const next = this.coming;
      this.coming = null;
      if (!next) return;
      this.paint.swap();
      this.leave();
      this.film = next;
      this.last.film = this.last.next;
      onDone();
    });
  }
  awaken(on: boolean): void {
    this.awake = on;
    if (on) this.film?.play();
  }

  /** Where the picture lies so that its middle stays in the middle of the water. */
  private place(film: Film, top: number, out: Box): void {
    const { W, H } = this,
      body = Math.max(60, H - top),
      vw = film.w,
      vh = film.h;
    const wide = W / vw,
      tall = body / vh;
    let k = Math.max(wide, tall);
    // An upright clip in a wide tank would show a sliver. It keeps its height and mirrors at the sides.
    if (vh > vw && W > body) k = Math.max(tall, Math.min(wide, (H * 1.05) / vh));
    k *= 1.03;
    const w = vw * k,
      h = vh * k;
    out[0] = (W - w) / 2;
    out[1] = top + (body - h) / 2;
    out[2] = w;
    out[3] = h;
  }
  private feed(film: Film, slot: Slot): void {
    const last = this.last[slot];
    const now =
      this.scrub !== null && slot === "film"
        ? film.paintAt(this.cell, this.scrub, last)
        : film.paint(this.cell, this.water.still ? 0 : this.clock, last);
    if (now === last) return;
    this.last[slot] = now;
    this.paint.upload(slot, this.cell);
  }
  step(dt: number): void {
    const w = this.water,
      k = w.still ? 1 : 1 - Math.exp(-dt * 7);
    w.step(dt);
    if (this.awake) this.clock += dt;
    this.ink.step(dt, w.still);
    w.num.w = this.ink.width;
    w.num.h = this.ink.size * 0.7 * this.ink.fit.x;
    for (const name of ["dark", "avg", "light", "vivid"] as const)
      for (let i = 0; i < 3; i++) this.tone[name][i] = mix(this.tone[name][i], this.toneTo[name][i], k * 0.7);
    this.expo = mix(this.expo, this.expoTo, k);
    for (const n of ["k", "line", "dim", "topk"] as const) this.zone[n] = mix(this.zone[n], this.zoneTo[n], k);
  }
  draw(now: number): void {
    const w = this.water,
      top = clamp(mix(w.level.x, 0, clamp(w.compare.k.x, 0, 1)), 0, this.H);
    if (this.film) this.place(this.film, top, this.box);
    if (this.coming) this.place(this.coming, clamp(w.level.x, 0, this.H), this.boxNext);
    if (!this.pair) {
      if (this.film) this.feed(this.film, "film");
      if (this.coming) this.feed(this.coming, "next");
    } else {
      if (this.film) this.place(this.film, 0, this.box);
      this.boxNext = [...this.box];
    }
    const f = this.coming || this.film;
    if (f && now - this.lastAmb > 160) {
      this.lastAmb = now;
      f.draw(this.tiny.getContext("2d") as CanvasRenderingContext2D, 0, 0, 16, 9, this.clock);
      this.paint.ambient(this.tiny);
    }
    this.paint.paint(this);
  }
  /** Slow machine: fewer pixels first, then the plain painter. Called with every frame's length. */
  pace(ms: number): void {
    // A covered or sleeping window is not a slow machine.
    if (ms > 400) return;
    this.slow = mix(this.slow, Math.min(ms, 120), 0.05);
    this.frames++;
    // Nowhere near fast enough: fewer pixels won't save it, and nobody should wait to find out.
    if (this.frames > 24 && this.slow > 60 && this.paint.kind === "gl") return this.goFlat();
    if (this.frames < 70) return;
    if (this.slow > 24 && this.quality > 0.5) {
      this.quality = Math.max(0.5, this.quality * 0.78);
      this.frames = 0;
      this.slow = 16;
      this.rescale();
    } else if (this.slow > 48 && this.paint.kind === "gl") {
      this.goFlat();
    }
  }
  private goFlat(): void {
    this.renew();
    this.paint = new FlatPaint(this.canvas);
    this.quality = 1;
    this.frames = 0;
    this.slow = 16;
    this.last = { film: "", next: "" };
    this.rescale();
    if (this.pair) this.pairUp(...this.pair);
  }
  /** Two still pictures of the same moment, for Compare. */
  pairUp(before: HTMLCanvasElement, after: HTMLCanvasElement): void {
    this.pair = [before, after];
    this.paint.upload("film", before);
    this.paint.upload("next", after);
  }
  unpair(): void {
    if (!this.pair) return;
    this.pair = null;
    this.last.film = "";
  }
}
