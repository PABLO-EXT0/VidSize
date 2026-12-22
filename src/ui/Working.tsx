import { isBusy, usePress } from "../store/press";

/**
 * Shown on the Shelf and Settings while videos are being pressed, so it is clear
 * the work goes on. The moving stripes also keep the screen drawing, as the
 * press does; some phones slow down when nothing on screen moves.
 */
export function Working() {
  const jobs = usePress((s) => s.jobs);
  const held = usePress((s) => s.held);
  const busy = jobs.filter(isBusy);
  const job = busy.find((j) => j.state === "compressing") ?? busy[0];
  if (!job) return null;
  const more = busy.length - 1;
  return (
    <button
      type="button"
      className={job.state === "compressing" ? "working live" : "working"}
      onClick={() => {
        usePress.getState().select(job.id);
        usePress.getState().go("press");
      }}
    >
      <b>{job.media.file_name}</b>
      {more > 0 && <span>+{more} more</span>}
      <em>{job.state === "paused" || (held && job.state === "queued") ? "Paused" : job.state === "queued" ? "Waiting" : `${Math.floor(job.progress)}%`}</em>
      <i style={{ width: `${job.progress}%` }} />
    </button>
  );
}
