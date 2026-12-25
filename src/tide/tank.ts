// The tank: what a finger does to the water, and how the water follows what the app is doing.
// React writes the words. Everything that moves is moved from here, once per frame.
import { bytes } from "../lib/format";
import { MB } from "../lib/plan";
import { HOLD, usePress, type View as Screen } from "../store/press";
import type { MarkId, Phase, View } from "../ui/view";
import { filmOf, keepFilms } from "./film";
import { sound } from "./sound";
import { clamp, mix, rnd, smooth, Spring } from "./spring";
import { Stage } from "./stage";

/** Elements the tank moves, by name. React hands them over with `ref={tank.part("back")}`. */
type Part =
  | "glass"
  | "level"
  | "ticks"
  | "about"
  | "back"
  | "less"
  | "hint"
  | "deep"
  | "say"
  | "row"
  | "whole"
  | `mark ${MarkId}`
  | `lead ${MarkId}`;
const MARKS: MarkId[] = ["original", "large", "medium", "small", "limit"];
/** Growing words push the number up. */
const WATCHED: Part[] = ["deep", "say", "row"];
const STEPS = [10, 13, 17, 22, 30, 40, 52];
const SMALL_STEPS = [6, 8, 10, 13, 17, 22, 28];

interface Mark {
  /** Where its line is, and where its label found room. */
  y: Spring;
  at: Spring;
  on: Spring;
  fresh: boolean;
}
interface Drag {
  id: number;
  x: number;
  y: number;
  x0: number;
  y0: number;
  t: number;
  kind: "number" | "surface" | "far";
  held: boolean;
  moved: boolean;
  dirty: boolean;
  /** From the finger to the water it holds. */
  off: number;
  speed: number;
}
export type Tick = (dt: number, seconds: number, still: boolean) => void;

const store = usePress.getState;

const place = (el: HTMLElement, x: number, y: number, s?: number) => {
  el.style.transform = `translate3d(${x.toFixed(1)}px,${y.toFixed(1)}px,0)${s === undefined ? "" : ` scale(${s.toFixed(4)})`}`;
};
const fade = (el: HTMLElement | SVGElement, o: number) => {
  el.style.opacity = o < 0.004 ? "0" : o > 0.996 ? "1" : o.toFixed(2);
  el.style.visibility = o < 0.004 ? "hidden" : "";
};
const write = (el: HTMLElement, text: string) => {
  if (el.textContent !== text) el.textContent = text;
};

class Tank {
  size = { W: 1280, H: 800, m: 44, small: false, narrow: false };
  comparing = false;
  /** Called when the number is tapped, not dragged. */
  onNumber = () => {};
  private stage!: Stage;
  private v: View | null = null;
  private screen: Screen = "press";
  private id: string | null = null;
  private phase: Phase | "none" = "none";
  private states = new Map<string, string>();

  private parts = new Map<Part, HTMLElement | SVGElement>();
  private refs = new Map<Part, (el: HTMLElement | SVGElement | null) => void>();
  private ticks = new Set<Tick>();
  private wordsMoved: ResizeObserver | null = null;
  private motion = typeof matchMedia === "undefined" ? null : matchMedia("(prefers-reduced-motion: reduce)");

  // In MB, what is shown: the size, what comes back, and the original.
  private count = new Spring(0, 210, 29);
  private back = new Spring(0, 210, 29);
  private whole = new Spring(0, 120, 22);
  private airSize = new Spring(0.3, 80, 13);
  private airY = new Spring(200, 90, 15);
  private backText = "";
  private backWide = 1;
  private measure: CanvasRenderingContext2D | null = null;

  private marks = new Map<MarkId, Mark>(
    MARKS.map((id) => [
      id,
      { y: new Spring(100, 90, 14), at: new Spring(100, 90, 14), on: new Spring(0, 70, 14), fresh: true },
    ]),
  );
  private em = 0;
  private lowest = 0;
  private drag: Drag | null = null;
  /** 0 to 1: how hard the rope is being pushed. */
  private strain = 0;
  private touched = false;
  /** Where the next video falls in, if it was dropped. */
  private dropX: number | null = null;
  private keyShare: number | null = null;
  private keyAt = 0;
  private keyRest: ReturnType<typeof setTimeout> | undefined;
  private lastBlock = -1;
  private pointer = { x: 0, y: 0, t: 0 };
  private running = false;
  private lastFrame = 0;
  /** Before the first video: nothing splashes or sounds yet. */
  private first = true;

