// Small vessels: drinking glasses for the queue and the Shelf, capsules for switches, and the button that holds water.
import type { Film } from "./film";
import { clamp, mix, rnd, Spring } from "./spring";

const dprOf = () => Math.min(2, window.devicePixelRatio || 1);
function fit(canvas: HTMLCanvasElement, w: number, h: number): CanvasRenderingContext2D {
  const d = dprOf(),
    W = Math.round(w * d),
    H = Math.round(h * d);
  if (canvas.width !== W || canvas.height !== H) {
    canvas.width = W;
    canvas.height = H;
    canvas.style.width = w + "px";
    canvas.style.height = h + "px";
  }
  const g = canvas.getContext("2d") as CanvasRenderingContext2D;
  g.setTransform(d, 0, 0, d, 0, 0);
  return g;
}

export class Glass {
  private g: CanvasRenderingContext2D;
  level: Spring;
  /** 1 when the video went wrong. */
  murk = new Spring(0, 20, 8);
  /** 1 when this is the chosen one. */
  lit = new Spring(0, 90, 12);
  private tilt = new Spring(0, 74, 2.5);
  private wave = new Spring(0, 260, 3.6);
  private seed = rnd(60);
  private bub: { x: number; y: number; r: number }[] = [];
  private static tiny: HTMLCanvasElement | null = null;

