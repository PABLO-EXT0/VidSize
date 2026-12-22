import { useEffect, useRef } from "react";
import { bytes } from "../lib/format";
import { isBusy, isReady, planOf, usePress, type Job } from "../store/press";
import { Icon } from "./parts";

export function Belt() {
  const { jobs, selected, held, caps, ready, select, startAll, pauseAll, clearDone } = usePress();
  const waiting = ready ? jobs.filter((j) => isReady(j, caps)).length : 0;
  const busy = jobs.filter(isBusy);
  const stopped = busy.length > 0 && busy.every((j) => j.state === "paused" || (held && j.state === "queued"));
  return (
    <div className="belt">
      <ul aria-label="Queue">
        {jobs.map((job) => (
          <Slab key={job.id} job={job} selected={job.id === selected} onSelect={() => select(job.id)} />
        ))}
      </ul>
      <div className="run">
        {stopped ? (
          <button type="button" className="pill" onClick={() => void startAll()}>
            <Icon name="play" />
            Start all
          </button>
        ) : (
          <>
            {(waiting > 1 || (waiting === 1 && jobs.length > 1)) && (
              <button type="button" className="pill" onClick={() => void startAll()}>
                Start all {waiting}
              </button>
            )}
            {busy.length > 0 ? (
              <button type="button" className="pill" onClick={() => void pauseAll()}>
                <Icon name="pause" />
                Pause all
              </button>
            ) : (
              waiting < 2 &&
              jobs.some((j) => j.state === "success") && (
                <button type="button" className="pill" onClick={clearDone}>
                  Clear done
                </button>
              )
            )}
          </>
        )}
      </div>
    </div>
  );
}

function Slab({ job, selected, onSelect }: { job: Job; selected: boolean; onSelect: () => void }) {
  const plan = planOf(
    job,
    usePress((s) => s.caps),
  );
  const held = usePress((s) => s.held);
  const slab = useRef<HTMLButtonElement>(null);
  // Only when the selection moves: progress redraws the slabs all the time, and
  // scrolling on each of those would pull the belt out from under a finger.
  useEffect(() => {
    if (selected) slab.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [selected]);
  const bad = job.state === "failed" || (job.state === "ready" && plan.guard !== "safe");
  const tag = {
    ready: { safe: null, leave: "Leave it", tight: "Too small", downscale: "Too small" }[plan.guard],
    queued: held ? "Paused" : "Waiting",
    compressing: `${Math.floor(job.progress)}%`,
    paused: "Paused",
    success: "Done",
    failed: "Jammed",
  }[job.state];
  return (
    <li>
      <button
        type="button"
        className={`slab${bad ? " bad" : ""}${job.state === "success" ? " done" : ""}`}
        aria-pressed={selected}
        onClick={onSelect}
        ref={slab}
      >
        {job.strip[2] && <img alt="" src={job.strip[2]} />}
        {tag && <em>{tag}</em>}
        <span>
          <b>{job.media.file_name}</b>
          <s>{bytes(plan.source_bytes)} → </s>
          {bytes(job.output?.size ?? plan.output_bytes)}
        </span>
        {isBusy(job) && <i style={{ width: `${job.progress}%` }} />}
      </button>
    </li>
  );
}