  get water() {
    return this.stage.water;
  }
  private get num() {
    return this.stage.water.num;
  }
  get still(): boolean {
    return this.motion?.matches ?? false;
  }

  /* ---------- in and out of the page ---------- */
  part(name: Part): (el: HTMLElement | SVGElement | null) => void {
    let ref = this.refs.get(name);
    if (!ref) {
      ref = (el) => {
        const old = this.parts.get(name);
        if (old && WATCHED.includes(name)) this.wordsMoved?.unobserve(old);
        if (!el) return void this.parts.delete(name);
        this.parts.set(name, el);
        if (WATCHED.includes(name)) this.wordsMoved?.observe(el);
      };
      this.refs.set(name, ref);
    }
    return ref;
  }
  private el(name: Part): HTMLElement | undefined {
    return this.parts.get(name) as HTMLElement | undefined;
  }

  mount(host: HTMLElement): () => void {
    const canvas = document.createElement("canvas");
    canvas.setAttribute("aria-hidden", "true");
    host.replaceChildren(canvas);
    this.stage = new Stage(canvas);
    this.id = null;
    this.phase = "none";
    this.first = true;
    this.measure = document.createElement("canvas").getContext("2d");
    this.wordsMoved = new ResizeObserver(() => this.em && this.keepClear());
    for (const name of WATCHED) {
      const el = this.parts.get(name);
      if (el) this.wordsMoved.observe(el);
    }
    const off = new AbortController();
    const { signal } = off;
    addEventListener("resize", () => this.layout(), { signal });
    addEventListener("pointermove", (e) => this.near(e), { signal, passive: true });
    document.addEventListener("pointerleave", () => (this.water.near.on = 0), { signal });
    addEventListener("blur", () => (this.water.near.on = 0), { signal });
    document.addEventListener("visibilitychange", () => this.play(!document.hidden), { signal });
    this.motion?.addEventListener("change", () => this.layout(), { signal });
    this.layout();
    this.water.level.jump(this.size.H + 90);
    this.play(true);
    return () => {
      this.play(false);
      off.abort();
      this.wordsMoved?.disconnect();
    };
  }
  onFrame(tick: Tick): () => void {
    this.ticks.add(tick);
    return () => this.ticks.delete(tick);
  }
  private play(on: boolean): void {
    if (!on) {
      sound.rest();
      this.running = false;
      return;
    }
    if (this.running) return;
    this.running = true;
    this.lastFrame = performance.now();
    const frame = (now: number) => {
      if (!this.running) return;
      requestAnimationFrame(frame);
      const gone = now - this.lastFrame;
      this.lastFrame = now;
      this.step(Math.min(gone, 50) / 1000, now / 1000);
      // First, because a new size wipes the canvas.
      this.stage.pace(gone);
      this.stage.draw(now);
    };
    requestAnimationFrame(frame);
  }