  constructor(
    private canvas: HTMLCanvasElement,
    private w: number,
    private h: number,
    share = 0,
  ) {
    this.g = fit(canvas, w, h);
    this.level = new Spring(share, 64, 8.5);
  }
  resize(w: number, h: number): void {
    this.w = w;
    this.h = h;
    this.g = fit(this.canvas, w, h);
  }
  poke(v: number): void {
    this.tilt.v += clamp(v, -7, 7);
    this.wave.v += clamp(v * 0.8, -6, 6);
  }
  step(dt: number, t: number, o: { still: boolean; busy?: boolean; asleep?: boolean }): void {
    if (o.still) {
      this.level.jump(this.level.to);
      this.tilt.jump(0);
      this.wave.jump(0);
      this.murk.jump(this.murk.to);
      this.lit.jump(this.lit.to);
      return;
    }
    const was = this.level.x;
    this.level.step(dt);
    this.murk.step(dt);
    this.lit.step(dt);
    if (Math.abs(this.level.x - was) > 0.002) this.tilt.v += (this.level.x - was) * 14 * Math.sin(this.seed);
    this.tilt.to = o.asleep ? 0 : Math.sin(t * 0.9 + this.seed) * 0.022;
    this.tilt.step(dt);
    this.wave.step(dt);
    this.tilt.x = clamp(this.tilt.x, -0.55, 0.55);
    if (o.busy && rnd() < dt * 7) this.bub.push({ x: rnd(0.8, -0.8), y: 0, r: rnd(this.w * 0.035, this.w * 0.014) });
    for (let i = this.bub.length - 1; i >= 0; i--) {
      this.bub[i].y += dt * 0.75;
      if (this.bub[i].y > 1) this.bub.splice(i, 1);
    }
  }
  /** old draws the line where the water used to stand. fill is for a glass with no film in it. */
  draw(o: { film?: Film | null; at?: number; old?: boolean; broken?: boolean; fill?: string }): void {
    const { g, w, h } = this,
      cx = w / 2;
    g.clearRect(0, 0, w, h);
    const ry = Math.max(2.2, w * 0.072),
      y0 = ry + 1.5,
      y1 = h - 2.5 - ry * 0.3,
      topHalf = w / 2 - 1.5,
      foot = topHalf * 0.77;
    const half = (y: number) => mix(topHalf, foot, clamp((y - y0) / (y1 - y0), 0, 1));
    const thick = Math.max(1.1, w * 0.032),
      yb = y1 - Math.max(3, h * 0.07),
      yF = y0 + (yb - y0) * 0.15;
    const lit = this.lit.x,
      edge = mix(0.5, 0.95, lit);
    const vessel = (inset: number, from: number, to: number) => {
      const a = half(from) - inset,
        b = half(to) - inset,
        r = Math.min(7, w * 0.11);
      g.beginPath();
      g.moveTo(cx - a, from);
      g.lineTo(cx - b - 0.0, to - r);
      g.quadraticCurveTo(cx - b, to, cx - b + r, to + ry * 0.35);
      g.quadraticCurveTo(cx, to + ry * 0.9, cx + b - r, to + ry * 0.35);
      g.quadraticCurveTo(cx + b, to, cx + b, to - r);
      g.lineTo(cx + a, from);
    };
    vessel(0, y0, y1);
    g.closePath();
    g.fillStyle = "rgba(255,255,255,.055)";
    g.fill();
    const s = clamp(this.level.x, 0, 1.12);
    if (s > 0.012) {
      const yl = yb - s * (yb - yF),
        a = half(yl) - thick,
        lean = Math.tan(this.tilt.x),
        wv = this.wave.x * w * 0.05;
      const top = (u: number) => yl + lean * a * u + Math.sin(u * 4.4 + 0.6) * wv;
      g.save();
      vessel(thick, y0, yb);
      g.closePath();
      g.clip();
      g.beginPath();
      g.moveTo(cx - a - 4, h);
      g.lineTo(cx - a - 4, top(-1));
      for (let u = -1; u <= 1.001; u += 0.25)
        g.lineTo(cx + a * u, top(u) - ry * 0.8 * Math.sqrt(Math.max(0, 1 - u * u)) * 0.9);
      g.lineTo(cx + a + 4, top(1));
      g.lineTo(cx + a + 4, h);
      g.closePath();
      g.clip();
      const box: [number, number, number, number] = [
        cx - a - 2,
        yl - ry - Math.abs(lean) * a,
        a * 2 + 4,
        yb - yl + ry * 2.4 + Math.abs(lean) * a,
      ];
      if (o.film) {
        if (o.broken) {
          const c = (Glass.tiny ??= document.createElement("canvas"));
          c.width = 9;
          c.height = Math.max(3, Math.round((9 * box[3]) / box[2]));
          const tg = c.getContext("2d") as CanvasRenderingContext2D;
          tg.imageSmoothingEnabled = true;
          o.film.draw(tg, 0, 0, c.width, c.height, o.at ?? 0);
          g.imageSmoothingEnabled = false;
          g.drawImage(c, ...box);
          g.imageSmoothingEnabled = true;
        } else o.film.draw(g, ...box, o.at ?? 0);
      } else {
        g.fillStyle = o.fill || "rgba(236,246,248,.9)";
        g.fillRect(...box);
      }
      const m = clamp(this.murk.x, 0, 1);
      if (m > 0.01) {
        g.fillStyle = `rgba(92,82,58,${0.86 * m})`;
        g.fillRect(...box);
      }
      const sh = g.createLinearGradient(0, yl, 0, yb + ry);
      sh.addColorStop(0, "rgba(0,0,0,0)");
      sh.addColorStop(1, "rgba(0,0,0,.42)");
      g.fillStyle = sh;
      g.fillRect(...box);
      if (this.bub.length) {
        g.fillStyle = "rgba(255,255,255,.75)";
        for (const b of this.bub) {
          const y = mix(yb, yl, b.y);
          g.beginPath();
          g.arc(cx + b.x * (half(y) - thick - 2) * 0.8, y, b.r, 0, 6.3);
          g.fill();
        }
      }
      // The skin of it, seen a little from above.
      g.beginPath();
      for (let u = -1; u <= 1.001; u += 0.2)
        g.lineTo(cx + a * u, top(u) - ry * 0.8 * Math.sqrt(Math.max(0, 1 - u * u)) * 0.9);
      for (let u = 1; u >= -1.001; u -= 0.2)
        g.lineTo(cx + a * u, top(u) + ry * 0.8 * Math.sqrt(Math.max(0, 1 - u * u)));
      g.closePath();
      g.fillStyle = `rgba(255,255,255,${mix(0.34, 0.16, m)})`;
      g.fill();
      g.lineWidth = Math.max(0.9, w * 0.012);
      g.strokeStyle = `rgba(255,255,255,${mix(0.85, 0.4, m)})`;
      g.stroke();
      g.restore();
    }
    if (o.old) {
      // Where the water used to stand.
      const a = half(yF) - thick;
      g.beginPath();
      g.ellipse(cx, yF, a, ry * 0.8, 0, 0.06 * Math.PI, 0.94 * Math.PI);
      g.lineWidth = 1;
      g.strokeStyle = "rgba(255,255,255,.5)";
      g.stroke();
    }
    // The glass itself.
    g.lineWidth = Math.max(1.1, w * 0.02) + lit * 0.5;
    g.strokeStyle = `rgba(255,255,255,${edge})`;
    vessel(0, y0, y1);
    g.stroke();
    g.beginPath();
    g.ellipse(cx, y0, topHalf, ry, 0, 0, 6.2832);
    g.strokeStyle = `rgba(255,255,255,${edge * 0.92})`;
    g.stroke();
    g.beginPath();
    g.moveTo(cx - half(y0 + ry * 2.4) + thick * 2.6, y0 + ry * 2.4);
    g.lineTo(cx - half(yb - 4) + thick * 2.6, yb - 4);
    g.lineWidth = Math.max(1.4, w * 0.045);
    g.lineCap = "round";
    g.strokeStyle = `rgba(255,255,255,${0.16 + 0.12 * lit})`;
    g.stroke();
  }
}

