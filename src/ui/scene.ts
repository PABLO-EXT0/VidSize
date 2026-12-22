// The press itself. Drawn with three.js, or as a plain picture where 3D is
// unavailable (many Linux machines), from the same camera and positions.
import * as THREE from "three";

export interface Pressed {
  id: string;
  poster: string | null;
  state: "ready" | "working" | "done" | "failed";
  /** Size after pressing, as a share of the original. */
  share: number;
  /** 0 to 1 while working. */
  progress: number;
  /** Where the picture starts to break up, or null for no stops. */
  limit: number | null;
  /** Below 1 the picture on the press shows damage. */
  quality: number;
}

export interface Place {
  x: number;
  y: number;
}
export interface Scene {
  /** What is under the plate. Null for an empty press. */
  show(clip: Pressed | null): void;
  /** Where on the page the press stands. */
  place(box: DOMRect, phone: boolean): void;
  /** Page position of a share of the original on the ruler, and of the plate. */
  ruler(share: number): Place;
  handle(): Place;
  /** Is this page position on the clip or the plate? */
  hit(x: number, y: number): boolean;
  /** Pixels between nothing and the full size. */
  travel(): number;
  dragging: boolean;
  dispose(): void;
}

const FULL = 7.4;
const WIDE = 7;
const DEEP = 3.7;
const SLICES = 18;
const FOV = 24;
const PICTURE = { w: 900, h: 720 };

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const heightOf = (share: number) => clamp(share, 0.015, 1) * FULL;

/** A block with rounded corners and a soft edge. */
function slab(w: number, h: number, d: number, r = 0.28): THREE.BufferGeometry {
  const a = w / 2 - 0.06;
  const b = d / 2 - 0.06;
  const s = new THREE.Shape();
  s.moveTo(-a + r, -b);
  s.lineTo(a - r, -b);
  s.absarc(a - r, -b + r, r, -Math.PI / 2, 0);
  s.lineTo(a, b - r);
  s.absarc(a - r, b - r, r, 0, Math.PI / 2);
  s.lineTo(-a + r, b);
  s.absarc(-a + r, b - r, r, Math.PI / 2, Math.PI);
  s.lineTo(-a, -b + r);
  s.absarc(-a + r, -b + r, r, Math.PI, Math.PI * 1.5);
  const g = new THREE.ExtrudeGeometry(s, {
    depth: h - 0.12,
    bevelSize: 0.06,
    bevelThickness: 0.06,
    bevelSegments: 3,
    curveSegments: 8,
  });
  g.rotateX(-Math.PI / 2);
  g.translate(0, -h / 2 + 0.06, 0);
  return g;
}

function load(src: string): Promise<HTMLImageElement> {
  const image = new Image();
  image.src = src;
  return image.decode().then(() => image);
}

/** The poster, cropped for the block. Under quality 1 it goes through a rough JPEG, so it breaks up as video does. */
async function picture(src: string | null, quality: number): Promise<HTMLCanvasElement> {
  const canvas = document.createElement("canvas");
  canvas.width = PICTURE.w;
  canvas.height = PICTURE.h;
  const g = canvas.getContext("2d") as CanvasRenderingContext2D;
  if (!src) {
    g.fillStyle = "#5b4a2a";
    g.fillRect(0, 0, PICTURE.w, PICTURE.h);
    return canvas;
  }
  const image = await load(src);
  const scale = Math.max(PICTURE.w / image.width, PICTURE.h / image.height);
  const w = image.width * scale;
  const h = image.height * scale;
  g.imageSmoothingQuality = "high";
  g.drawImage(image, (PICTURE.w - w) / 2, (PICTURE.h - h) / 2, w, h);
  if (quality >= 1) return canvas;

  const small = document.createElement("canvas");
  small.width = PICTURE.w * 0.6;
  small.height = PICTURE.h * 0.6;
  small.getContext("2d")?.drawImage(canvas, 0, 0, small.width, small.height);
  const q = Math.min(quality, 0.9) * 0.8;
  const jpeg = q >= 0.45 ? 0.05 + (q - 0.45) * 0.38 : 0.02 + q * 0.06;
  const rough = await load(small.toDataURL("image/jpeg", jpeg));
  g.imageSmoothingEnabled = false;
  g.drawImage(rough, 0, 0, PICTURE.w, PICTURE.h);
  return canvas;
}

/** Average colour of a strip, for the sides of the block. */
function average(source: HTMLCanvasElement, x: number, y: number, w: number, h: number, shade: number): THREE.Color {
  const one = document.createElement("canvas");
  one.width = one.height = 1;
  const g = one.getContext("2d", { willReadFrequently: true }) as CanvasRenderingContext2D;
  g.drawImage(source, x, y, w, h, 0, 0, 1, 1);
  const [r, gr, b] = g.getImageData(0, 0, 1, 1).data;
  return new THREE.Color().setRGB((r / 255) * shade, (gr / 255) * shade, (b / 255) * shade, THREE.SRGBColorSpace);
}