  /* ---------- where things lie ---------- */
  /** The words above the buttons grow when something is wrong. The number never sinks into them. */
  private keepClear(): void {
    const { num } = this;
    const words = this.el("say")?.getBoundingClientRect().top ?? 0;
    const room = words > 0 ? words - this.em * 0.36 - (this.size.small ? 12 : 16) : Infinity;
    num.max = Math.max(num.min, Math.min(this.lowest, room));
  }
  layout(): void {
    const { water, stage, num } = this;
    const [W, H] = [innerWidth, innerHeight];
    const css = getComputedStyle(document.documentElement);
    const px = (name: string) => parseFloat(css.getPropertyValue(name)) || 0;
    const [m, deep, top] = [px("--m"), px("--deep"), this.el("about")?.offsetTop ?? 0];
    const small = W < 560;
    const narrow = W < 900;
    this.size = { W, H, m, small, narrow };
    water.still = this.still;
    stage.size(W, H);
    const right = small ? 78 : narrow ? 172 : 226;
    // A phone's status bar pushes the header down, and the line with it.
    const line = Math.max(Math.round(H * 0.14), (top || (small ? 52 : 62)) + (small ? 48 : 52));
    water.line.to = line;
    if (this.first) water.line.jump(line);
    water.label = small ? 84 : narrow ? 164 : 214;
    water.floor = H - deep - (small ? 2 : 8);
    water.eye = line + (water.floor - line) * 0.3;
    const room = W - m - right - (small ? 0 : 12);
    const em = Math.min(room / (small ? 3.58 : 3.66), H * 0.3, 310);
    stage.number(em, room);
    num.x = m - em * 0.025;
    num.min = line + em * 0.35 + (small ? 8 : 14);
    this.em = em;
    this.lowest = water.floor - em * 0.34;
    stage.zone.bottom = water.floor + (small ? -4 : 2);
    stage.zone.right = W - right + (small ? 6 : 24);
    const ticks = this.el("ticks");
    if (ticks) {
      ticks.style.top = `${line}px`;
      ticks.style.height = `${water.floor - line}px`;
    }
    const about = this.el("about");
    if (about) about.style.transform = `translateY(${line - (small ? 47 : 53) - about.offsetTop}px)`;
    this.keepClear();
    this.setMarks();
    this.aim();
  }

  /* ---------- the marks on the glass ---------- */
  private setMarks(): void {
    const { v, water } = this;
    if (!v) return;
    const can = v.phase === "ready";
    const list: { id: MarkId; share: number; on: boolean }[] = [
      { id: "original", share: 1, on: true },
      ...v.marks.map(({ id, share }) => ({ id, share, on: can })),
      { id: "limit", share: v.limit ?? 0, on: can && v.limit !== null },
    ];
    const shown = list.filter((k) => k.on).map((k) => ({ id: k.id, y: water.yOf(k.share) }));
    shown.sort((a, b) => a.y - b.y);
    // Labels that would touch make room for each other. The original stays on its line.
    const gap = this.size.narrow ? 38 : 32;
    const at = shown.map((k) => k.y);
    for (let n = 0; n < 40; n++) {
      for (let i = 1; i < at.length; i++) {
        const push = gap - (at[i] - at[i - 1]);
        if (push <= 0) continue;
        at[i] += i === 1 ? push : push / 2;
        if (i > 1) at[i - 1] -= push / 2;
      }
      at[0] = shown[0].y;
      at[at.length - 1] = Math.min(at[at.length - 1], Math.max(at[0], water.floor - 4));
    }
    for (const { id } of list) {
      const mark = this.marks.get(id) as Mark;
      const i = shown.findIndex((k) => k.id === id);
      mark.on.to = i < 0 ? 0 : 1;
      if (i < 0) continue;
      mark.y.to = shown[i].y;
      mark.at.to = at[i];
      if (mark.fresh || this.still) {
        mark.y.jump(mark.y.to);
        mark.at.jump(mark.at.to);
        mark.fresh = false;
      }
    }
  }
  private moveMarks(dt: number): void {
    const [a, b, c] = this.size.small ? [20, 8, 15] : [60, 12, 48];
    for (const [id, mark] of this.marks) {
      for (const s of [mark.y, mark.at, mark.on]) {
        if (this.still) s.jump(s.to);
        else s.step(dt);
      }
      const label = this.el(`mark ${id}`);
      const lead = this.parts.get(`lead ${id}`) as SVGElement | undefined;
      const seen = clamp(mark.on.x, 0, 1);
      if (label) {
        place(label, 0, mark.at.x);
        fade(label, seen);
      }
      if (lead) {
        lead.setAttribute("d", `M${a} ${mark.y.x.toFixed(1)}H${a - b}L${a - c} ${mark.at.x.toFixed(1)}`);
        fade(lead, seen * 0.8);
      }
    }
  }
  /** A mark was clicked: the water flows there, and the wave runs out from that wall. */
  goTo(id: MarkId): void {
    const { v } = this;
    if (!v) return;
    this.touch();
    sound.wake();
    sound.mark(["large", "medium", "small", "limit"].indexOf(id));
    if (id === "original") store().dragTo(v.id, 0.98);
    else if (id === "limit") store().dragTo(v.id, (v.limit ?? 0) * 1.019);
    else store().setOptions(v.id, { profile: id, custom_target_mb: null });
    this.water.push(this.size.W - 30, id === "original" ? -260 : 260, this.size.small ? 40 : 90);
  }

