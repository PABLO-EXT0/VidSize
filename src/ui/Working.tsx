import { isBusy, usePress } from "../store/press";
import { viewOf } from "./view";

/** Shown on the Shelf and Settings while videos are being shrunk, so it is clear the work goes on. */
export function Working() {
  const { jobs, held, caps, select, go } = usePress();
  const busy = jobs.filter(isBusy);
  const job = busy.find((j) => j.state === "compressing") ?? busy[0];
  if (!job) return null;
  const { phase, progress, held: waiting } = viewOf(job, caps, held);
  return (
    <button
      type="button"
      id="working"
      className={phase === "working" ? "live" : undefined}
      onClick={() => {
        select(job.id);
        go("press");
      }}
    >
      <i style={{ width: `${progress * 100}%` }} />
      <b>{job.media.file_name}</b>
      {busy.length > 1 && <span>+{busy.length - 1} more</span>}
      <em>
        {phase === "paused" || waiting ? "Paused" : phase === "waiting" ? "Waiting" : `${Math.floor(progress * 100)}%`}
      </em>
    </button>
  );
}
