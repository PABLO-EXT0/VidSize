// The tank as a body: how the water moves. Nothing here draws.
// The surface is a row of 256 springs that pull on their neighbours. The mean height (the file size) is one more spring.
import { clamp, mix, rnd, Spring } from "./spring";

const N = 256;
const f32 = (n = N): Float32Array => new Float32Array(n);

/** On the glass. The ones that run leave a track. */
interface Drop {
  x: number;
  y: number;
  r: number;
  v: number;
  run: boolean;
  s: number;
  from: number;
  wait: number;
  a: number;
  sway: number;
  gone?: boolean;
}
interface Spray {
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  s: number;
}
interface Bubble {
  x: number;
  y: number;
  r: number;
  s: number;
  v: number;
}
interface Falling {
  x: number;
  y: number;
  v: number;
  r: number;
  then?: () => void;
}
interface Finger {
  x: number;
  y: number;
  wide: number;
  vy: number;
}
/** One video running out through the floor while the next falls in. */
interface Pour {
  t: number;
  x: number;
  from: number;
  swap?: () => void;
  done?: () => void;
  split: number;
  top: number;
  end: number;
  w: number;
  hit: boolean;
  v: number;
  fall: number;
  drop: number;
}

export class Water {
  N = N;
  W = 1280;
  H = 800;
  t = 0;
  age = 0;
  /** Heights on the glass: where the water used to stand, empty, and the camera's eye. */
  line = new Spring(112, 90, 15);
  floor = 600;
  eye = 240;
  level = new Spring(400, 95, 11);
  h = f32();
  v = f32();
  amb = f32();
  front = f32();
  back = f32();
  slope = f32();
  wake = new Spring(1, 10, 6.4); // 1 alive, 0 still as glass
  murk = new Spring(0, 14, 7.5);
  glow = new Spring(0, 30, 6);
  broken = new Spring(0, 160, 17); // the surface turns to steps
  block = 12;
  quality = 1;
  funnel = { x: 0.74, at: null as number | null, k: new Spring(0, 26, 8), phase: 0 };
  rings = Array.from({ length: 4 }, () => ({ x: 0, y: 0, r: 0, a: 0, top: 0 }));
  drops: Drop[] = [];
  spray: Spray[] = [];
  bubbles: Bubble[] = [];
  falling: Falling[] = [];
  finger: Finger | null = null; // what is holding the surface
  near = { x: 0, y: 0, vx: 0, on: 0 };
  strain = 0;
  bubbling = 0;
  wet = 1; // how much the glass above still drips
  rope = {
    on: new Spring(0, 40, 11),
    at: new Spring(400, 90, 15),
    x: f32(4),
    y: f32(4),
    v: f32(4),
    n: 0,
    r: 6,
    gap: 30,
  };
  num = {
    x: 44,
    w: 600,
    h: 170,
    y: new Spring(400, 150, 13),
    tilt: new Spring(0, 60, 7),
    show: new Spring(1, 90, 18),
    dive: new Spring(0, 60, 13),
    min: 0,
    max: 9999,
    wet: 400,
  };
  pouring: Pour | null = null; // one video running out, the next coming in
  compare = { k: new Spring(0, 60, 15), x: new Spring(640, 220, 26), h: f32(), v: f32(), held: null as number | null };
  slosh = 1;
  label = 206; // how far in from the right wall the labels reach
  still = false;
  dx = 1;
  /** How fast a wave runs. */
  c = 900;
  small = false;
  private sized = false;