  /* ---------- the water follows the app ---------- */
  /** Called after every change with what is on screen now. */
  update(v: View | null, screen: Screen): void {
    if (!this.stage) return;
    const { jobs } = store();
    this.v = v;
    if (screen !== this.screen) {
      this.screen = screen;
      if (!this.first) {
        sound.wake();
        if (screen === "press") sound.surge();
        else sound.pour();
        this.water.push(this.size.W * 0.5, screen === "press" ? -300 : 260, 240);
      }
    }
    const phase = v ? v.phase : "none";
    if ((v?.id ?? null) !== this.id) this.change();
    else if (phase !== this.phase) this.moved(this.phase, phase);
    this.phase = phase;
    for (const j of jobs) {
      const was = this.states.get(j.id);
      if (was && was !== j.state && j.state === "success") this.finish(j.id);
    }
    if (jobs.length !== this.states.size) keepFilms(new Set(jobs.map((j) => j.media.path)));
    this.states = new Map(jobs.map((j) => [j.id, j.state]));
    this.setMarks();
    this.keepClear();
    this.aim();
  }

  aim(): void {
    const { v, water, stage, phase } = this;
    const { H, W, small, narrow } = this.size;
    const { level, num, rope } = water;
    const { ink } = stage;
    const away = this.screen !== "press";
    if (this.comparing) level.to = -90;
    else if (away) level.to = H - (this.screen === "settings" ? (small ? 54 : 70) : small ? 70 : 96);
    else if (!v) level.to = H + 90;
    else if (phase === "failed") level.to = H - (small ? 26 : 34);
    else level.to = water.yOf(v.shareNow) + this.strain * (small ? 7 : 11);
    if (this.drag?.held) [level.k, level.c] = [230, 25];
    else if (phase === "working" && v && v.progress > 0.02) [level.k, level.c] = [52, 12];
    else [level.k, level.c] = [84, 10.5];

    const on = v !== null && !away && !this.comparing;
    const working = phase === "working" || phase === "paused";
    const broken =
      on &&
      v.quality < 1 &&
      (phase === "ready" || phase === "done" || (working && v.limit !== null && v.shareNow < v.limit));
    if (broken) {
      const quality = v.plan.guard === "leave" ? 0.62 : v.quality;
      const steps = small ? SMALL_STEPS : STEPS;
      const i = clamp(Math.floor((1 - quality) * steps.length), 0, steps.length - 1);
      if (i !== this.lastBlock && this.drag) {
        sound.crack();
        for (let n = 0; n < 5; n++) water.push(rnd(W), rnd(120, -120), 14);
      }
      this.lastBlock = i;
      water.block = steps[i];
    } else this.lastBlock = -1;
    water.broken.to = broken ? (v.plan.guard === "leave" ? 0.8 : 1) : 0;
    ink.sharp.to = broken ? 1 : 0;

    rope.on.to = on && v.limit !== null && (phase === "ready" || working) ? 1 : 0;
    if (on && v.limit !== null) {
      const y = water.yOf(v.limit);
      if (rope.on.x < 0.03) {
        rope.at.jump(y);
        rope.y.fill(y);
      }
      rope.at.to = y;
    }
    const asleep = on && (phase === "paused" || v.held);
    water.murk.to = on && phase === "failed" ? 1 : 0;
    water.wake.to = asleep ? 0 : on && phase === "waiting" ? 0.55 : away ? 0.6 : 1;
    water.funnel.k.to = on && phase === "working" ? 1 : on && phase === "paused" ? 0.12 : 0;
    water.funnel.x = small ? 0.84 : narrow ? 0.86 : 0.755;
    water.bubbling = on && phase === "working" ? clamp((v.job.speed ?? 1) / 4, 0.2, 1.2) : 0;
    water.wet = on && phase !== "failed" ? 1 : 0;
    stage.awaken(!asleep && !(on && phase === "failed") && !water.still);
    num.show.to = on && !water.pouring && phase !== "failed" ? 1 : 0;
    num.dive.to = this.comparing || away || phase === "failed" ? 1 : 0;
    Object.assign(stage.zoneTo, { k: on || away ? 1 : 0, line: on ? 1 : 0, dim: away ? 0.25 : 0 });
    if (v && !water.pouring) {
      this.count.to = v.now / MB;
      this.back.to = Math.max(0, v.original - v.now) / MB;
      this.whole.to = v.original / MB;
    }
  }
  /** The numbers of this video, at once. */
  private jump(): void {
    const { v } = this;
    if (!v) return;
    this.count.jump(v.now / MB);
    this.back.jump(Math.max(0, v.original - v.now) / MB);
    this.whole.jump(v.original / MB);
    this.stage.ink.set(bytes(v.now), true);
  }
  /** Another video was chosen. */
  private change(): void {
    const { v, stage, water, size, num } = this;
    const was = this.id;
    this.id = v?.id ?? null;
    this.keyShare = null;
    if (!v) {
      num.show.to = 0;
      if (was) sound.pour();
      return;
    }
    const film = filmOf(v.job.media);
    const x = this.dropX ?? size.W * (size.small ? 0.62 : 0.66);
    this.dropX = null;
    if (this.first) {
      // It opens full, and at once lets go of what it does not need.
      this.first = false;
      stage.show(film);
      stage.settle();
      this.jump();
      water.level.jump(water.yOf(1) + 40);
      num.y.jump(num.min);
      this.count.jump(v.original / MB);
      this.back.jump(0);
      water.push(x, 700, 60);
    } else if (this.screen !== "press" || this.comparing) {
      stage.show(film);
      this.jump();
    } else if (!was) {
      stage.show(film);
      water.level.jump(size.H + 90);
      water.splash(x, size.H - 20, 20, 0, -700, 2);
      this.jump();
      num.show.jump(0);
      sound.pour();
    } else {
      num.show.to = 0;
      sound.pour();
      stage.pour(
        film,
        x,
        () => {
          this.jump();
          num.y.jump(size.H + 60);
          num.show.x = 0;
          setTimeout(() => this.aim());
        },
        () => this.aim(),
      );
    }
  }
  /** The same video is in another state. */
  private moved(from: Phase | "none", to: Phase | "none"): void {
    const { water, size } = this;
    if (to === "waiting" || (to === "working" && from === "ready")) {
      sound.surge();
      sound.glug();
      water.push(size.W * water.funnel.x, -520, 120);
      water.splash(size.W * water.funnel.x, water.level.x, 12, 0, -420, 2.2);
    } else if (to === "paused") sound.freeze();
    else if (to === "working" && from === "paused") {
      sound.thaw();
      water.push(size.W * 0.5, -260, 160);
    } else if (to === "failed") sound.bad();
    else if (to === "ready" && from === "done") sound.surge();
  }
  private finish(id: string): void {
    const { water, num } = this;
    sound.hush();
    if (id !== this.id || this.screen !== "press" || document.hidden) return sound.done();
    water.lastDrop(num.x + num.w * (this.size.small ? 0.5 : 0.62), () => {
      sound.done();
      water.glow.x = Math.max(water.glow.x, 0.2);
      water.glow.v = 9;
      water.glow.to = 0.16;
      this.airSize.v += 1.6;
    });
  }

