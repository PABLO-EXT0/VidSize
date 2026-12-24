// Paints the tank with WebGL: the water in one full pass, then the rope, the number, and what drips and bubbles.
import { BITF, BITV, CAUS, NUMF, NUMV, OFF, QUAD, RANGE, WATER } from "./shaders";
import { clamp, mix, smooth } from "./spring";
import type { Stage } from "./stage";
import type { Water } from "./water";

/** The rope gives way to words: it thins out behind the number and lets go of the labels on the right. */
export const ropeAt = (w: Water, x: number, y: number): { a: number; s: number } => {
  const n = w.num,
    s = w.small,
    W = w.W;
  const label = smooth(W - w.label - 26, W - w.label, x) * (1 - smooth(W - (s ? 18 : 50), W - (s ? 12 : 40), x));
  const behind =
    clamp(n.show.x, 0, 1) *
    smooth(n.x - 24, n.x - 4, x) *
    (1 - smooth(n.x + n.w + 4, n.x + n.w + 26, x)) *
    (1 - smooth(n.h * 0.5, n.h * 0.5 + 26, Math.abs(y - n.y.x)));
  return { a: (1 - label) * mix(1, s ? 0.95 : 0.6, behind), s: mix(1, s ? 0.8 : 0.66, behind) };
};

/** Where a picture goes: the one in the tank, or the one that follows it. */
export type Slot = "film" | "next";
export type Rgb = [number, number, number];
interface Program {
  p: WebGLProgram;
  u: Record<string, WebGLUniformLocation | null>;
  a: Record<string, number>;
}

export class GLPaint {
  static make(canvas: HTMLCanvasElement): GLPaint | null {
    const o: WebGLContextAttributes = {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      premultipliedAlpha: true,
      powerPreference: "high-performance",
    };
    const gl = canvas.getContext("webgl", o);
    if (!gl) return null;
    const hp = gl.getShaderPrecisionFormat(gl.FRAGMENT_SHADER, gl.HIGH_FLOAT);
    if (!hp || hp.precision < 20) return null;
    try {
      return new GLPaint(canvas, gl);
    } catch (e) {
      console.info("Painting without WebGL.", e);
      return null;
    }
  }
  readonly kind = "gl";
  /** What does the drawing, as far as the browser will say. */
  readonly renderer: string;
  private scale = 1;
  private water: Program;
  private number: Program;
  private bits: Program;
  private quad: WebGLBuffer;
  private numBuf: WebGLBuffer;
  private numAt = new Float32Array(8);
  /** The most small things drawn at once: drops, bubbles, floats. */
  private max = 420;
  private count = 0;
  private bitData = new Float32Array(this.max * 4 * 10);
  private bitBuf: WebGLBuffer;
  private index: WebGLBuffer;
  private waveData = new Uint8Array(256 * 4 * 4);
  private ringData = new Float32Array(16);
  private wave: WebGLTexture;
  private film: WebGLTexture;
  private next: WebGLTexture;
  private amb: WebGLTexture;
  private num: WebGLTexture;
  private noise: WebGLTexture;
  private caus: WebGLTexture;
  private numVersion = -1;