  size(W: number, H: number) {
    const grew = this.W ? W / this.W : 1,
      first = !this.sized;
    this.sized = true;
    this.W = W;
    this.H = H;
    this.dx = W / (N - 1);
    this.c = clamp(W * 0.74, 380, 1150);
    this.small = W < 560;
    const r = this.rope;
    r.r = this.small ? 4.6 : 6.4;
    r.gap = this.small ? 20 : 31;
    const n = Math.max(6, Math.round(W / r.gap) + 1);
    if (n !== r.n) {
      r.n = n;
      r.x = f32(n);
      r.y = f32(n).fill(r.at.x);
      r.v = f32(n);
    }
    for (let i = 0; i < n; i++) r.x[i] = (W * i) / (n - 1);
    this.compare.x.to = this.compare.x.x = this.compare.x.x * grew;
    for (const s of [this.drops, this.spray, this.bubbles]) for (const d of s) d.x *= grew;
    // The window was shaken, so the water sloshes.
    if (!first && !this.still)
      for (let i = 0; i < N; i++) this.v[i] += (i / (N - 1) - 0.5) * clamp((grew - 1) * 9000, -260, 260);
  }
  /** Height on the glass of a share of the original. */
  yOf(share: number): number {
    return this.line.to + (1 - share) * (this.floor - this.line.to);
  }
  shareAt(y: number): number {
    return 1 - (y - this.line.to) / Math.max(1, this.floor - this.line.to);
  }
  col(x: number): number {
    return clamp(Math.round((x / this.W) * (N - 1)), 0, N - 1);
  }
  surface(x: number): number {
    return this.front[this.col(x)];
  }

  /** Pushes the surface at x. Down is positive. */
  push(x: number, v: number, spread = 26): void {
    if (this.still) return;
    const a = this.col(x - spread * 3),
      b = this.col(x + spread * 3);
    for (let i = a; i <= b; i++) {
      const d = (i * this.dx - x) / spread;
      this.v[i] += v * Math.exp(-d * d);
    }
  }
  ring(x: number, y: number, a = 1): void {
    if (this.still) return;
    const r = this.rings.reduce((o, q) => (q.a < o.a ? q : o));
    Object.assign(r, { x, y, r: 2, a });
  }
  splash(x: number, y: number, n: number, vx = 0, vy = -260, wide = 1) {
    if (this.still) return;
    for (let i = 0; i < n && this.spray.length < 90; i++) {
      const k = rnd();
      this.spray.push({
        x: x + rnd(14, -14) * wide,
        y: y - 2,
        vx: vx * rnd(1, 0.35) + rnd(150, -150) * wide,
        vy: vy * (0.4 + 0.9 * k) + rnd(40, -40),
        r: rnd(this.small ? 2.6 : 3.6, 1) * (1.15 - k * 0.5),
        s: rnd(),
      });
    }
  }
  /** A bead or a running drop left on the glass. */
  bead(x: number, y: number, r: number, run = false): void {
    if (this.drops.length > (this.small ? 46 : 84)) return;
    this.drops.push({ x, y, r, v: 0, run, s: rnd(), from: y, wait: rnd(3.5, 0.2), a: 0, sway: rnd(6.28) });
  }
  /** The last drop: falls from the top and lands with one clean ring. */
  lastDrop(x: number, then?: () => void): void {
    this.falling.push({ x, y: this.line.x - 30, v: 0, r: this.small ? 6 : 8.5, then });
  }

  /** x, y follow the finger. wide: half the width of what is held (the number is wide, a fingertip is not). */
  hold(x: number, y: number, wide = 0): void {
    this.finger = { x, y, wide, vy: 0 };
  }
  moveTo(x: number, y: number): void {
    const f = this.finger;
    if (f) {
      f.x = x;
      f.y = y;
    }
  }
  letGo(): void {
    this.finger = null;
  }

  pour(x: number, swap?: () => void, done?: () => void): void {
    this.pouring = {
      t: 0,
      x,
      from: this.level.x,
      swap,
      done,
      split: -1e4,
      top: -1e4,
      end: -1e4,
      w: this.small ? 24 : 46,
      hit: false,
      v: 700,
      fall: 0,
      drop: 600,
    };
  }