  /* ---------- the finger ---------- */
  /** From now on nobody needs to be told that the water can be pulled. */
  touch(): void {
    this.touched = true;
  }
  private get free(): boolean {
    return this.v?.phase === "ready" && !this.comparing && this.screen === "press";
  }
  private overNumber(x: number, y: number): boolean {
    const { num } = this;
    return num.show.x > 0.5 && x > num.x - 16 && x < num.x + num.w + 16 && Math.abs(y - num.y.x) < num.h / 2 + 18;
  }
  /** The water notices a pointer before it is touched. */
  private near(e: globalThis.PointerEvent): void {
    const n = this.water.near;
    const p = this.pointer;
    const dt = Math.max(4, e.timeStamp - p.t) / 1000;
    if (e.pointerType !== "touch" || this.drag) {
      n.vx = mix(n.vx, clamp((e.clientX - p.x) / dt, -5200, 5200), dt > 0.2 ? 0 : 0.5);
      Object.assign(n, { x: e.clientX, y: e.clientY, on: 1 });
    }
    Object.assign(p, { x: e.clientX, y: e.clientY, t: e.timeStamp });
    const glass = this.el("glass");
    if (this.drag || !glass || e.target !== glass) return;
    const reach = Math.abs(e.clientY - this.water.surface(e.clientX)) < 34 || this.overNumber(e.clientX, e.clientY);
    glass.style.cursor = this.free && reach ? "grab" : "";
  }
  /** Files held over the window pull the water up like a finger does. */
  hover(over: boolean, x: number | null): void {
    this.dropX = x;
    if (!over || x === null) this.water.near.on = 0;
    else Object.assign(this.water.near, { x, y: this.water.surface(x) - 30, vx: 0, on: 1 });
  }
  down(e: React.PointerEvent): void {
    if (e.button || this.drag) return;
    const { water } = this;
    const [x, y] = [e.clientX, e.clientY];
    sound.wake();
    this.pointer = { x, y, t: e.timeStamp };
    Object.assign(water.near, { x, y, vx: 0, on: 1 });
    const surface = water.surface(x);
    const kind = this.overNumber(x, y)
      ? "number"
      : Math.abs(y - surface) < (e.pointerType === "mouse" ? 36 : 52)
        ? "surface"
        : "far";
    this.drag = {
      id: e.pointerId,
      x,
      y,
      x0: x,
      y0: y,
      t: performance.now(),
      kind,
      held: false,
      moved: false,
      dirty: false,
      off: 0,
      speed: 0,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
    if (this.free && kind !== "far") this.take(this.drag);
    else if (y > surface) {
      water.ring(x, y, 1);
      sound.tap((y - surface) / this.size.H);
    } else {
      water.bead(x, y, rnd(4.8, 3.6), true);
      sound.tap(0.02);
    }
    e.preventDefault();
  }
  private take(d: Drag): void {
    const { water, num } = this;
    d.held = true;
    const byNumber = d.kind === "number";
    d.off = d.y - (byNumber ? num.wet : water.surface(d.x));
    water.hold(byNumber ? num.x + num.w / 2 : d.x, d.y - d.off, byNumber ? num.w / 2 : 0);
    const glass = this.el("glass");
    if (glass) glass.style.cursor = "grabbing";
    sound.grab();
  }
  move(e: React.PointerEvent): void {
    const d = this.drag;
    if (!d || e.pointerId !== d.id) return;
    d.speed = Math.max(d.speed, Math.hypot(e.clientX - d.x, e.clientY - d.y));
    Object.assign(d, { x: e.clientX, y: e.clientY, dirty: true });
    const [dx, dy] = [d.x - d.x0, d.y - d.y0];
    if (Math.hypot(dx, dy) > 5) d.moved = true;
    if (!d.held && this.free && Math.abs(dy) > 9 && Math.abs(dy) > Math.abs(dx) * 0.8) this.take(d);
  }
  up(e: React.PointerEvent): void {
    const d = this.drag;
    const { water } = this;
    if (!d || e.pointerId !== d.id) return;
    this.drag = null;
    water.letGo();
    const glass = this.el("glass");
    if (glass) glass.style.cursor = "";
    if (e.pointerType === "touch") water.near.on = 0;
    if (this.strain > 0) {
      water.push(d.x, -300 * this.strain, 90);
      sound.drop(260, 0.06 * this.strain + 0.02, 0.16);
    }
    this.relax();
    if (e.type === "pointerup" && d.held && !d.moved) {
      if (d.kind === "number" && performance.now() - d.t < 450) this.onNumber();
      else {
        water.ring(d.x, water.surface(d.x) + 6, 0.8);
        water.push(d.x, 260, 22);
      }
    }
    this.aim();
  }
  private relax(): void {
    this.strain = this.water.strain = 0;
    sound.rest();
  }
  private pull(dt: number): void {
    const d = this.drag;
    const { water, num, size } = this;
    if (!d?.held || !water.finger) return;
    if (!this.free) {
      d.held = false;
      water.letGo();
      return this.relax();
    }
    if (d.kind === "surface") d.off *= Math.exp(-dt * 16);
    const y = clamp(d.y - d.off, water.line.x - 46, size.H + 40);
    const x = d.kind === "number" ? num.x + num.w / 2 : clamp(d.x, 0, size.W);
    water.finger.vy = clamp((y - water.finger.y) / Math.max(dt, 0.004), -2400, 2400) * 0.5;
    water.moveTo(x, y);
    d.speed *= Math.exp(-dt * 10);
    sound.drag(clamp(d.speed / 34, 0, 1));
    if (!d.moved || (!d.dirty && d.off < 0.5)) return;
    d.dirty = false;
    this.touch();
    this.ask(water.shareAt(y));
  }
  /** Asks for a share of the original. Near the limit the rope holds, and shows the strain. */
  private ask(share: number): void {
    const { v, water, size } = this;
    if (!v) return;
    const was = this.strain;
    const { limit } = v;
    store().dragTo(v.id, share);
    const [top, low] = limit === null ? [0, 0] : [limit * 1.02, limit * HOLD];
    this.strain = share < top && share > low ? (top - share) / (top - low) : 0;
    water.strain = this.strain;
    sound.strain(this.strain);
    if (was > 0.4 && limit !== null && share <= low) {
      // Through.
      sound.snap();
      navigator.vibrate?.(14);
      const { rope } = water;
      for (let i = 1; i < rope.n - 1; i++) rope.v[i] -= rnd(520, 260);
      water.splash(water.finger?.x ?? size.W / 2, water.level.x, 16, 0, -460, 2.6);
    }
    this.aim();
  }
  key(e: React.KeyboardEvent): void {
    const { v, water, num } = this;
    if (!v || !this.free) return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      return this.onNumber();
    }
    const steps: Record<string, number> = {
      ArrowUp: 0.01,
      ArrowRight: 0.01,
      ArrowDown: -0.01,
      ArrowLeft: -0.01,
      PageUp: 0.08,
      PageDown: -0.08,
      Home: -1,
      End: 1,
    };
    const step = steps[e.key];
    if (step === undefined) return;
    e.preventDefault();
    this.touch();
    sound.wake();
    // Keys add up, so they can push through the limit as a finger can.
    if (this.keyShare === null || performance.now() - this.keyAt > 1600) this.keyShare = v.share;
    this.keyAt = performance.now();
    this.keyShare = clamp(this.keyShare + step, 0.012, 0.98);
    this.ask(this.keyShare);
    sound.tap(1 - this.keyShare);
    water.push(num.x + num.w / 2, step > 0 ? -70 : 70, num.w / 3);
    clearTimeout(this.keyRest);
    this.keyRest = setTimeout(() => {
      if (this.drag) return;
      this.relax();
      this.aim();
    }, 700);
  }

