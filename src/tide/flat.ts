// The plain painter, for machines without WebGL: the same water, drawn with paths and clips.
import { ropeAt, type Rgb, type Slot } from "./gl";
import { clamp, mix } from "./spring";
import type { Box, Stage } from "./stage";
import type { Water } from "./water";

const css = (c: number[], a = 1) => `rgba(${c.map((v) => Math.round(clamp(v, 0, 1) * 255)).join(",")},${a})`;
const sheet = () => {
  const c = document.createElement("canvas");
  c.width = c.height = 2;
  return c;
};

interface Look {
  W: number;
  H: number;
  dark: Rgb;
  light: Rgb;
  vivid: Rgb;
  lv: number;
  cmp: number;
  murk: number;
  awake: number;
  p: Water["pouring"];
}

export class FlatPaint {
  readonly kind = "flat";
  readonly renderer = "";
  private s = 1;
  private g: CanvasRenderingContext2D;
  private own = { film: sheet(), next: sheet() };
  private film: HTMLCanvasElement | null = null;
  private next: HTMLCanvasElement | null = null;
  private tiny = document.createElement("canvas");

  constructor(private canvas: HTMLCanvasElement) {
    this.g = canvas.getContext("2d", { alpha: false }) as CanvasRenderingContext2D;
  }
  size(W: number, H: number, s: number): void {
    this.s = s;
    const w = Math.max(1, Math.round(W * s)),
      h = Math.max(1, Math.round(H * s));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
  }
  /** Copied, because the canvas it comes on is used again. */
  upload(slot: Slot, src: HTMLCanvasElement): void {
    const c = this.own[slot];
    if (c.width !== src.width || c.height !== src.height) {
      c.width = src.width;
      c.height = src.height;
    }
    c.getContext("2d")?.drawImage(src, 0, 0);
    this[slot] = c;
  }
  swap(): void {
    [this.film, this.next] = [this.next, this.film];
    [this.own.film, this.own.next] = [this.own.next, this.own.film];
  }
  ambient(): void {}

  /** The picture, mirrored at the sides when it is narrower than the tank. */
  private pic(g: CanvasRenderingContext2D, slot: Slot, box: Box, W: number): void {
    const src = this[slot];
    if (!src) return;
    const [x, y, w, h] = box;
    g.drawImage(src, x, y, w, h);
    for (let k = 1, l = x, r = x + w; (l > 0 || r < W) && k < 6; k++) {
      const flip = k % 2 === 1;
      for (const at of [l - w, r]) {
        if (at + w < 0 || at > W) continue;
        g.save();
        if (flip) {
          g.translate(2 * at + w, 0);
          g.scale(-1, 1);
        }
        g.drawImage(src, at, y, w, h);
        g.restore();
      }
      l -= w;
      r += w;
    }
  }
  /** Follows a row of heights from wall to wall, in steps where the water is broken. */
  private trace(g: CanvasRenderingContext2D, w: Water, row: Float32Array): void {
    const { W, N } = w,
      broke = w.broken.x > 0.5,
      S = w.block * 1.5;
    if (broke)
      for (let x = 0, i = 0; x < W; x += S, i++) {
        const j = Math.sin(i * 12.99 + Math.floor(w.t * 0.7 + i * 0.37) * 4.1) * 1.6,
          y = Math.round(row[w.col(x + S / 2)] / (S / 2) + Math.round(j) * 0.5) * (S / 2);
        if (i) g.lineTo(x, y);
        else g.moveTo(x, y);
        g.lineTo(x + S, y);
      }
    else
      for (let i = 0; i < N; i += 2) {
        const k = i + 2 >= N ? N - 1 : i;
        if (i) g.lineTo(k * w.dx, row[k]);
        else g.moveTo(0, row[0]);
      }
  }
  private body(g: CanvasRenderingContext2D, w: Water, row: Float32Array): void {
    g.beginPath();
    this.trace(g, w, row);
    g.lineTo(w.W + 2, w.H + 2);
    g.lineTo(-2, w.H + 2);
    g.closePath();
  }
  private down(g: CanvasRenderingContext2D, y0: number, y1: number, stops: [number, string][]): CanvasGradient {
    const l = g.createLinearGradient(0, y0, 0, y1);
    for (const [k, c] of stops) l.addColorStop(k, c);
    return l;
  }