  step(dt: number): void {
    dt = Math.min(dt, 0.05);
    const { h, v, amb, W, H, dx } = this;
    this.age += dt;
    this.wake.step(dt);
    this.murk.step(dt);
    this.glow.step(dt);
    this.broken.step(dt);
    this.line.step(dt);
    const awake = clamp(this.wake.x, 0, 1.4);
    this.t += dt * awake;
    const t = this.t;
    if (this.still) return this.settle();

    // The mean height.
    const was = this.level.x;
    if (this.pouring) this.stepPour(dt);
    else this.level.step(dt);
    const dl = this.level.x - was;

    // Water that rises or falls as a whole leans as it goes.
    if (Math.abs(dl) > 0.02) {
      const lean = this.slosh * clamp(dl, -24, 24) * 0.62;
      for (let i = 0; i < N; i++)
        v[i] += lean * Math.cos((Math.PI * i) / (N - 1)) + lean * 0.35 * Math.cos((3 * Math.PI * i) / (N - 1));
      // Falling water leaves the glass above it wet.
      if (dl > 0.35 && this.wet > 0.05) {
        const chance = dl * (this.small ? 0.05 : 0.085);
        for (let n = Math.floor(chance + rnd()); n > 0; n--)
          this.bead(rnd(W), this.level.x - rnd(26, 6), rnd() < 0.24 ? rnd(4.4, 3) : rnd(2.4, 0.9), rnd() < 0.3);
      }
    }

    // Slow swell under everything.
    const A = (this.small ? 0.62 : 1) * awake;
    for (let i = 0; i < N; i++) {
      const x = i * dx;
      amb[i] =
        A *
        (3.1 * Math.sin(x * 0.0061 + t * 0.92) +
          2.2 * Math.sin(x * 0.0137 - t * 1.31) +
          1.15 * Math.sin(x * 0.031 + t * 2.05) +
          0.5 * Math.sin(x * 0.067 - t * 3.1));
    }

    this.stepNear(dt);
    this.stepFunnel(dt);

    const f = this.finger;
    const c2 = (this.c * this.c) / (dx * dx);
    const sub = Math.ceil((this.c * dt * 1.6) / dx),
      q = dt / sub;
    const damp = mix(7, 0.95, clamp(awake, 0, 1)) + this.murk.x * 5,
      visc = mix(1.4, 0.55, clamp(awake, 0, 1)) * (90 / (dx * dx));
    const pull = 5.5;
    for (let s = 0; s < sub; s++) {
      let left = h[0],
        lv = v[0];
      for (let i = 0; i < N; i++) {
        const right = i < N - 1 ? h[i + 1] : h[i],
          rv = i < N - 1 ? v[i + 1] : v[i];
        const here = h[i],
          hv = v[i];
        v[i] = hv + (c2 * (left - 2 * here + right) - pull * here - damp * hv + visc * (lv - 2 * hv + rv)) * q;
        left = here;
        lv = hv;
      }
      for (let i = 0; i < N; i++) h[i] += v[i] * q;
      if (f) this.grip(f);
    }
    // Waves carry no water in or out.
    let sum = 0;
    for (let i = 0; i < N; i++) sum += h[i];
    sum /= N;
    const keep = f ? 0.1 : 1;
    for (let i = 0; i < N; i++) h[i] = clamp(h[i] - sum * keep, -H, H);

    this.shape();
    this.stepNumber(dt);
    this.stepRope(dt);
    this.stepRings(dt);
    this.stepDrops(dt);
    this.stepBubbles(dt);
    this.stepCompare(dt);
  }

  /** Front and back edge of the surface, seen by an eye that stays where it is. */
  shape(): void {
    const { h, amb, front, back, slope, dx, level } = this;
    const deep = clamp((level.x - this.eye) * 0.108, this.small ? -13 : -18, this.small ? 24 : 40);
    const shake = this.strain > 0.55 && this.finger ? (this.strain - 0.55) * 3.4 : 0;
    for (let i = 0; i < N; i++) {
      let y = level.x + h[i] + amb[i];
      if (shake) {
        const d = (i * dx - (this.finger?.x ?? 0)) / 160;
        y += shake * Math.sin(this.age * 62 + i * 0.9) * Math.exp(-d * d);
      }
      front[i] = y;
    }
    for (let i = 0; i < N; i++) {
      const a = Math.max(0, i - 3),
        b = Math.min(N - 1, i + 3);
      slope[i] = (front[b] - front[a]) / ((b - a) * dx);
      // The far edge is the same water, further off and a little later.
      const j = clamp(i + 7, 0, N - 1),
        g = clamp(i - 9, 0, N - 1);
      back[i] = level.x - deep + 0.34 * (h[j] + h[g]) + 0.5 * amb[N - 1 - i];
    }
  }

