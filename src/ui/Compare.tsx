import { useEffect, useState, type KeyboardEvent, type PointerEvent } from "react";
import { reason } from "../lib/api";
import { bytes } from "../lib/format";
import { planOf, usePress, type Job } from "../store/press";
import type { PreviewFrames } from "../types/vidsize";
import { Dialog, Icon } from "./parts";

const keep = (v: number) => Math.min(0.96, Math.max(0.04, v));

/** Presses one moment of the clip for real and shows it against the original. */
export function Compare({ job, onClose }: { job: Job; onClose: () => void }) {
  const plan = planOf(
    job,
    usePress((s) => s.caps),
  );
  const [frames, setFrames] = useState<PreviewFrames | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [line, setLine] = useState(0.5);

  useEffect(() => {
    let open = true;
    usePress
      .getState()
      .preview(job.id)
      .then((f) => open && setFrames(f))
      .catch((e) => open && setError(reason(e)));
    return () => {
      open = false;
    };
  }, [job.id]);

  const drag = (e: PointerEvent<HTMLDivElement>) => {
    if (e.type === "pointerdown") e.currentTarget.setPointerCapture(e.pointerId);
    else if (!e.buttons) return;
    const box = e.currentTarget.getBoundingClientRect();
    setLine(keep((e.clientX - box.left) / box.width));
  };
  const key = (e: KeyboardEvent) => {
    const step = { ArrowLeft: -0.04, ArrowRight: 0.04 }[e.key];
    if (step) setLine((v) => keep(v + step));
  };
  const size = { aspectRatio: `${plan.target_width} / ${plan.target_height}` };

  return (
    <Dialog label="Compare before and after" className="lookbox" onClose={onClose}>
      <div className="lookin">
        <header>
          <h2>{plan.guard === "safe" || job.output ? "Before and after" : "Look at the damage"}</h2>
          <button type="button" className="ic" aria-label="Close" onClick={onClose}>
            <Icon name="x" />
          </button>
        </header>
        {frames ? (
          <div
            className="cmp"
            style={{ ...size, "--line": `${line * 100}%` }}
            tabIndex={0}
            role="slider"
            aria-label="Before and after. Move the line with the arrow keys"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(line * 100)}
            onPointerDown={drag}
            onPointerMove={drag}
            onKeyDown={key}
          >
            <img src={frames.after} alt="After pressing" draggable={false} />
            <img className="was" src={frames.before} alt="Original" draggable={false} />
            <span className="handle" aria-hidden="true">
              <svg width="34" height="34" viewBox="0 0 34 34" fill="none" stroke="currentColor" strokeWidth="3">
                <path d="M13 11l-6 6 6 6M21 11l6 6-6 6" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </span>
            <i>Original</i>
            <i className="r">After</i>
          </div>
        ) : (
          <div className="cmp wait" style={size} role="status">
            {error ? <p>This moment could not be pressed. {error}</p> : <p>Pressing one moment of it to show you…</p>}
          </div>
        )}
        <p>
          {bytes(plan.source_bytes)} next to {bytes(job.output?.size ?? plan.output_bytes)}.{frames && " Drag the line."}
        </p>
      </div>
    </Dialog>
  );
}