  private constructor(
    private canvas: HTMLCanvasElement,
    private gl: WebGLRenderingContext,
  ) {
    const info = gl.getExtension("WEBGL_debug_renderer_info");
    this.renderer = String(info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
    this.water = this.program(QUAD, WATER);
    this.number = this.program(NUMV, NUMF);
    this.bits = this.program(BITV, BITF);
    this.quad = this.buffer(new Float32Array([-1, -1, 3, -1, -1, 3]));
    this.numBuf = gl.createBuffer();
    this.bitBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bitBuf);
    gl.bufferData(gl.ARRAY_BUFFER, this.bitData.byteLength, gl.DYNAMIC_DRAW);
    const index = new Uint16Array(this.max * 6);
    for (let i = 0; i < this.max; i++) index.set([i * 4, i * 4 + 1, i * 4 + 2, i * 4 + 2, i * 4 + 1, i * 4 + 3], i * 6);
    this.index = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.index);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, index, gl.STATIC_DRAW);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    this.wave = this.texture(gl.NEAREST);
    this.film = this.texture(gl.LINEAR);
    this.next = this.texture(gl.LINEAR);
    this.amb = this.texture(gl.LINEAR);
    this.num = this.texture(gl.LINEAR_MIPMAP_LINEAR);
    const speck = new Uint8Array(64 * 64 * 4);
    for (let i = 0; i < speck.length; i++) speck[i] = Math.random() * 256;
    this.noise = this.texture(gl.LINEAR, gl.REPEAT);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 64, 64, 0, gl.RGBA, gl.UNSIGNED_BYTE, speck);
    for (const t of [this.film, this.next, this.amb, this.num]) {
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([20, 24, 28, 0]));
    }
    this.caus = this.caustics();
  }
  private program(vs: string, fs: string): Program {
    const { gl } = this,
      p = gl.createProgram();
    for (const [type, text] of [
      [gl.VERTEX_SHADER, vs],
      [gl.FRAGMENT_SHADER, fs],
    ] as const) {
      const s = gl.createShader(type) as WebGLShader;
      gl.shaderSource(s, text);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost())
        throw new Error(gl.getShaderInfoLog(s) || "shader");
      gl.attachShader(p, s);
    }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) || "link");
    const u: Program["u"] = {},
      n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) {
      const name = gl.getActiveUniform(p, i)?.name ?? "";
      u[name.replace("[0]", "")] = gl.getUniformLocation(p, name);
    }
    const a: Program["a"] = {},
      m = gl.getProgramParameter(p, gl.ACTIVE_ATTRIBUTES);
    for (let i = 0; i < m; i++) {
      const name = gl.getActiveAttrib(p, i)?.name ?? "";
      a[name] = gl.getAttribLocation(p, name);
    }
    return { p, u, a };
  }
  private buffer(data: Float32Array<ArrayBuffer>): WebGLBuffer {
    const { gl } = this,
      b = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, b);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    return b;
  }
  private texture(filter: number, wrap: number = this.gl.CLAMP_TO_EDGE): WebGLTexture {
    const { gl } = this,
      t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter === gl.NEAREST ? gl.NEAREST : gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
    return t;
  }
  private caustics(): WebGLTexture {
    const { gl } = this,
      p = this.program(QUAD, CAUS),
      f = gl.createFramebuffer();
    const caus = this.texture(gl.LINEAR, gl.REPEAT);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 256, 256, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, f);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, caus, 0);
    gl.viewport(0, 0, 256, 256);
    gl.useProgram(p.p);
    this.full(p);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteFramebuffer(f);
    gl.deleteProgram(p.p);
    return caus;
  }
  private full(p: Program): void {
    const { gl } = this;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
    gl.enableVertexAttribArray(p.a.aP);
    gl.vertexAttribPointer(p.a.aP, 2, gl.FLOAT, false, 0, 0);
  }

  size(W: number, H: number, scale: number): void {
    this.scale = scale;
    const w = Math.max(1, Math.round(W * scale)),
      h = Math.max(1, Math.round(H * scale));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
  }

  upload(slot: Slot | "amb", source: HTMLCanvasElement): void {
    const { gl } = this;
    gl.bindTexture(gl.TEXTURE_2D, this[slot]);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, source);
  }
  swap(): void {
    [this.film, this.next] = [this.next, this.film];
  }
  ambient(canvas: HTMLCanvasElement): void {
    this.upload("amb", canvas);
  }

  private pack(s: Stage): void {
    const d = this.waveData,
      w = s.water,
      N = 256,
      c = w.compare;
    const put = (o: number, y: number) => {
      const v = clamp(((y + OFF) / RANGE) * 65535, 0, 65535) | 0;
      d[o] = v >> 8;
      d[o + 1] = v & 255;
    };
    for (let i = 0; i < N; i++) {
      const o = i * 4;
      put(o, w.front[i]);
      put(o + 2, w.back[i]);
      const sl = clamp((w.slope[i] / 8 + 0.5) * 65535, 0, 65535) | 0;
      d[1024 + o] = sl >> 8;
      d[1024 + o + 1] = sl & 255;
      put(2048 + o, c.h[i]);
      if (w.pouring)
        put(2048 + o + 2, w.pouring.split + Math.sin(i * 0.11 + w.t * 9) * 9 + Math.sin(i * 0.27 - w.t * 13) * 5);
    }
    const { gl } = this;
    gl.bindTexture(gl.TEXTURE_2D, this.wave);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, N, 4, 0, gl.RGBA, gl.UNSIGNED_BYTE, d);
  }

  private use(p: Program, s: Stage, textures: Record<string, WebGLTexture>): void {
    const { gl } = this,
      w = s.water,
      u = p.u;
    gl.useProgram(p.p);
    gl.uniform2f(u.uR, w.W, w.H);
    gl.uniform1f(u.uS, this.scale);
    gl.uniform1f(u.uT, w.t % 4096);
    gl.uniform4f(u.uFx, clamp(w.broken.x, 0, 1), w.block, clamp(w.murk.x, 0, 1), Math.max(0, w.glow.x));
    gl.uniform3fv(u.uDark, s.tone.dark);
    gl.uniform3fv(u.uAvg, s.tone.avg);
    gl.uniform3fv(u.uLight, s.tone.light);
    gl.uniform3fv(u.uVivid, s.tone.vivid);
    let i = 0;
    for (const [name, t] of Object.entries(textures))
      if (u[name]) {
        gl.activeTexture(gl.TEXTURE0 + i);
        gl.bindTexture(gl.TEXTURE_2D, t);
        gl.uniform1i(u[name], i++);
      }
    gl.activeTexture(gl.TEXTURE0);
  }

  paint(s: Stage): void {
    const { gl } = this,
      w = s.water;
    if (gl.isContextLost()) return;
    this.pack(s);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.disable(gl.BLEND);
    const p = this.water,
      u = p.u,
      c = w.compare,
      pr = w.pouring;
    this.use(p, s, {
      uWave: this.wave,
      uNoise: this.noise,
      uFilm: this.film,
      uNext: this.next,
      uCaus: this.caus,
      uAmb: this.amb,
    });
    gl.uniform4fv(u.uBox, s.box);
    gl.uniform4fv(u.uBoxN, s.boxNext);
    gl.uniform4f(u.uGeo, w.line.x, w.floor, w.level.x, w.wet);
    gl.uniform4f(u.uFy, s.expo, clamp(c.k.x, 0, 1), c.x.x, pr ? 1 : 0);
    if (pr) gl.uniform4f(u.uStr, pr.x, pr.w, pr.top, pr.end);
    const f = w.funnel;
    gl.uniform4f(u.uFun, f.at ?? f.x * w.W, Math.max(0, f.k.x), f.phase, clamp(w.wake.x, 0, 1));
    const rings = this.ringData;
    w.rings.forEach((r, i) => rings.set([r.x, r.y, r.r, r.a], i * 4));
    gl.uniform4fv(u.uRing, rings);
    gl.uniform4f(u.uZone, s.zone.bottom, s.zone.right, s.zone.k, s.zone.line);
    gl.uniform4f(u.uTop, s.zone.top, 0, s.zone.dim, s.zone.topk);
    gl.uniform4f(u.uAt, w.num.x, w.num.x + w.num.w, w.num.y.x + w.num.h / 2, clamp(w.num.show.x, 0, 1));
    this.full(p);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    this.begin();
    this.addRope(w);
    this.flush(s);
    this.paintNumber(s);
    this.begin();
    this.addLoose(w);
    this.flush(s);
  }

  private paintNumber(s: Stage): void {
    const { gl } = this,
      w = s.water,
      n = w.num,
      ink = s.ink;
    const show = clamp(n.show.x, 0, 1);
    if (show < 0.004) return;
    if (ink.version !== this.numVersion) {
      this.numVersion = ink.version;
      gl.bindTexture(gl.TEXTURE_2D, this.num);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, ink.canvas);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.generateMipmap(gl.TEXTURE_2D);
    }
    const p = this.number,
      hw = ink.w / 2,
      hh = ink.h / 2,
      cx = n.x - ink.pad + hw,
      cy = n.y.x + n.dive.x * n.h * 1.3;
    const d = this.numAt,
      m = 46;
    d.set([cx - hw - m, cy - hh - m, cx + hw + m, cy - hh - m, cx - hw - m, cy + hh + m, cx + hw + m, cy + hh + m]);
    this.use(p, s, { uWave: this.wave, uNoise: this.noise, uNum: this.num, uCaus: this.caus });
    gl.uniform4f(p.u.uAt, cx, cy, hw, hh);
    gl.uniform4f(p.u.uHow, Math.cos(n.tilt.x), Math.sin(n.tilt.x), show, clamp(n.dive.x, 0, 1));
    gl.uniform2f(p.u.uFit, (ink.w * ink.scale) / ink.canvas.width, (ink.h * ink.scale) / ink.canvas.height);
    gl.uniform1f(p.u.uAwake, clamp(w.wake.x, 0, 1));
    gl.bindBuffer(gl.ARRAY_BUFFER, this.numBuf);
    gl.bufferData(gl.ARRAY_BUFFER, d, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(p.a.aP);
    gl.vertexAttribPointer(p.a.aP, 2, gl.FLOAT, false, 0, 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  private begin(): void {
    this.count = 0;
  }
  /** One small quad: centre, half size, lean, kind, alpha, seed, extra. */
  private add(
    x: number,
    y: number,
    w: number,
    h: number,
    lean: number,
    kind: number,
    a: number,
    seed = 0,
    extra = 0,
  ): void {
    if (this.count >= this.max) return;
    const d = this.bitData,
      c = Math.cos(lean),
      s = Math.sin(lean);
    let o = this.count++ * 40;
    for (let k = 0; k < 4; k++) {
      const u = k & 1 ? 1 : -1,
        v = k & 2 ? 1 : -1,
        dx = u * w,
        dy = v * h;
      d[o++] = x + dx * c - dy * s;
      d[o++] = y + dx * s + dy * c;
      d[o++] = u;
      d[o++] = v;
      d[o++] = kind;
      d[o++] = a;
      d[o++] = seed;
      d[o++] = extra;
      d[o++] = w;
      d[o++] = h;
    }
  }
  private addRope(w: Water): void {
    const r = w.rope,
      a = clamp(r.on.x, 0, 1);
    if (a < 0.01) return;
    for (let i = 0; i < r.n - 1; i++) {
      const dx = r.x[i + 1] - r.x[i],
        dy = r.y[i + 1] - r.y[i],
        l = Math.hypot(dx, dy);
      this.add(
        (r.x[i] + r.x[i + 1]) / 2,
        (r.y[i] + r.y[i + 1]) / 2,
        l / 2 + 0.5,
        1.1,
        Math.atan2(dy, dx),
        5,
        0.75 * a * ropeAt(w, r.x[i] + dx / 2, r.y[i]).a,
      );
    }
    for (let i = 0; i < r.n; i++) {
      const j = Math.max(0, i - 1),
        k = Math.min(r.n - 1, i + 1);
      const q = ropeAt(w, r.x[i], r.y[i]);
      if (q.a > 0.01)
        this.add(r.x[i], r.y[i], r.r * 1.72 * q.s, r.r * q.s, Math.atan2(r.y[k] - r.y[j], r.x[k] - r.x[j]), 4, a * q.a);
    }
  }
  private addLoose(w: Water): void {
    for (const b of w.bubbles) {
      const f = clamp((b.y - w.level.x) / 14, 0, 1);
      this.add(b.x, b.y, b.r, b.r, 0, 3, 0.35 + 0.55 * f, b.s);
    }
    for (const d of w.drops) {
      if (d.run && d.y - d.from > 6) {
        const l = Math.min(d.y - d.from, 150) / 2;
        this.add(d.x, d.y - l, d.r * 0.55, l, 0, 1, 0.13 * d.a);
      }
      this.add(d.x, d.y, d.r, d.r * (d.run ? 1.22 : 1.05), 0, 0, d.a, d.s, d.run ? 1 : 0);
    }
    for (const d of w.spray) {
      const v = Math.hypot(d.vx, d.vy);
      this.add(d.x, d.y, d.r * (1 + Math.min(1.4, v / 700)), d.r * 0.86, Math.atan2(d.vy, d.vx), 2, 0.95, d.s);
    }
    for (const d of w.falling) this.add(d.x, d.y, d.r, d.r * (1.15 + Math.min(0.9, d.v / 1400)), 0, 0, 1, 0, 1);
  }
  private flush(s: Stage): void {
    if (!this.count) return;
    const { gl } = this,
      p = this.bits,
      a = p.a;
    this.use(p, s, { uWave: this.wave, uNoise: this.noise, uFilm: this.film });
    gl.uniform4f(p.u.uFy, s.expo, 0, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bitBuf);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.bitData.subarray(0, this.count * 40));
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.index);
    for (const [name, n, o] of [
      ["aP", 2, 0],
      ["aU", 2, 8],
      ["aK", 4, 16],
      ["aZ", 2, 32],
    ] as const)
      if (a[name] >= 0) {
        gl.enableVertexAttribArray(a[name]);
        gl.vertexAttribPointer(a[name], n, gl.FLOAT, false, 40, o);
      }
    gl.drawElements(gl.TRIANGLES, this.count * 6, gl.UNSIGNED_SHORT, 0);
  }
}