  /** The point under the finger is exactly under the finger. Its neighbours are drawn along. */
  private grip(f: Finger): void {
    const { h, v, amb, dx, level } = this;
    const R = f.wide ? 70 : this.small ? 46 : 74,
      reach = f.wide + R * 2.4;
    const a = this.col(f.x - reach),
      b = this.col(f.x + reach);
    const want = f.y - level.x;
    for (let i = a; i <= b; i++) {
      const far = Math.max(0, Math.abs(i * dx - f.x) - f.wide) / R;
      const w = Math.exp(-far * far);
      const k = w > 0.985 ? 1 : w * w * 0.09;
      const target = want - amb[i];
      h[i] += (target - h[i]) * k;
      v[i] += (f.vy - v[i]) * k;
    }
  }

  private stepNear(dt: number): void {
    const m = this.near;
    if (m.on <= 0 || this.finger) return;
    const { h, v, dx } = this;
    const i0 = this.col(m.x),
      y = this.front[i0] || this.level.x,
      d = m.y - y,
      reach = 150;
    if (Math.abs(d) < reach) {
      const k = 1 - Math.abs(d) / reach,
        R = 88;
      // It rises to meet a finger above it, and hollows a little under one inside it.
      const want = d < 0 ? Math.max(d, -34 * k * k) : 9 * k * k;
      const a = this.col(m.x - R * 2.2),
        b = this.col(m.x + R * 2.2);
      for (let i = a; i <= b; i++) {
        const e = (i * dx - m.x) / R,
          g = Math.exp(-e * e);
        v[i] += (want * g - h[i] * g) * 62 * dt * m.on;
        v[i] -= m.vx * e * g * 0.034 * k * m.on;
      }
      const quick = Math.abs(m.vx);
      if (Math.abs(d) < 34 && quick > 900 && rnd() < quick / 5200)
        this.splash(m.x, y, 1 + Math.floor(quick / 1500), m.vx * 0.3, -170 - quick * 0.07, 0.6);
    }
    m.vx *= Math.exp(-dt * 9);
  }

  private stepFunnel(dt: number): void {
    const f = this.funnel;
    f.k.step(dt);
    if (f.k.x < 0.002) return;
    const x = f.x * this.W + Math.sin(this.t * 1.2) * 9,
      R = this.small ? 30 : 46;
    f.at = x;
    f.phase += dt * (5 + this.bubbling * 1.6) * clamp(this.wake.x, 0, 1);
    const dip = f.k.x * (this.small ? 34 : 52);
    const { h, v, dx } = this;
    for (let i = this.col(x - R * 3), b = this.col(x + R * 3); i <= b; i++) {
      const e = Math.abs(i * dx - x) / R,
        g = Math.exp(-e * 1.25) * 1.12;
      v[i] += (dip * Math.min(1, g) - h[i]) * 130 * dt * Math.min(1, g * 1.4);
    }
  }

