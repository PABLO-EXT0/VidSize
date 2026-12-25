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

async function toCanvas(url: string): Promise<HTMLCanvasElement> {
  const image = new Image();
  image.src = url;
  await image.decode();
  const canvas = document.createElement("canvas");
  [canvas.width, canvas.height] = [image.width, image.height];
  canvas.getContext("2d")?.drawImage(image, 0, 0);
  return canvas;
}
const keep = (share: number) => clamp(share, 0.03, 0.97);

/** Shrinks one moment of the clip for real, and parts it from the original with an upright waterline. */
export function Compare({ v, onClose }: { v: View; onClose: () => void }) {
  const [state, setState] = useState<"waiting" | "shown" | "failed">("waiting");
  const [error, setError] = useState("");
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
    usePress
      .getState()
      .preview(id)
      .then(({ before, after }) => Promise.all([toCanvas(before), toCanvas(after)]))
      .then(([before, after]) => {
        if (!open) return;
        tank.pairUp(before, after);
        setState("shown");
      })
      .catch((e) => {
        if (!open) return;
        setError(reason(e));
        setState("failed");
      });
    return () => {
      open = false;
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
    waiting: "Shrinking one moment of it to show you",
    shown:
      v.quality < 1
        ? "Too small. This is how it breaks up."
        : "The same moment, twice. Drag the waterline and look closely.",
    failed: `This moment could not be shown. ${error}`,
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
        <Big onClick={onClose}>Back to the tank</Big>
      </div>
    </section>
  );
}
