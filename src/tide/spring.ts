// Small sums that everything in the tank is made of.
export const clamp = (v: number, a: number, b: number): number => (v < a ? a : v > b ? b : v);
export const mix = (a: number, b: number, k: number): number => a + (b - a) * k;
export const smooth = (a: number, b: number, v: number): number => {
  const k = clamp((v - a) / (b - a), 0, 1);
  return k * k * (3 - 2 * k);
};
export const rnd = (a = 1, b = 0): number => b + Math.random() * (a - b);

/** Anything that moves with weight. k pulls, c brakes: below 2 * sqrt(k) it overshoots. */
export class Spring {
  x: number;
  to: number;
  v = 0;
  constructor(
    x = 0,
    public k = 120,
    public c = 14,
  ) {
    this.x = this.to = x;
  }
  step(dt: number): number {
    if (this.v === 0 && this.x === this.to) return this.x;
    const n = Math.ceil(dt / 0.006),
      h = dt / n;
    for (let i = 0; i < n; i++) {
      this.v += (this.k * (this.to - this.x) - this.c * this.v) * h;
      this.x += this.v * h;
    }
    if (Math.abs(this.v) < 1e-4 && Math.abs(this.to - this.x) < 1e-4) {
      this.x = this.to;
      this.v = 0;
    }
    return this.x;
  }
  jump(x: number): void {
    this.x = this.to = x;
    this.v = 0;
  }
}