  private stepPour(dt: number): void {
    const p = this.pouring,
      { H } = this;
    if (!p) return;
    p.t += dt;
    const deep = H + 70;
    if (!p.hit) {
      // Out through the floor.
      const k = clamp(p.t / 0.36, 0, 1);
      const y = mix(p.from, Math.max(p.from, mix(p.from, deep, 0.86)), k * k * k * 0.4 + k * k * 0.6);
      this.level.v = (y - this.level.x) / Math.max(dt, 1e-3);
      this.level.x = y;
      p.split = y;
    } else {
      this.level.step(dt);
      p.v += 5200 * dt;
      p.split += p.v * dt;
    }
    // The next one, from above.
    if (p.t > 0.1) {
      p.fall += 5200 * dt;
      p.end = Math.min(p.end < -9e3 ? -60 : p.end + p.fall * dt, this.level.x + 26);
      if (p.top < -9e3) p.top = -200;
      if (p.t > 0.52) {
        p.drop += 5200 * dt;
        p.top += p.drop * dt;
      }
    }
    if (!p.hit && p.t >= 0.36) {
      p.hit = true;
      p.v = 700;
      p.split = this.level.x + 2;
      this.level.v = 0;
      p.swap?.();
      this.splash(p.x, this.level.x, this.small ? 12 : 22, 0, -520, 1.7);
      this.push(p.x, 620, p.w * 1.3);
    }
    if (p.hit && p.top < this.level.x) this.push(p.x, 2600 * dt, p.w);
    if (p.t > 1.25 || (p.hit && p.split > H + 120 && p.top > this.level.x)) {
      const d = p.done;
      this.pouring = null;
      d?.();
    }
  }

  /** The number is a thing afloat: it rides the mean of the water it lies on, and leans with it. */
  private stepNumber(dt: number): void {
    const n = this.num;
    n.show.step(dt);
    n.dive.step(dt);
    const a = this.col(n.x),
      b = Math.max(a + 2, this.col(n.x + n.w)),
      m = (a + b) >> 1;
    let l = 0,
      r = 0;
    for (let i = a; i < m; i++) l += this.mid(i);
    for (let i = m; i <= b; i++) r += this.mid(i);
    l /= m - a;
    r /= b - m + 1;
    const y = clamp((l + r) / 2, n.min, n.max);
    n.wet = (l + r) / 2;
    if (this.finger?.wide) {
      n.y.v = 0;
      n.y.x = n.y.to = clamp(this.finger.y + (this.mid(m) - this.front[m]) * 0.5, n.min, n.max);
    } else {
      n.y.to = y;
      n.y.step(dt);
    }
    n.tilt.to = clamp(((r - l) / Math.max(1, n.w / 2)) * 0.62, -0.075, 0.075);
    n.tilt.step(dt);
  }
  /** Where something standing in the middle of the tank meets the water. */
  mid(i: number): number {
    return this.back[i] + (this.front[i] - this.back[i]) * 0.56;
  }

  private stepRope(dt: number): void {
    const r = this.rope,
      { x, y, v, n } = r;
    r.on.step(dt);
    r.at.step(dt);
    if (r.on.x < 0.004 && r.on.to === 0) return;
    const at = r.at.x,
      W = this.W,
      sag = this.small ? 15 : 24,
      f = this.finger;
    const sub = 5,
      q = dt / sub,
      awake = clamp(this.wake.x, 0.15, 1);
    for (let s = 0; s < sub; s++) {
      for (let i = 1; i < n - 1; i++) {
        const u = (2 * x[i]) / W - 1,
          bow = 1 - u * u;
        const water = this.mid(this.col(x[i]));
        // Afloat where the water is at the rope. Under it the walls hold it down, above it it hangs.
        const want = clamp(water, at - 7 * bow - 1.6 * awake * Math.sin(this.t * 1.1 + x[i] * 0.011), at + sag * bow);
        const firm = want === water ? 420 : 110;
        v[i] +=
          (firm * (want - y[i]) + 900 * (y[i - 1] - 2 * y[i] + y[i + 1]) - (want === water ? 14 : 4.2) * v[i]) * q;
      }
      if (this.strain > 0 && f) {
        // Pressed on the rope, it bends under the finger.
        for (let i = 1; i < n - 1; i++) {
          const d = Math.max(0, Math.abs(x[i] - f.x) - f.wide) / r.gap;
          if (d < 1.5 && y[i] < f.y) {
            y[i] = mix(y[i], f.y, d < 0.6 ? 1 : 0.35);
            v[i] = 0;
          }
        }
      }
      for (let i = 1; i < n - 1; i++) y[i] += v[i] * q;
      y[0] = y[n - 1] = at;
    }
  }

