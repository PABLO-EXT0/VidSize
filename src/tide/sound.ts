// Small wet sounds, made on the spot. Only ever in answer to a touch, or when a video is done.
import { clamp, rnd } from "./spring";

const KEY = "vidsize.sound";
let on = true;
try {
  on = localStorage.getItem(KEY) !== "off";
} catch {
  /* private window */
}

/** Everything that is made once, on the first touch. */
interface Room {
  a: AudioContext;
  out: GainNode;
  wet: ConvolverNode;
  noise: AudioBuffer;
  slosh: { f: BiquadFilterNode; g: GainNode };
  strain: { o: OscillatorNode; o2: OscillatorNode; f: BiquadFilterNode; g: GainNode };
}
let room: Room | null = null;
function wake(): Room | null {
  if (!on || typeof AudioContext === "undefined") return null;
  try {
    room ??= build();
  } catch {
    return null;
  }
  if (room.a.state === "suspended") room.a.resume().catch(() => {});
  return room;
}
function build(): Room {
  const a = new AudioContext();
  const out = a.createGain();
  out.gain.value = 0.9;
  const hold = a.createDynamicsCompressor();
  hold.threshold.value = -22;
  hold.ratio.value = 9;
  hold.attack.value = 0.002;
  hold.release.value = 0.12;
  const cap = a.createGain();
  cap.gain.value = 0.55;
  out.connect(hold);
  hold.connect(cap);
  cap.connect(a.destination);
  // The room: a tiled one, half full.
  const n = Math.floor(a.sampleRate * 1.3),
    ir = a.createBuffer(2, n, a.sampleRate);
  for (let c = 0; c < 2; c++) {
    const d = ir.getChannelData(c);
    let lp = 0;
    for (let i = 0; i < n; i++) {
      const k = i / n;
      lp += (Math.random() * 2 - 1 - lp) * (0.55 - 0.45 * k);
      d[i] = lp * (1 - k) ** 3.2 * (i < 300 ? i / 300 : 1);
    }
  }
  const wet = a.createConvolver();
  wet.buffer = ir;
  const back = a.createGain();
  back.gain.value = 0.5;
  wet.connect(back);
  back.connect(out);
  const len = a.sampleRate * 2,
    noise = a.createBuffer(1, len, a.sampleRate);
  const d = noise.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;

  // Water being moved: a loop of noise, silent until then.
  const s = a.createBufferSource(),
    f = a.createBiquadFilter(),
    low = a.createBiquadFilter(),
    g = a.createGain();
  s.buffer = noise;
  s.loop = true;
  f.type = "bandpass";
  f.frequency.value = 420;
  f.Q.value = 0.7;
  low.type = "lowpass";
  low.frequency.value = 1400;
  g.gain.value = 0;
  s.connect(f);
  f.connect(low);
  low.connect(g);
  g.connect(out);
  g.connect(wet);
  s.start();

  // The rope under strain: two low tones that rub against each other.
  const o = a.createOscillator(),
    o2 = a.createOscillator(),
    f2 = a.createBiquadFilter(),
    g2 = a.createGain();
  o.type = "sawtooth";
  o2.type = "sawtooth";
  o.frequency.value = 52;
  o2.frequency.value = 52.9;
  f2.type = "lowpass";
  f2.frequency.value = 190;
  f2.Q.value = 6;
  g2.gain.value = 0;
  o.connect(f2);
  o2.connect(f2);
  f2.connect(g2);
  g2.connect(out);
  o.start();
  o2.start();
  return { a, out, wet, noise, slosh: { f, g }, strain: { o, o2, f: f2, g: g2 } };
}
/** A drop: a tone that slides up as the bubble closes. */
function drop(freq = 620, gain = 0.09, long = 0.12, echo = 0.5, at = 0): void {
  const r0 = wake();
  if (!r0) return;
  const { a, out, wet } = r0;
  const t = a.currentTime + at,
    o = a.createOscillator(),
    g = a.createGain(),
    r = a.createGain();
  o.type = "sine";
  o.frequency.setValueAtTime(freq, t);
  o.frequency.exponentialRampToValueAtTime(freq * 1.9, t + long * 0.7);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(gain, t + 0.006);
  g.gain.exponentialRampToValueAtTime(0.0001, t + long);
  r.gain.value = echo;
  o.connect(g);
  g.connect(out);
  g.connect(r);
  r.connect(wet);
  o.start(t);
  o.stop(t + long + 0.02);
}
function hiss(
  freq: number,
  q: number,
  gain: number,
  long: number,
  type: BiquadFilterType = "bandpass",
  to = freq,
  at = 0,
): void {
  const r = wake();
  if (!r) return;
  const { a, out, wet, noise } = r;
  const t = a.currentTime + at,
    s = a.createBufferSource(),
    f = a.createBiquadFilter(),
    g = a.createGain();
  s.buffer = noise;
  f.type = type;
  f.Q.value = q;
  f.frequency.setValueAtTime(freq, t);
  f.frequency.exponentialRampToValueAtTime(Math.max(30, to), t + long);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(gain, t + 0.012);
  g.gain.exponentialRampToValueAtTime(0.0001, t + long);
  s.connect(f);
  f.connect(g);
  g.connect(out);
  g.connect(wet);
  s.start(t, rnd(1.5));
  s.stop(t + long + 0.05);
}
let glugs = 0;
export const sound = {
  get on(): boolean {
    return on;
  },
  toggle(): boolean {
    on = !on;
    try {
      localStorage.setItem(KEY, on ? "on" : "off");
    } catch {
      /* fine */
    }
    if (on) {
      wake();
      drop(700, 0.1, 0.13);
    } else {
      glugs++;
      if (room) {
        room.slosh.g.gain.value = 0;
        room.strain.g.gain.value = 0;
        room.a.suspend().catch(() => {});
      }
    }
    return on;
  },
  wake: (): void => void wake(),
  drop,
  tap(y = 0.5) {
    drop(clamp(1000 - 620 * y, 280, 1100) * rnd(1.06, 0.95), 0.075, 0.1);
  },
  grab() {
    drop(230, 0.1, 0.14, 0.4);
    hiss(520, 0.8, 0.02, 0.16);
  },
  /** speed: 0 to 1, how fast the water is being moved. */
  drag(speed: number) {
    if (!room || !on) return;
    const { a, slosh } = room,
      t = a.currentTime;
    slosh.g.gain.setTargetAtTime(clamp(speed, 0, 1) * 0.085, t, 0.05);
    slosh.f.frequency.setTargetAtTime(260 + 520 * clamp(speed, 0, 1), t, 0.08);
  },
  strain(k: number) {
    if (!room || !on) return;
    const { a, strain } = room,
      t = a.currentTime;
    strain.g.gain.setTargetAtTime(k > 0.05 ? 0.012 + 0.05 * k * k : 0, t, 0.05);
    strain.o.frequency.setTargetAtTime(46 + 40 * k, t, 0.06);
    strain.o2.frequency.setTargetAtTime(47.2 + 41 * k, t, 0.06);
    strain.f.frequency.setTargetAtTime(150 + 260 * k, t, 0.06);
  },
  snap() {
    drop(190, 0.11, 0.2, 0.7);
    hiss(1500, 0.6, 0.05, 0.3, "bandpass", 300);
    for (let i = 0; i < 4; i++) drop(420 + 90 * i, 0.035, 0.07, 0.6, 0.05 + i * 0.05);
  },
  crack() {
    hiss(2600, 1.2, 0.028, 0.05, "bandpass", 1500);
  },
  click() {
    drop(520, 0.07, 0.09);
  },
  mark(i: number) {
    drop([780, 640, 520, 420][i] ?? 600, 0.09, 0.13);
    hiss(480, 0.7, 0.03, 0.4, "bandpass", 260);
  },
  pour() {
    hiss(900, 0.6, 0.05, 0.75, "lowpass", 380);
    for (let i = 0; i < 5; i++) drop(rnd(420, 230), 0.05, 0.1, 0.5, 0.12 + i * 0.09);
  },
  surge() {
    hiss(260, 0.7, 0.09, 0.7, "bandpass", 900);
  },
  /** For a couple of seconds after a start. */
  glug() {
    if (!wake()) return;
    const me = ++glugs;
    let i = 0;
    const next = () => {
      if (me !== glugs || i > 11 || !on) return;
      const q = 1 - i / 14;
      drop(rnd(150, 105), 0.12 * q, 0.13, 0.35);
      hiss(300, 1.4, 0.035 * q, 0.12);
      i++;
      setTimeout(next, rnd(230, 130) + i * 9);
    };
    setTimeout(next, 420);
  },
  hush() {
    glugs++;
  },
  freeze() {
    glugs++;
    hiss(1200, 0.5, 0.03, 0.5, "lowpass", 120);
    drop(360, 0.05, 0.3, 0.8);
  },
  thaw() {
    hiss(180, 0.6, 0.045, 0.5, "bandpass", 700);
    drop(300, 0.07, 0.14);
  },
  /** One clear drip in a big room. */
  done() {
    drop(860, 0.115, 0.2, 1.1);
    drop(1290, 0.05, 0.16, 1.2, 0.11);
  },
  bad() {
    drop(150, 0.1, 0.34, 0.5);
    hiss(200, 0.7, 0.04, 0.5, "lowpass", 70);
  },
  tip(up: boolean) {
    drop(up ? 480 : 340, 0.07, 0.1);
    hiss(600, 0.8, 0.02, 0.2);
  },
  rest() {
    if (room) {
      const { a, slosh, strain } = room;
      slosh.g.gain.setTargetAtTime(0, a.currentTime, 0.05);
      strain.g.gain.setTargetAtTime(0, a.currentTime, 0.04);
    }
  },
};
