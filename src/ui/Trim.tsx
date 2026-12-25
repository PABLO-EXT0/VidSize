import { useEffect, useRef, type KeyboardEvent, type PointerEvent } from "react";
import { useBack } from "../lib/back";
import { time } from "../lib/format";
import { usePress, type Job } from "../store/press";
import { filmOf, STRIP } from "../tide/film";
import { clamp } from "../tide/spring";
import { sound } from "../tide/sound";
import { tank } from "../tide/tank";
import { useTick, Word } from "./parts";

type Hold = "start" | "end" | "both";

/** The clip as a strip of film with a handle at each end. The tank shows the moment you are at. */
export function Trim({ job, onClose }: { job: Job; onClose: () => void }) {
  const { setTrim } = usePress.getState();
  const total = job.media.duration_sec;
  const start = job.options.trim_start_sec ?? 0;
  const end = job.options.trim_end_sec ?? total;
  const film = filmOf(job.media);
  const strip = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const held = useRef<{ what: Hold; off: number } | null>(null);
  const drawnAt = useRef(0);
  useBack(true, onClose);

  useEffect(() => {
    film.wakeStrip();
    sound.click();
    return () => tank.scrub(null);
  }, [film]);
  useEffect(() => {
    const escape = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      onClose();
    };
    addEventListener("keydown", escape, true);
    return () => removeEventListener("keydown", escape, true);
  }, [onClose]);

  useTick((_, seconds) => {
    const c = canvas.current;
    if (!c || Math.abs(seconds - drawnAt.current) < 0.15) return;
    drawnAt.current = seconds;
    const scale = Math.min(2, devicePixelRatio || 1);
    const [w, h] = [Math.round(c.clientWidth * scale), Math.round(c.clientHeight * scale)];
    if (c.width !== w || c.height !== h) [c.width, c.height] = [w, h];
    const g = c.getContext("2d") as CanvasRenderingContext2D;
    const each = clamp((h * film.w) / film.h, h * 0.72, h * 1.7);
    const n = Math.max(2, Math.round(w / each));
    for (let i = 0; i < n; i++) film.drawStill(g, (i * w) / n, 0, w / n + 1, h, Math.floor(((i + 0.5) / n) * STRIP));
    g.fillStyle = "rgba(6,8,10,.55)";
    for (let i = 1; i < n; i++) g.fillRect((i * w) / n - 1, 0, 2, h);
  });

  const timeAt = (e: PointerEvent) => {
    const box = (strip.current as HTMLDivElement).getBoundingClientRect();
    return ((e.clientX - box.left) / box.width) * total;
  };
  const down = (what: Hold) => (e: PointerEvent<HTMLElement>) => {
    if (e.button) return;
    e.preventDefault();
    e.stopPropagation();
    sound.wake();
    held.current = { what, off: timeAt(e) - (what === "end" ? end : start) };
    e.currentTarget.setPointerCapture(e.pointerId);
    if (what !== "both") e.currentTarget.focus({ preventScroll: true });
  };
  const move = (e: PointerEvent) => {
    if (!held.current) return;
    const { what, off } = held.current;
    const at = timeAt(e) - off;
    let shown = at;
    if (what === "start") setTrim(job.id, (shown = Math.min(at, end - 1)), end);
    else if (what === "end") setTrim(job.id, start, (shown = Math.max(at, start + 1)));
    else setTrim(job.id, (shown = clamp(at, 0, total - (end - start))), shown + end - start);
    tank.scrub(clamp(shown / total, 0, 0.999));
    sound.drag(0.25);
  };
  const up = () => {
    if (!held.current) return;
    held.current = null;
    tank.scrub(null);
    sound.rest();
    sound.click();
  };
  const key = (what: "start" | "end") => (e: KeyboardEvent) => {
    const steps: Record<string, number> = {
      ArrowLeft: -1,
      ArrowDown: -1,
      ArrowRight: 1,
      ArrowUp: 1,
      PageUp: 10,
      PageDown: -10,
    };
    const step = steps[e.key];
    if (!step) return;
    e.preventDefault();
    const by = step * (e.shiftKey ? 0.1 : 1);
    if (what === "start") setTrim(job.id, Math.min(start + by, end - 1), end);
    else setTrim(job.id, start, Math.max(end + by, start + 1));
  };
  const moves = { onPointerMove: move, onPointerUp: up, onPointerCancel: up };
  const [a, b] = [`${(start / total) * 100}%`, `${(end / total) * 100}%`];
  const handle = (what: "start" | "end", at: number, left: string) => (
    <button
      type="button"
      className="cut"
      role="slider"
      aria-label={what === "start" ? "Start of clip" : "End of clip"}
      aria-valuemin={0}
      aria-valuemax={Math.round(total)}
      aria-valuenow={Math.round(at)}
      aria-valuetext={time(at)}
      style={{ left }}
      autoFocus={what === "start"}
      onPointerDown={down(what)}
      onKeyDown={key(what)}
      {...moves}
    />
  );
  const trimmed = start > 0 || end < total;
  return (
    <div id="trim">
      <div id="strip" ref={strip} onPointerDown={down("both")} {...moves}>
        <canvas ref={canvas} aria-hidden="true" />
        <i style={{ left: 0, width: a }} />
        <i style={{ left: b, right: 0 }} />
        {handle("start", start, a)}
        {handle("end", end, b)}
      </div>
      <p>{trimmed ? `${time(start)} to ${time(end)}, ${time(end - start)} long` : `All of it, ${time(total)}`}</p>
      {trimmed ? <Word onClick={() => setTrim(job.id, 0, total)}>Keep all of it</Word> : <span />}
      <Word onClick={onClose}>Done</Word>
    </div>
  );
}