  /* ---------- Compare and Trim ---------- */
  setComparing(on: boolean): void {
    if (this.comparing === on) return;
    this.comparing = on;
    sound.wake();
    if (on) sound.surge();
    else {
      sound.pour();
      this.water.compare.held = null;
      this.water.compare.k.to = 0;
    }
    this.aim();
  }
  /** Two pictures of the same moment, side by side in the water. */
  pairUp(before: HTMLCanvasElement, after: HTMLCanvasElement): void {
    const { x, k } = this.water.compare;
    this.stage.pairUp(before, after);
    x.jump(this.size.W * 0.9);
    k.to = 1;
  }
  /** The next frame of each. The waterline stays where it is. */
  playPair(before: HTMLCanvasElement, after: HTMLCanvasElement): void {
    this.stage.pairUp(before, after);
  }
  scrub(share: number | null): void {
    this.stage.scrub = share;
  }

  /* ---------- once per frame ---------- */
  /** The space above the water is what comes back, so it is said there. */
  private air(v: View, dt: number): void {
    const { num, water, size, phase, back, airSize, airY } = this;
    const go = (s: Spring) => (this.still ? s.jump(s.to) : void s.step(dt));
    const done = phase === "done";
    go(back);
    go(this.whole);
    const text = `${bytes(Math.max(0, back.x) * MB)} back`;
    const [backEl, less, whole] = [this.el("back"), this.el("less"), this.el("whole")];
    if (text !== this.backText && this.measure) {
      this.backText = text;
      this.measure.font = "300 120px Geologica";
      this.backWide = this.measure.measureText(text).width * 0.98;
    }
    const top = water.line.x;
    const foot = num.y.x - num.h / 2;
    const room = foot - top;
    const wide = size.W - size.m - (size.small ? 78 : size.narrow ? 180 : 240);
    airSize.to = clamp(Math.min((room * (done ? 0.4 : 0.285)) / 120, wide / this.backWide), 0.12, 1);
    go(airSize);
    const lift = size.small ? 11 : 14;
    airY.to = top + room * 0.5 - lift;
    go(airY);
    // Never through the line above it or the number below it.
    const h = airSize.x * 60;
    const y = clamp(airY.x, top + h * 0.8, Math.max(top + h * 0.8, foot - h * 0.8 - lift * 1.6));
    const shown = this.comparing || phase === "failed" || water.pouring ? 0 : clamp(num.show.x, 0, 1);
    const seen =
      shown *
      smooth(size.small ? 58 : 84, size.small ? 84 : 124, room) *
      smooth(0.002, 0.02, back.x / Math.max(v.original / MB, 0.01));
    if (backEl) {
      write(backEl, text);
      place(backEl, 0, y, airSize.x);
      fade(backEl, seen);
    }
    if (less) {
      place(less, 0, y + h * 0.92 + (size.small ? 1 : 4));
      fade(less, seen);
    }
    if (whole) write(whole, bytes(this.whole.x * MB));
  }
  private hint(): void {
    const el = this.el("hint");
    if (!el) return;
    const { num, size, water } = this;
    if (size.narrow || num.x + num.w + 270 > size.W - water.label)
      place(el, size.m, num.y.x + num.h / 2 + (size.small ? 5 : 12));
    else place(el, num.x + num.w + 30, num.y.x - 24);
    const on = !this.touched && this.phase === "ready" && this.v?.say.ok && !water.pouring && num.show.x > 0.9;
    el.classList.toggle("on", Boolean(on));
  }
  private step(dt: number, seconds: number): void {
    const { v, stage, water, count, back, num } = this;
    const { ink } = stage;
    this.pull(dt);
    if (this.still) count.jump(count.to);
    else count.step(dt);
    if (v) {
      if (this.drag?.held) [count.k, count.c] = [900, 60];
      else if (this.phase === "working" && v.progress > 0.03) [count.k, count.c] = [40, 12.6];
      else [count.k, count.c] = [90, 19];
      [back.k, back.c] = [count.k, count.c];
      ink.down = count.to < count.x;
      ink.set(bytes(Math.max(0.004, count.x) * MB), this.still);
      ink.weight.to = 0.03 + 0.56 * clamp((count.x * MB) / v.original, 0, 1);
    }
    stage.step(dt);
    if (!this.comparing && stage.pair && water.compare.k.x < 0.02) stage.unpair();
    if (v && this.screen === "press") {
      this.moveMarks(dt);
      this.air(v, dt);
      this.hint();
      const level = this.el("level");
      if (level) {
        place(level, num.x - 12, num.y.x - num.h / 2 - 12);
        level.style.width = `${Math.round((num.w + 24) / 8) * 8}px`;
        level.style.height = `${Math.round(num.h + 24)}px`;
      }
    }
    for (const tick of this.ticks) tick(dt, seconds, this.still);
  }
}

export const tank = new Tank();