  paint(s: Stage): void {
    const g = this.g,
      w = s.water,
      { W, H } = w,
      { dark, light, vivid, avg } = s.tone,
      z = s.zone,
      lv = w.level.x;
    const cmp = clamp(w.compare.k.x, 0, 1),
      murk = clamp(w.murk.x, 0, 1),
      awake = clamp(w.wake.x, 0, 1);
    g.setTransform(this.s, 0, 0, this.s, 0, 0);
    // The air, and the wet line where the water used to stand.
    g.fillStyle = this.down(g, 0, Math.max(lv, 1), [
      [0, css(dark.map((v) => v * 0.55))],
      [0.7, css(dark)],
      [1, css(dark.map((v, i) => v + avg[i] * 0.22))],
    ]);
    g.fillRect(0, 0, W, H);
    if (z.line > 0.01) {
      const y = w.line.x;
      g.beginPath();
      for (let x = 0; x <= W; x += 12) g.lineTo(x, y + Math.sin(x * 0.021) * 1.1 + Math.sin(x * 0.083 + 2) * 0.6);
      g.strokeStyle = css(light, 0.6 * z.line);
      g.lineWidth = 1.5;
      g.stroke();
      g.fillStyle = this.down(g, y, y + 30, [
        [0, css(light, 0.07 * z.line)],
        [1, css(light, 0)],
      ]);
      g.fillRect(0, y, W, 30);
    }
    const p = w.pouring;
    if (p && p.top < p.end) {
      g.save();
      g.beginPath();
      const a = Math.max(-10, p.top),
        b = Math.min(p.end, lv + 8);
      if (b > a) {
        for (let y = a; y <= b; y += 14) g.lineTo(p.x - p.w * (1 + 0.12 * Math.sin(y * 0.03 - w.t * 9)), y);
        for (let y = b; y >= a; y -= 14) g.lineTo(p.x + p.w * (1 + 0.12 * Math.sin(y * 0.026 - w.t * 8 + 2)), y);
        g.closePath();
        g.clip();
        this.pic(g, "next", [p.x - W * 0.3, 0, W * 0.6, H], W);
        g.fillStyle = css(light, 0.16);
        g.fillRect(p.x - p.w * 2, a, p.w * 4, b - a);
      }
      g.restore();
    }
    if (lv < H + 40) this.water(s, g, w, { W, H, dark, light, vivid, lv, cmp, murk, awake, p });
    // Words lie here.
    if (cmp < 0.99) {
      const k = z.k * (1 - cmp);
      g.fillStyle = this.down(g, z.bottom - 190, z.bottom + 40, [
        [0, "rgba(0,0,0,0)"],
        [1, `rgba(0,0,0,${0.62 * k})`],
      ]);
      g.fillRect(0, z.bottom - 190, W, H);
      const r = g.createLinearGradient(z.right - 200, 0, z.right + 30, 0);
      r.addColorStop(0, "rgba(0,0,0,0)");
      r.addColorStop(1, `rgba(0,0,0,${0.5 * k})`);
      g.fillStyle = r;
      g.fillRect(z.right - 200, 0, W, z.bottom);
      if (z.dim > 0.01) {
        g.fillStyle = `rgba(0,0,0,${z.dim * 0.6})`;
        g.fillRect(0, 0, W, H);
      }
    }
    this.rope(g, w);
    this.number(g, s, w);
    this.loose(g, w, light, avg);
  }