/** A switch: a capsule half full. Flip it and it tips, and the water runs to the other end. */
export class Capsule {
  private w = 76;
  private h = 48;
  private g: CanvasRenderingContext2D;
  private lean: Spring;
  private full: Spring;
  private wash = new Spring(0, 90, 3.2);

  constructor(
    canvas: HTMLCanvasElement,
    private on: boolean,
  ) {
    this.g = fit(canvas, this.w, this.h);
    this.lean = new Spring(on ? 1 : -1, 150, 9);
    this.full = new Spring(on ? 1 : 0, 60, 12);
  }
  set(on: boolean): void {
    if (on === this.on) return;
    this.on = on;
    this.lean.to = on ? 1 : -1;
    this.full.to = on ? 1 : 0;
    this.wash.v += on ? -7 : 7;
  }
  step(dt: number, still: boolean): void {
    if (still) {
      this.lean.jump(this.lean.to);
      this.full.jump(this.full.to);
      this.wash.jump(0);
    } else {
      this.lean.step(dt);
      this.full.step(dt);
      this.wash.step(dt);
    }
  }
  draw(t: number, still: boolean): void {
    const { g, w, h } = this,
      th = this.lean.x * 0.24,
      r = 15,
      l = 17;
    g.clearRect(0, 0, w, h);
    g.save();
    g.translate(w / 2, h / 2);
    g.rotate(th);
    const cap = (k: number) => {
      g.beginPath();
      g.arc(-l, 0, r - k, Math.PI / 2, -Math.PI / 2);
      g.arc(l, 0, r - k, -Math.PI / 2, Math.PI / 2);
      g.closePath();
    };
    cap(0);
    g.fillStyle = "rgba(255,255,255,.09)";
    g.fill();
    g.save();
    cap(2.4);
    g.clip();
    g.rotate(-th);
    const a = clamp(this.wash.x, -0.7, 0.7) + (still ? 0 : Math.sin(t * 1.7) * 0.025),
      on = clamp(this.full.x, 0, 1);
    g.beginPath();
    g.moveTo(-60, 60);
    for (let x = -40; x <= 40; x += 5) g.lineTo(x, Math.tan(a) * x + (still ? 0 : Math.sin(x * 0.16 + t * 3) * 0.8));
    g.lineTo(60, 60);
    g.closePath();
    g.fillStyle = `rgba(255,255,255,${mix(0.38, 1, on)})`;
    g.fill();
    g.restore();
    cap(0);
    g.lineWidth = 1.7;
    g.strokeStyle = `rgba(255,255,255,${mix(0.7, 1, on)})`;
    g.stroke();
    g.beginPath();
    g.moveTo(-l + 2, -r + 5);
    g.lineTo(l - 8, -r + 5);
    g.lineWidth = 2;
    g.lineCap = "round";
    g.strokeStyle = "rgba(255,255,255,.30)";
    g.stroke();
    g.restore();
  }
}

