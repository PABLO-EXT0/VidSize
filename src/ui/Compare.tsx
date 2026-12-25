import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { useBack } from "../lib/back";
import { reason } from "../lib/api";
import { bytes } from "../lib/format";
import { usePress } from "../store/press";
import { clamp, smooth } from "../tide/spring";
import { sound } from "../tide/sound";
import { tank } from "../tide/tank";
import { Big, useTick } from "./parts";
import type { View } from "./view";

async function load(url: string): Promise<HTMLImageElement> {
  const image = new Image();
  image.src = url;
  await image.decode();
  return image;
}
/** A player for one side's sound. A blob, because the page may not fetch data URLs. */
function player(url: string | null): HTMLAudioElement | null {
  if (!url) return null;
  const [head, body] = url.split(",");
  const bytes = Uint8Array.from(atob(body), (c) => c.charCodeAt(0));
  const audio = new Audio(URL.createObjectURL(new Blob([bytes], { type: head.slice(5).split(";")[0] })));
  audio.loop = true;
  return audio;
}
type Side = 0 | 1;
interface Film {
  fps: number;
  before: HTMLImageElement[];
  after: HTMLImageElement[];
  canvases: [HTMLCanvasElement, HTMLCanvasElement];
  since: number;
  shown: number;
  sounds: (HTMLAudioElement | null)[];
  hearing: Side | null;
}
function draw(film: Film, at: number): void {
  film.shown = at;
  [film.before, film.after].forEach((side, i) => film.canvases[i].getContext("2d")?.drawImage(side[at], 0, 0));
}
const keep = (share: number) => clamp(share, 0.03, 0.97);

