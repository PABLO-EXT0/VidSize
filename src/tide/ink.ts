// The number. Drawn from outlines so everything about it can move: heavy files are set heavy,
// light ones light, and past the safe limit the round strokes turn to facets.
import { GLYPHS } from "./glyphs";
import { clamp, mix, Spring } from "./spring";

const EM = 2000,
  CAP = 1400 / EM,
  SPACE = 500;
const pot = (v: number) => 2 ** Math.ceil(Math.log2(Math.max(2, v)));

interface Slot {
  ch: string;
  age: number;
  wide: Spring;
  up: Spring;
}

export class Ink {
  canvas = document.createElement("canvas");
  g = this.canvas.getContext("2d") as CanvasRenderingContext2D;
  private slots: Slot[] = [];
  text = "";
  weight = new Spring(0.5, 26, 9);
  sharp = new Spring(0, 90, 13);
  fit = new Spring(1, 90, 17);
  version = 0;
  w = 10;
  h = 10;
  pad = 24;
  scale = 1;
  size = 100;
  room = 400;
  width = 0;
  /** Counting down, so figures roll the other way. */
  down = false;
  private dirty = true;

  /** size: the em in px. room: the widest it may get. scale: device pixels per px. */
  fitTo(size: number, room: number, scale: number): void {
    if (size === this.size && room === this.room && scale === this.scale) return;
    this.size = size;
    this.room = room;
    this.scale = scale;
    this.pad = Math.round(size * 0.1);
    this.w = room + this.pad * 2;
    this.h = Math.round(size * (CAP + 0.22));
    this.canvas.width = pot(this.w * scale);
    this.canvas.height = pot(this.h * scale);
    this.dirty = true;
  }
  set(text: string, still = false): void {
    if (text === this.text) return;
    const old = this.slots;
    this.slots = [...text].map((ch, i) => {
      const s = old[i] || { wide: new Spring(0, 130, 19), up: new Spring(0, 210, 19), age: 0, ch: "" };
      if (!old[i]) s.wide.x = still ? 0 : 0.0001;
      if (s.ch !== ch) {
        if (s.age > 0.13 && s.ch && s.ch !== " " && ch !== " " && !still) s.up.x = 0.1 * (this.down ? 1 : -1);
        s.ch = ch;
        s.age = 0;
      }
      return s;
    });
    this.text = text;
    this.dirty = true;
    if (still) this.measure(true);
  }
  private wide(ch: string): number {
    if (ch === " ") return SPACE * 0.78;
    const g = GLYPHS[ch] || GLYPHS["0"];
    return mix(g[1][0], g[1][1], this.weight.x) + g[1][2] * this.sharp.x;
  }
  private measure(now: boolean): void {
    let sum = 0;
    for (const s of this.slots) {
      s.wide.to = this.wide(s.ch);
      if (now) s.wide.jump(s.wide.to);
      sum += s.wide.to;
    }
    const full = (sum / EM) * this.size;
    this.fit.to = Math.min(1, this.room / Math.max(1, full));
    if (now) this.fit.jump(this.fit.to);
  }
  step(dt: number, still: boolean): void {
    const moving = (s: Spring) => s.x !== s.to || s.v !== 0;
    this.measure(still);
    let busy = this.dirty;
    for (const s of [this.weight, this.sharp, this.fit])
      if (moving(s)) {
        if (still) s.jump(s.to);
        else s.step(dt);
        busy = true;
      }
    for (const s of this.slots) {
      s.age += dt;
      if (moving(s.wide)) {
        s.wide.step(dt);
        busy = true;
      }
      if (moving(s.up)) {
        s.up.step(dt);
        busy = true;
      }
    }
    let x = 0;
    for (const s of this.slots) x += s.wide.x;
    this.width = (x / EM) * this.size * this.fit.x;
    if (busy) this.draw();
  }
  private draw(): void {
    const { g, canvas, scale, size, pad, h } = this;
    this.dirty = false;
    this.version++;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, canvas.width, canvas.height);
    g.setTransform(scale, 0, 0, scale, 0, 0);
    g.fillStyle = "#fff";
    const k = (size * this.fit.x) / EM,
      base = h / 2 + (CAP / 2) * size * this.fit.x;
    let x = pad;
    for (const s of this.slots) {
      const w = s.wide.x;
      // Each figure sits in the middle of its place while the place is still finding its width.
      if (s.ch !== " ") this.glyph(s.ch, x + ((w - this.wide(s.ch)) / 2) * k, base + s.up.x * size, k);
      x += w * k;
    }
  }
  private glyph(ch: string, x: number, y: number, k: number): void {
    const G = GLYPHS[ch];
    if (!G) return;
    const { g } = this,
      [ops, , A, B, S] = G,
      w = this.weight.x,
      sh = this.sharp.x * 2.1,
      facet = clamp(this.sharp.x, 0, 1);
    let i = 0,
      px = 0,
      py = 0;
    const at = () => A[i] + (B[i] - A[i]) * w + S[i++] * sh;
    g.beginPath();
    for (const op of ops) {
      if (op === "Z") {
        g.closePath();
        continue;
      }
      const a = at(),
        b = at();
      if (op === "Q") {
        const c = at(),
          d = at();
        g.quadraticCurveTo(
          x + mix(a, (px + c) / 2, facet) * k,
          y - mix(b, (py + d) / 2, facet) * k,
          x + c * k,
          y - d * k,
        );
        px = c;
        py = d;
      } else {
        if (op === "M") g.moveTo(x + a * k, y - b * k);
        else g.lineTo(x + a * k, y - b * k);
        px = a;
        py = b;
      }
    }
    g.fill();
  }
}