/** The one big button holds water too. It sinks a little when you come near, and more when you press. */
export class Brim {
  private g: CanvasRenderingContext2D | null = null;
  private top = new Spring(0, 120, 8);
  private tilt = new Spring(0, 70, 3);
  private busy = true;
  private over = false;
  private w = 0;
  private h = 0;
  private off = new AbortController();
  private watcher = new ResizeObserver(() => this.measure());

  constructor(
    private b: HTMLElement,
    private canvas: HTMLCanvasElement,
  ) {
    const { signal } = this.off;
    const say = (to: number) => () => {
      this.top.to = to;
      this.busy = true;
    };
    b.addEventListener(
      "pointerenter",
      (e) => {
        this.over = true;
        say(0.17)();
        this.tilt.v += clamp((e.movementX || 4) * 0.12, -2.4, 2.4);
      },
      { signal },
    );
    b.addEventListener(
      "pointerleave",
      () => {
        this.over = false;
        say(0)();
      },
      { signal },
    );
    b.addEventListener(
      "pointermove",
      (e) => {
        this.tilt.v += clamp((e.movementX || 0) * 0.022, -0.5, 0.5);
        this.busy = true;
      },
      { signal },
    );
    b.addEventListener(
      "pointerdown",
      () => {
        say(0.26)();
        this.top.v += 3;
      },
      { signal },
    );
    b.addEventListener("pointerup", () => say(this.over ? 0.17 : 0)(), { signal });
    b.addEventListener("pointercancel", say(0), { signal });
    this.watcher.observe(b);
  }
  dispose(): void {
    this.off.abort();
    this.watcher.disconnect();
  }
  private measure(): void {
    const w = this.b.offsetWidth,
      h = this.b.offsetHeight;
    if (!w || (w === this.w && h === this.h)) return;
    this.w = w;
    this.h = h;
    this.g = fit(this.canvas, w, h);
    this.busy = true;
  }
  tick(dt: number, t: number, still: boolean): void {
    if (!this.busy || !this.g) return;
    if (still) {
      this.top.jump(this.top.to);
      this.tilt.jump(0);
    } else {
      this.top.step(dt);
      this.tilt.step(dt);
    }
    const { g, w, h } = this,
      r = Math.min(h / 2, 30),
      y = this.top.x * h,
      lean = clamp(this.tilt.x, -0.5, 0.5) * 9,
      amp = Math.min(3, Math.abs(this.top.x) * 13 + Math.abs(this.tilt.v) * 0.5);
    g.clearRect(0, 0, w, h);
    g.beginPath();
    g.roundRect(1, 1, w - 2, h - 2, r);
    g.save();
    g.clip();
    g.fillStyle = "rgba(255,255,255,.16)";
    g.fillRect(0, 0, w, h);
    g.beginPath();
    g.moveTo(-2, h + 2);
    for (let x = -2; x <= w + 8; x += 8)
      g.lineTo(
        x,
        Math.min(
          h * 0.3,
          y - (this.top.x < 0.01 ? 4 : 0) + ((x / w) * 2 - 1) * lean + Math.sin(x * 0.045 + t * 4) * amp,
        ),
      );
    g.lineTo(w + 8, h + 2);
    g.closePath();
    g.fillStyle = "#fff";
    g.fill();
    g.restore();
    g.beginPath();
    g.roundRect(1, 1, w - 2, h - 2, r);
    g.lineWidth = 1.6;
    g.strokeStyle = "#fff";
    g.stroke();
    if (
      this.top.to === 0 &&
      Math.abs(this.top.x) < 0.002 &&
      Math.abs(this.tilt.x) < 0.01 &&
      Math.abs(this.tilt.v) < 0.05
    )
      this.busy = false;
  }
}