/** Shrinks a few seconds of the clip for real, plays them, and parts it from the original with an upright waterline. */
export function Compare({ v, onClose }: { v: View; onClose: () => void }) {
  const [state, setState] = useState<"waiting" | "shown" | "failed">("waiting");
  const [error, setError] = useState("");
  const [done, setDone] = useState(0);
  const film = useRef<Film | null>(null);
  const [heard, setHeard] = useState<Side | null>(null);
  const [has, setHas] = useState([false, false]);

  /** Plays one side's sound, with the picture in step with it. */
  const hear = (side: Side) => {
    const f = film.current;
    const next = f?.sounds[side];
    if (!f || !next) return;
    const at = ((performance.now() - f.since) / 1000) % (f.before.length / f.fps);
    f.sounds.forEach((a) => a?.pause());
    next.currentTime = at;
    next.play().then(
      () => {
        f.hearing = side;
        setHeard(side);
      },
      // Not allowed until the person presses something, which these buttons are.
      () => setHeard(null),
    );
  };
  const [line, setLine] = useState(0.5);
  const held = useRef<{ id: number; off: number; x: number } | null>(null);
  const bar = useRef<HTMLDivElement>(null);
  const left = useRef<HTMLParagraphElement>(null);
  const right = useRef<HTMLParagraphElement>(null);
  const { id } = v;
  useBack(true, onClose);

  useEffect(() => {
    let open = true;
    const back = document.activeElement as HTMLElement | null;
    tank.setComparing(true);
    const { clips, stop } = usePress.getState().preview(id, (share) => open && setDone(share));
    clips
      .then(async ({ fps, before, after, sound_before, sound_after }) => {
        const [first, second] = await Promise.all([Promise.all(before.map(load)), Promise.all(after.map(load))]);
        if (!open) return;
        const canvases = [first[0], second[0]].map((image) => {
          const canvas = document.createElement("canvas");
          [canvas.width, canvas.height] = [image.width, image.height];
          return canvas;
        }) as [HTMLCanvasElement, HTMLCanvasElement];
        const sounds = [player(sound_before), player(sound_after)];
        film.current = { fps, before: first, after: second, canvases, since: performance.now(), shown: 0, sounds, hearing: null };
        setHas(sounds.map(Boolean));
        draw(film.current, 0);
        tank.pairUp(...canvases);
        setState("shown");
        hear(sounds[1] ? 1 : 0);
      })
      .catch((e) => {
        if (!open) return;
        setError(reason(e));
        setState("failed");
      });
    return () => {
      open = false;
      stop();
      film.current?.sounds.forEach((a) => {
        if (!a) return;
        a.pause();
        URL.revokeObjectURL(a.src);
      });
      film.current = null;
      tank.setComparing(false);
      // The tank's words can only take the focus once they are back.
      setTimeout(() => back?.focus({ preventScroll: true }));
    };
  }, [id]);
  useEffect(() => {
    if (state === "shown") bar.current?.focus({ preventScroll: true });
  }, [state]);
  useEffect(() => {
    const escape = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      onClose();
    };
    addEventListener("keydown", escape, true);
    return () => removeEventListener("keydown", escape, true);
  }, [onClose]);

  useTick(() => {
    const { W, m, small } = tank.size;
    const { compare } = tank.water;
    if (state !== "shown") return;
    const f = film.current;
    if (f) {
      // Both sides take the same frame, so they never drift apart.
      const audio = f.hearing === null ? null : f.sounds[f.hearing];
      const clock = audio && !audio.paused ? audio.currentTime : (performance.now() - f.since) / 1000;
      const at = Math.floor(clock * f.fps) % f.before.length;
      if (at !== f.shown) {
        draw(f, at);
        tank.playPair(...f.canvases);
      }
    }
    compare.x.to = line * W;
    if (held.current) compare.x.jump(line * W);
    const x = compare.x.x;
    if (bar.current) bar.current.style.transform = `translate3d(${x.toFixed(1)}px,0,0)`;
    // A name fades as the line runs over it.
    const reach = m + (small ? 120 : 190);
    if (left.current) left.current.style.opacity = smooth(m + 10, reach, x).toFixed(2);
    if (right.current) right.current.style.opacity = smooth(m + 10, reach, W - x).toFixed(2);
  });

  const down = (e: PointerEvent<HTMLElement>) => {
    if (state !== "shown" || e.button || held.current || (e.target as HTMLElement).closest("button")) return;
    const at = tank.water.compare.x.x;
    held.current = { id: e.pointerId, off: Math.abs(e.clientX - at) < 40 ? e.clientX - at : 0, x: e.clientX };
    e.currentTarget.setPointerCapture(e.pointerId);
    e.preventDefault();
    sound.wake();
    sound.grab();
    move(e);
  };
  const move = (e: PointerEvent) => {
    const h = held.current;
    if (h?.id !== e.pointerId) return;
    tank.water.compare.held = e.clientY;
    setLine(keep((e.clientX - h.off) / innerWidth));
    sound.drag(clamp(Math.abs(e.clientX - h.x) / 34, 0, 1));
    h.x = e.clientX;
  };
  const up = () => {
    held.current = null;
    tank.water.compare.held = null;
    sound.rest();
  };
  const key = (e: KeyboardEvent) => {
    const steps: Record<string, number> = {
      ArrowLeft: -0.03,
      ArrowDown: -0.03,
      ArrowRight: 0.03,
      ArrowUp: 0.03,
      PageDown: -0.12,
      PageUp: 0.12,
      Home: -1,
      End: 1,
    };
    const step = steps[e.key];
    if (!step) return;
    e.preventDefault();
    setLine((was) => keep(was + step));
  };
  const say = {
    waiting: `Shrinking a few seconds of it to show you, ${Math.round(done * 100)}%`,
    shown:
      v.quality < 1
        ? "Too small. This is how it breaks up."
        : "The same seconds, twice. Drag the waterline and look closely.",
    failed: `These seconds could not be shown. ${error}`,
  }[state];
  return (
    <section
      id="compare"
      aria-label="Compare"
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
    >
      {state === "shown" && (
        <>
          <p ref={left}>
            <b>Original</b>
            <span>{bytes(v.original)}</span>
          </p>
          <p ref={right}>
            <b>{v.job.output ? "New" : "New, about"}</b>
            <span>{bytes(v.target)}</span>
          </p>
          <div
            id="split"
            ref={bar}
            role="slider"
            tabIndex={0}
            aria-label="Waterline between the original and the new one"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(line * 100)}
            aria-valuetext={`${Math.round(line * 100)}% original`}
            onKeyDown={key}
          >
            <i>
              <svg viewBox="0 0 40 24" aria-hidden="true">
                <path d="m13 5-7 7 7 7M27 5l7 7-7 7" />
              </svg>
            </i>
          </div>
        </>
      )}
      <div className="foot">
        <p role="status" className={state === "waiting" ? "waiting" : undefined}>
          {say}
        </p>
        {state === "shown" && (has[0] || has[1]) && (
          <div className="hear" role="group" aria-label="Which sound to hear">
            {(["Hear original", "Hear new"] as const).map(
              (name, side) =>
                has[side] && (
                  <button key={name} type="button" className="word" aria-pressed={heard === side} onClick={() => hear(side as Side)}>
                    {name}
                  </button>
                ),
            )}
          </div>
        )}
        <Big onClick={onClose}>{state === "waiting" ? "Cancel" : "Back to the tank"}</Big>
      </div>
    </section>
  );
}