  private stepRings(dt: number): void {
    for (const r of this.rings) {
      if (r.a <= 0.004) {
        r.a = 0;
        continue;
      }
      const was = r.r;
      r.r += (this.small ? 300 : 430) * dt;
      r.a *= Math.exp(-dt * 2.1);
      // Where the ring meets the surface, the surface feels it.
      const y = this.surface(r.x),
        d = r.y - y;
      if (d > 0 && r.r > d) {
        const a = Math.sqrt(Math.max(0, was * was - d * d)),
          b = Math.sqrt(r.r * r.r - d * d);
        for (const side of [-1, 1]) this.push(r.x + (side * (a + b)) / 2, -58 * r.a, 16);
      }
    }
  }

  private stepDrops(dt: number): void {
    const { drops, spray, W, H } = this;
    // A few always run from the old line: it was full a moment ago.
    if (this.wet > 0.05 && this.level.x > this.line.x + 60 && rnd() < dt * this.wet * (this.small ? 0.55 : 0.95))
      this.bead(rnd(W * 0.98, W * 0.02), this.line.x + rnd(6, 1), rnd(4.6, 3), true);
    for (let i = drops.length - 1; i >= 0; i--) {
      const d = drops[i],
        y = this.surface(d.x);
      d.a = Math.min(1, d.a + dt * 5);
      if (d.run) {
        d.wait -= dt;
        if (d.wait < 0) {
          // Stick, then slip.
          const slip = 0.5 + 0.5 * Math.sin(d.y * 0.045 + d.s * 40);
          d.v += (26 + 210 * slip * slip * d.r * 0.24 - d.v) * Math.min(1, dt * 5);
          d.y += d.v * dt;
          d.x += Math.sin(d.y * 0.05 + d.sway) * d.v * 0.045 * dt * 6 * 0.3;
          if (d.r > 2.2) d.r -= dt * 0.12;
        }
        // It takes the beads in its way with it.
        for (let j = drops.length - 1; j >= 0; j--) {
          const e = drops[j];
          if (e !== d && !e.run && Math.abs(e.x - d.x) < d.r + e.r && Math.abs(e.y - d.y) < d.r + e.r + 1) {
            d.r = Math.min(5.4, d.r + e.r * 0.22);
            e.gone = true;
          }
        }
      } else {
        d.r -= dt * 0.035;
        if (d.r < 0.6) d.gone = true;
      }
      if (d.y > y - 1) {
        d.gone = true;
        if (d.run) {
          this.push(d.x, 26 + d.r * 5, 9);
        }
      }
    }
    this.drops = drops.filter((d) => !d.gone);
    for (let i = spray.length - 1; i >= 0; i--) {
      const s = spray[i];
      s.vy += 1500 * dt;
      s.x += s.vx * dt;
      s.y += s.vy * dt;
      if (s.x < 1 || s.x > W - 1) {
        if (rnd() < 0.4 && s.y > 0) this.bead(clamp(s.x, 3, W - 3), s.y, s.r, true);
        spray.splice(i, 1);
        continue;
      }
      if (s.vy > 0 && s.y > this.surface(s.x)) {
        this.push(s.x, 20 + s.r * 9, 8);
        spray.splice(i, 1);
      } else if (s.y > H + 20) spray.splice(i, 1);
    }
    for (let i = this.falling.length - 1; i >= 0; i--) {
      const d = this.falling[i];
      d.v += 2100 * dt;
      d.y += d.v * dt;
      const y = this.surface(d.x);
      if (d.y > y - 3) {
        this.falling.splice(i, 1);
        this.push(d.x, 430, this.small ? 15 : 20);
        this.splash(d.x, y, 7, 0, -330, 0.5);
        this.ring(d.x, y + 2, 1.5);
        d.then?.();
      }
    }
  }