  private water(s: Stage, g: CanvasRenderingContext2D, w: Water, o: Look): void {
    const { W, H, dark, light, vivid, lv, cmp, murk, awake, p } = o,
      calm = 1 - cmp;
    // The far edge of the surface, then the water in front of it.
    if (cmp < 0.9) {
      this.body(g, w, w.back);
      g.fillStyle = css(
        light.map((v, i) => mix(v, vivid[i], 0.35)),
        0.42 * calm,
      );
      g.fill();
    }
    g.save();
    this.body(g, w, w.front);
    g.clip();
    g.fillStyle = css(dark);
    g.fillRect(0, 0, W, H);
    if (w.broken.x > 0.5 && !s.pair) {
      const B = w.block * 1.7,
        c = this.tiny,
        cw = Math.ceil(W / B),
        ch = Math.ceil(H / B);
      if (c.width !== cw || c.height !== ch) {
        c.width = cw;
        c.height = ch;
      }
      const t = c.getContext("2d") as CanvasRenderingContext2D;
      t.setTransform(1 / B, 0, 0, 1 / B, 0, 0);
      this.pic(t, "film", s.box, W);
      g.imageSmoothingEnabled = false;
      g.drawImage(c, 0, 0, cw * B, ch * B);
      g.imageSmoothingEnabled = true;
    } else if (p && this.next) {
      this.pic(g, "next", s.boxNext, W);
      g.save();
      g.beginPath();
      g.rect(0, p.split, W, H);
      g.clip();
      this.pic(g, "film", s.box, W);
      g.restore();
    } else this.pic(g, "film", s.box, W);
    if (s.expo < 1 && !s.pair) {
      g.fillStyle = `rgba(0,0,0,${1 - s.expo})`;
      g.fillRect(0, 0, W, H);
    }
    if (calm > 0.01) {
      g.globalAlpha = calm;
      const top = Math.max(0, lv - 30),
        tall = Math.max(1, H - top);
      for (let i = 0; i < 4; i++) {
        const x = W * (0.12 + 0.25 * i) + Math.sin(w.t * 0.23 + i * 2.1) * W * 0.07,
          wide = W * (0.035 + 0.02 * Math.sin(w.t * 0.4 + i));
        g.beginPath();
        g.moveTo(x, top);
        g.lineTo(x + wide, top);
        g.lineTo(x + wide * 2.2 - tall * 0.3, H);
        g.lineTo(x - tall * 0.42, H);
        g.closePath();
        g.fillStyle = this.down(g, top, top + 330, [
          [0, css(light, 0.13 * awake)],
          [1, css(light, 0)],
        ]);
        g.fill();
      }
      g.fillStyle = this.down(g, top, H, [
        [0, css(dark, 0.04)],
        [0.4, css(dark, 0.28)],
        [1, css(dark, 0.66)],
      ]);
      g.fillRect(0, top, W, tall);
      if (w.funnel.k.x > 0.01) this.funnel(g, w, light);
      for (const r of w.rings)
        if (r.a > 0.01) {
          g.beginPath();
          g.arc(r.x, r.y, r.r, 0, 6.3);
          g.strokeStyle = css(light, Math.min(0.75, r.a * 0.7));
          g.lineWidth = 2 + 9 * r.a;
          g.stroke();
        }
      if (w.glow.x > 0.004) {
        g.fillStyle = css(light, clamp(w.glow.x * 0.3, 0, 0.5));
        g.fillRect(0, 0, W, H);
      }
      g.globalAlpha = 1;
    }
    if (murk > 0.01) {
      g.fillStyle = `rgba(104,94,68,${0.85 * murk})`;
      g.fillRect(0, 0, W, H);
    }
    g.restore();
    if (calm > 0.01) {
      g.beginPath();
      this.trace(g, w, w.back);
      g.strokeStyle = css(light, 0.32 * calm);
      g.lineWidth = 1;
      g.stroke();
      g.beginPath();
      this.trace(g, w, w.front);
      g.strokeStyle = css(light, 0.16 * calm);
      g.lineWidth = 8;
      g.stroke();
      g.strokeStyle = css(light, 0.95 * calm);
      g.lineWidth = 1.8;
      g.stroke();
    }
    if (cmp > 0.004 && s.pair) {
      // The upright waterline, with the new picture to the right of it.
      const c = w.compare,
        dy = H / (w.N - 1),
        line = () => {
          for (let i = 0; i < w.N; i += 3) g.lineTo(c.x.x + c.h[i], i * dy);
          g.lineTo(c.x.x + c.h[w.N - 1], H + 2);
        };
      g.save();
      g.globalAlpha = cmp;
      this.pic(g, "film", s.box, W);
      g.beginPath();
      line();
      g.lineTo(W + 100, H + 2);
      g.lineTo(W + 100, 0);
      g.closePath();
      g.clip();
      this.pic(g, "next", s.boxNext, W);
      g.restore();
      g.beginPath();
      line();
      g.strokeStyle = css(light, 0.2 * cmp);
      g.lineWidth = 11;
      g.stroke();
      g.strokeStyle = css(light, cmp);
      g.lineWidth = 2.2;
      g.stroke();
    }
  }
  private funnel(g: CanvasRenderingContext2D, w: Water, light: Rgb): void {
    const f = w.funnel,
      x0 = f.at ?? f.x * w.W,
      y0 = w.surface(x0),
      side: [number, number][][] = [[], []];
    for (let d = 0; d < w.H - y0; d += 14) {
      const x =
          x0 + (Math.sin(d * 0.021 - f.phase * 0.62) * 7 + Math.sin(d * 0.047 - f.phase) * 3) * Math.min(1, d / 120),
        R = (27 * Math.exp(-d / 58) + 9 * Math.exp(-d / 210) + 2.4) * f.k.x;
      side[0].push([x - R, y0 + d]);
      side[1].push([x + R, y0 + d]);
    }
    g.beginPath();
    for (const q of side[0]) g.lineTo(...q);
    for (const q of side[1].reverse()) g.lineTo(...q);
    g.closePath();
    g.fillStyle = css(light, 0.24 * f.k.x);
    g.fill();
    g.strokeStyle = css(light, 0.5 * f.k.x);
    g.lineWidth = 1.2;
    g.stroke();
  }
  private rope(g: CanvasRenderingContext2D, w: Water): void {
    const r = w.rope,
      a = clamp(r.on.x, 0, 1);
    if (a < 0.01) return;
    for (let i = 0; i < r.n; i++) {
      const q = ropeAt(w, r.x[i], r.y[i]),
        al = a * q.a * (r.y[i] > w.surface(r.x[i]) + 5 ? 0.62 : 1);
      if (al < 0.01) continue;
      const j = Math.max(0, i - 1),
        k = Math.min(r.n - 1, i + 1),
        R = r.r * q.s,
        L = R * 1.72;
      g.save();
      g.globalAlpha = al;
      g.translate(r.x[i], r.y[i]);
      g.rotate(Math.atan2(r.y[k] - r.y[j], r.x[k] - r.x[j]));
      g.fillStyle = "rgba(255,190,170,.7)";
      g.fillRect(-r.gap / 2, -0.8, r.gap, 1.6);
      g.fillStyle = "#ff4a2e";
      g.beginPath();
      g.roundRect(-L, -R, L * 2, R * 2, R);
      g.fill();
      g.fillStyle = "rgba(255,225,212,.6)";
      g.fillRect(-L * 0.6, -R * 0.62, L * 1.2, R * 0.36);
      g.restore();
    }
  }
  private number(g: CanvasRenderingContext2D, s: Stage, w: Water): void {
    const n = w.num,
      ink = s.ink,
      show = clamp(n.show.x, 0, 1);
    if (show < 0.004) return;
    const iw = ink.w,
      ih = ink.h,
      k = ink.scale,
      cx = n.x - ink.pad + iw / 2,
      cy = n.y.x + n.dive.x * n.h * 1.3,
      wet = (i: number) => w.mid(i);
    const edge = (low: boolean) => {
      g.beginPath();
      for (let i = 0; i < w.N; i += 4) g.lineTo(i * w.dx, wet(i));
      g.lineTo(w.W + 60, wet(w.N - 1));
      g.lineTo(w.W + 60, low ? w.H + 300 : -300);
      g.lineTo(-60, low ? w.H + 300 : -300);
      g.closePath();
      g.clip();
    };
    const lean = () => {
      g.translate(cx, cy);
      g.rotate(n.tilt.x);
      g.translate(-iw / 2, -ih / 2);
    };
    g.save();
    g.globalAlpha = show;
    edge(false);
    lean();
    g.drawImage(ink.canvas, 0, 0, iw * k, ih * k, 0, 0, iw, ih);
    g.restore();
    // Under the water it bends: thin slices, each pushed a little aside.
    g.save();
    g.globalAlpha = show * 0.88 * (1 - 0.7 * clamp(n.dive.x, 0, 1));
    edge(true);
    lean();
    const from = clamp(n.wet - cy + ih / 2 - 24, 0, ih),
      wake = clamp(w.wake.x, 0, 1);
    for (let y = Math.floor(from); y < ih; y += 3) {
      const at = y + cy - ih / 2,
        d = clamp((at - n.wet) / 50, 0, 1),
        dx = (Math.sin(at * 0.085 - w.t * 2.3) * 1.9 + Math.sin(at * 0.041 + w.t * 1.5) * 2.6) * wake * (0.4 + 0.6 * d),
        h = Math.min(3, ih - y);
      g.drawImage(ink.canvas, 0, y * k, iw * k, h * k, dx, y, iw, h + 0.4);
    }
    g.restore();
  }
  private loose(g: CanvasRenderingContext2D, w: Water, light: Rgb, avg: Rgb): void {
    const dot = (x: number, y: number, r: number, ry = r) => {
      g.beginPath();
      g.ellipse(x, y, Math.max(0.1, r), Math.max(0.1, ry), 0, 0, 6.3);
    };
    g.lineWidth = 1.1;
    for (const b of w.bubbles) {
      dot(b.x, b.y, b.r);
      g.strokeStyle = css(light, 0.65);
      g.stroke();
    }
    for (const d of w.drops) {
      if (d.run && d.y - d.from > 6) {
        g.fillStyle = css(light, 0.09 * d.a);
        g.fillRect(d.x - d.r * 0.5, Math.max(d.from, d.y - 150), d.r, Math.min(150, d.y - d.from));
      }
      dot(d.x, d.y, d.r, d.r * 1.2);
      g.fillStyle = css(
        avg.map((v, i) => mix(v, light[i], 0.45)),
        0.75 * d.a,
      );
      g.fill();
    }
    g.fillStyle = css(light, 0.9);
    for (const d of w.spray) {
      dot(d.x, d.y, d.r);
      g.fill();
    }
    for (const d of w.falling) {
      dot(d.x, d.y, d.r, d.r * 1.4);
      g.fill();
    }
  }
}