function createRenderer(canvas: HTMLCanvasElement): THREE.WebGLRenderer | null {
  // Asked on a spare canvas: one that has tried WebGL can no longer give a 2D picture.
  const probe = document.createElement("canvas").getContext("webgl2");
  if (!probe) return null;
  probe.getExtension("WEBGL_lose_context")?.loseContext();
  try {
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    renderer.setPixelRatio(Math.min(2, devicePixelRatio));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    return renderer;
  } catch {
    return null;
  }
}

export function createScene(host: HTMLElement, onDraw: () => void): Scene {
  // Always a fresh canvas: a used one keeps the old context.
  const canvas = host.appendChild(document.createElement("canvas"));
  const renderer = createRenderer(canvas);
  const flat = renderer ? null : canvas.getContext("2d");
  const still = matchMedia("(prefers-reduced-motion: reduce)");

  const scene = new THREE.Scene();
  scene.background = new THREE.Color("#ffc845");
  scene.add(new THREE.HemisphereLight("#fff4d8", "#d98a10", 2.1));
  const sun = new THREE.DirectionalLight("#fff3d8", 2.6);
  sun.position.set(-9, 17, 13);
  sun.castShadow = true;
  sun.shadow.mapSize.set(1536, 1536);
  Object.assign(sun.shadow.camera, { left: -18, right: 18, top: 18, bottom: -8, far: 60 });
  sun.shadow.radius = 5;
  sun.shadow.bias = -0.0006;
  scene.add(sun);
  const camera = new THREE.PerspectiveCamera(FOV, 1, 1, 200);

  const material = (color: string, roughness = 0.5, metalness = 0) =>
    new THREE.MeshStandardMaterial({ color, roughness, metalness });
  const add = (
    geometry: THREE.BufferGeometry,
    look: THREE.Material | THREE.Material[],
    [x, y, z]: [number, number, number],
    shadows = true,
  ) => {
    const mesh = new THREE.Mesh(geometry, look);
    mesh.position.set(x, y, z);
    mesh.castShadow = mesh.receiveShadow = shadows;
    scene.add(mesh);
    return mesh;
  };

  const black = material("#1b160e", 0.42);
  const gold = material("#f0ab1c", 0.3, 0.25);
  const red = material("#d5301c", 0.45);
  const floor = add(new THREE.PlaneGeometry(900, 120), material("#f3a90f", 0.95), [0, -0.9, 0]);
  floor.castShadow = false;
  floor.rotation.x = -Math.PI / 2;
  add(new THREE.PlaneGeometry(900, 500), new THREE.MeshBasicMaterial({ color: "#ffc845" }), [0, 30, -34], false);
  add(new THREE.CircleGeometry(9.5, 72), new THREE.MeshBasicMaterial({ color: "#ffe9ae" }), [-4.4, 8.6, -30], false);
  add(slab(10.6, 0.9, 5.4), black, [0, -0.45, 0]);
  add(slab(10.6, 1, 5.4), black, [0, 11, 0]);
  const post = new THREE.CylinderGeometry(0.22, 0.22, 11, 28);
  const ring = new THREE.CylinderGeometry(0.42, 0.42, 0.3, 28);
  const stops: THREE.Mesh[] = [];
  for (const x of [-4.5, 4.5]) {
    for (const z of [-1.75, 1.75]) {
      add(post, gold, [x, 5.4, z]);
      stops.push(add(ring, red, [x, 1, z]));
    }
  }

  const plate = new THREE.Group();
  const head = new THREE.Mesh(slab(10, 0.8, 4.9), black);
  const rod = new THREE.Mesh(new THREE.CylinderGeometry(0.75, 0.75, 12, 40), gold);
  head.position.y = 0.4;
  for (const part of [head, rod]) {
    part.castShadow = part.receiveShadow = true;
    plate.add(part);
  }
  const arrow = new THREE.Shape([
    new THREE.Vector2(-0.16, -0.2),
    new THREE.Vector2(0.2, 0),
    new THREE.Vector2(-0.16, 0.2),
  ]);
  const badge = new THREE.Mesh(new THREE.ShapeGeometry(arrow), new THREE.MeshBasicMaterial({ color: "#f6b426" }));
  badge.position.set(0, 0.4, 2.47);
  plate.add(badge);
  scene.add(plate);

  // The clip, cut into slices that share one picture.
  const texture = new THREE.CanvasTexture(document.createElement("canvas"));
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  const front = new THREE.MeshBasicMaterial({ map: texture });
  const side = material("#4a3f63", 0.8);
  const top = material("#ffffff", 0.8);
  const slices = Array.from({ length: SLICES }, (_, i) => {
    const g = new THREE.BoxGeometry(1, 1, 1);
    const uv = g.attributes.uv;
    // Vertices 16 to 19 are the front.
    for (let k = 16; k < 20; k++) uv.setY(k, (i + uv.getY(k)) / SLICES);
    return add(g, [side, side, top, side, front, side], [0, 0, 0]);
  });

  // The outline of the original size. Its faces stay clear of the clip's: two
  // faces in one plane flicker into stripes.
  const ghost = new THREE.Group();
  const outline = new THREE.BoxGeometry(WIDE + 0.05, FULL + 0.05, DEEP - 0.1);
  ghost.add(
    new THREE.Mesh(
      outline,
      new THREE.MeshBasicMaterial({ color: "#fff3d6", transparent: true, opacity: 0.3, depthWrite: false }),
    ),
    new THREE.LineSegments(
      new THREE.EdgesGeometry(outline),
      new THREE.LineBasicMaterial({ color: "#17130c", transparent: true, opacity: 0.55 }),
    ),
  );
  ghost.position.y = FULL / 2;
  scene.add(ghost);

  let clip: Pressed | null = null;
  let box: DOMRect | null = null;
  let phone = false;
  let width = 0;
  let height = 0;
  let current = FULL + 1.2;
  let wanted = current;
  let painted = "";
  let queued = 0;
  let last = 0;

  const point = new THREE.Vector3();
  const project = (x: number, y: number, z: number): Place => {
    point.set(x, y, z).project(camera);
    return { x: ((point.x + 1) / 2) * width, y: ((1 - point.y) / 2) * height };
  };

  function aim() {
    if (!clip) wanted = FULL + 1.2;
    else if (clip.state === "done") wanted = heightOf(clip.share) + 1.6;
    else if (clip.state === "failed") wanted = heightOf(0.62) + 0.3;
    else if (clip.state === "working") wanted = FULL + (heightOf(clip.share) - FULL) * clip.progress;
    else wanted = heightOf(clip.share);
    if (still.matches) current = wanted;
  }

  async function paint() {
    if (!clip) return;
    const quality = clip.state === "ready" && clip.quality < 1 ? Math.max(0.1, Math.round(clip.quality * 10) / 10) : 1;
    const key = `${clip.id} ${clip.poster?.length} ${quality}`;
    if (key === painted) return;
    painted = key;
    const image = await picture(clip.poster, quality).catch(() => picture(null, 1));
    if (painted !== key) return;
    texture.dispose();
    texture.image = image;
    texture.needsUpdate = true;
    top.color.copy(average(image, 0, 0, PICTURE.w, 60, 1));
    side.color.copy(average(image, PICTURE.w - 60, 0, 60, PICTURE.h, 0.7));
    request();
  }

  function pose() {
    const block = !clip ? 0 : clip.state === "done" ? heightOf(clip.share) : Math.min(current, FULL);
    // First the gaps between the slices close, then the block itself flattens and spreads.
    const solid = FULL * 0.72;
    const thick = Math.min(block, solid) / SLICES;
    const gap = Math.max(0, block - solid) / SLICES;
    const wide = WIDE * (1 + 0.22 * (1 - Math.min(1, block / solid)));
    slices.forEach((s, i) => {
      s.visible = clip !== null;
      s.scale.set(wide, Math.max(0.001, thick), DEEP);
      s.position.set(gap ? Math.sin(i * 2.4) * Math.min(0.12, gap * 0.5) : 0, i * (thick + gap) + thick / 2, 0);
    });
    ghost.visible = clip !== null;
    plate.position.y = Math.max(current, block);
    const length = Math.min(12, (phone ? 11.9 : 40) - plate.position.y - 0.8);
    rod.scale.y = length / 12;
    rod.position.y = 0.8 + length / 2;
    const limit = clip && clip.state !== "done" ? clip.limit : null;
    for (const stop of stops) {
      stop.visible = limit !== null;
      if (limit !== null) stop.position.y = clamp(heightOf(limit), 0.15, FULL) - 0.15;
    }
  }

  function look() {
    if (innerWidth !== width || innerHeight !== height) {
      width = innerWidth;
      height = innerHeight;
      if (renderer) renderer.setSize(width, height, false);
      else {
        const dpr = Math.min(2, devicePixelRatio);
        canvas.width = width * dpr;
        canvas.height = height * dpr;
        flat?.setTransform(dpr, 0, 0, dpr, 0, 0);
      }
    }
    if (!box?.height) return;
    // Room for the ruler's words on the right.
    const words = phone ? 88 : box.width < 430 ? 112 : 158;
    const half = 2 * Math.tan(THREE.MathUtils.degToRad(FOV / 2));
    const distance = Math.max(
      ((phone ? 14 : 13.6) / half) * (height / box.height),
      (12.2 / half) * (height / Math.max(80, box.width - words)),
    );
    camera.aspect = width / height;
    camera.position.set(-distance * 0.25, 5.1 + distance * 0.17, distance * 0.95);
    camera.lookAt(0, 5.1, 0);
    camera.far = distance * 2 + 200;
    const shift = phone ? 46 : words / 2;
    camera.setViewOffset(
      width,
      height,
      width / 2 - (box.left + box.width / 2 - shift),
      height / 2 - (box.top + box.height / 2),
      width,
      height,
    );
    camera.updateMatrixWorld(true);
  }

  function drawFlat(g: CanvasRenderingContext2D) {
    const rect = (x0: number, x1: number, y0: number, y1: number): [number, number, number, number] => {
      // Heights are taken at the middle, so nothing leans.
      const up = project(0, y1, 2).y;
      const left = project(x0, y0, 2).x;
      return [left, up, project(x1, y0, 2).x - left, Math.max(1, project(0, y0, 2).y - up)];
    };
    const fill = (color: string, x0: number, x1: number, y0: number, y1: number) => {
      g.fillStyle = color;
      g.beginPath();
      g.roundRect(...rect(x0, x1, y0, y1), 5);
      g.fill();
    };
    g.fillStyle = "#ffc845";
    g.fillRect(0, 0, width, height);
    g.fillStyle = "#f6ae1c";
    g.fillRect(0, project(0, 1.6, 0).y, width, height);
    fill("#d98d0c", -4.8, -4.3, 0, 11);
    fill("#d98d0c", 4.3, 4.8, 0, 11);
    const y = plate.position.y;
    fill("#e09a12", -0.8, 0.8, y, phone ? 11.9 : 26);
    if (clip) {
      fill("#fff3d666", -WIDE / 2, WIDE / 2, 0, FULL);
      const { x: wide, y: thick } = slices[0].scale;
      const image = texture.image as HTMLCanvasElement;
      const up = slices[SLICES - 1].position.y + thick / 2;
      if (image.width) g.drawImage(image, ...rect(-wide / 2, wide / 2, 0, up));
    }
    fill("#1b160e", -5.2, 5.2, y, y + 0.8);
    fill("#1b160e", -5.3, 5.3, 10.5, 11.5);
    fill("#1b160e", -5.3, 5.3, -0.9, 0);
    if (stops[0].visible) {
      const at = stops[0].position.y;
      fill("#d5301c", -4.95, -4.15, at - 0.15, at + 0.15);
      fill("#d5301c", 4.15, 4.95, at - 0.15, at + 0.15);
    }
  }

  function draw(now: number) {
    queued = 0;
    // The same speed at 60 and 144 frames a second.
    const frames = last ? Math.min(4, (now - last) / 16.7) : 1;
    current += (wanted - current) * (1 - (api.dragging ? 0.4 : 0.8) ** frames);
    if (Math.abs(current - wanted) < 0.004) current = wanted;
    look();
    pose();
    if (renderer) renderer.render(scene, camera);
    else if (flat) drawFlat(flat);
    onDraw();
    last = current === wanted ? 0 : now;
    if (current !== wanted) request();
  }
  /** Draws once, and keeps going only while something moves. */
  function request() {
    queued ||= requestAnimationFrame(draw);
  }

  const api: Scene = {
    dragging: false,
    show(next) {
      clip = next;
      aim();
      void paint();
      request();
    },
    place(next, isPhone) {
      box = next;
      phone = isPhone;
      request();
    },
    ruler: (share) => project(5.7, heightOf(share), 2.4),
    handle: () => project(0, current + 0.62, 2.6),
    hit(x, y) {
      const middle = project(0, 0, 0).x;
      const reach = project(5, 0, 0).x - middle;
      return (
        Math.abs(x - middle) < reach && y < project(0, 0, 2.4).y + 20 && y > project(0, FULL, 2.4).y - 90
      );
    },
    travel: () => project(0, 0, 2.4).y - project(0, FULL, 2.4).y,
    dispose() {
      cancelAnimationFrame(queued);
      painted = "gone";
      scene.traverse((o) => {
        if (o instanceof THREE.Mesh || o instanceof THREE.LineSegments) {
          o.geometry.dispose();
          for (const m of [o.material].flat() as THREE.Material[]) m.dispose();
        }
      });
      texture.dispose();
      renderer?.dispose();
      renderer?.forceContextLoss();
      canvas.remove();
    },
  };
  return api;
}