  private stepBubbles(dt: number): void {
    const { bubbles, W, H } = this,
      awake = clamp(this.wake.x, 0, 1);
    const rate = (this.small ? 0.8 : 1.5) + this.bubbling * (this.small ? 6 : 11);
    if (this.level.x < H - 40 && bubbles.length < (this.small ? 40 : 80) && rnd() < dt * rate * awake) {
      const f = this.funnel,
        by = this.bubbling > 0.05 && rnd() < 0.72;
      bubbles.push({
        x: by ? (f.at ?? f.x * W) + rnd(60, -60) : rnd(W),
        y: H + 8,
        r: rnd() < 0.15 ? rnd(5.6, 3.6) : rnd(3, 1.1),
        s: rnd(6.28),
        v: 0,
      });
    }
    for (let i = bubbles.length - 1; i >= 0; i--) {
      const b = bubbles[i];
      b.v += ((46 + b.r * 17 + this.bubbling * 26) * awake - b.v) * Math.min(1, dt * 3);
      b.y -= b.v * dt;
      b.x += Math.sin(this.t * 3.4 + b.s + b.y * 0.02) * 13 * dt * awake;
      const y = this.surface(b.x);
      if (b.y < y + b.r * 0.6) {
        this.push(b.x, -14 - b.r * 5, 7);
        if (b.r > 3.4) this.splash(b.x, y, 1, 0, -120, 0.2);
        bubbles.splice(i, 1);
      }
    }
  }

  /** Compare: a waterline that stands upright. */
  private stepCompare(dt: number): void {
    const c = this.compare;
    c.k.step(dt);
    if (c.k.x < 0.002 && c.k.to === 0) return;
    const was = c.x.x;
    c.x.step(dt);
    const { h, v } = c,
      dy = this.H / (N - 1),
      c2 = (640 * 640) / (dy * dy),
      sub = Math.ceil((640 * dt * 1.15) / dy),
      q = dt / sub;
    const moved = c.x.x - was;
    for (let i = 0; i < N; i++) {
      const y = i * dy,
        near = c.held === null ? 0.2 : Math.exp(-(((y - c.held) / 120) ** 2));
      v[i] -= moved * (1 - near) * 5.5;
    }
    for (let s = 0; s < sub; s++) {
      let a = h[0];
      for (let i = 0; i < N; i++) {
        const here = h[i],
          b = i < N - 1 ? h[i + 1] : here;
        v[i] += (c2 * (a - 2 * here + b) - 26 * here - 3.4 * v[i]) * q;
        a = here;
      }
      for (let i = 0; i < N; i++) h[i] = clamp(h[i] + v[i] * q, -90, 90);
      if (c.held !== null) {
        const k = clamp(Math.round(c.held / dy), 1, N - 2);
        for (let i = k - 1; i <= k + 1; i++) {
          h[i] *= 0.5;
          v[i] *= 0.5;
        }
      }
    }
  }

  /** Reduced motion: everything is already where it is going. */
  private settle(): void {
    const jump = (s: Spring) => s.jump(s.to);
    if (this.pouring) {
      const p = this.pouring;
      this.pouring = null;
      p.swap?.();
      p.done?.();
    }
    [
      this.level,
      this.line,
      this.wake,
      this.murk,
      this.glow,
      this.broken,
      this.funnel.k,
      this.rope.on,
      this.rope.at,
      this.num.show,
      this.num.dive,
      this.compare.k,
      this.compare.x,
    ].forEach(jump);
    this.h.fill(0);
    this.v.fill(0);
    this.amb.fill(0);
    this.drops.length = this.spray.length = this.bubbles.length = 0;
    for (const d of this.falling.splice(0)) d.then?.();
    this.shape();
    const n = this.num,
      r = this.rope;
    n.wet = this.mid(this.col(n.x + n.w / 2));
    n.y.jump(clamp(n.wet, n.min, n.max));
    n.tilt.jump(0);
    for (let i = 0; i < r.n; i++) {
      const u = (2 * r.x[i]) / this.W - 1,
        bow = 1 - u * u;
      r.y[i] = clamp(this.mid(this.col(r.x[i])), r.at.x, r.at.x + 20 * bow);
      r.v[i] = 0;
    }
    for (const g of this.rings) g.a = 0;
    this.compare.h.fill(0);
  }
}
