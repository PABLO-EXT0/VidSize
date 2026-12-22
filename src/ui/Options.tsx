import { useEffect, useState } from "react";
import { time } from "../lib/format";
import { isBusy, planOf, tidyMb, usePress, type Job } from "../store/press";
import type { AudioMode, Codec } from "../types/vidsize";
import { Choice, Toggle } from "./parts";
import { CODECS, SOUND } from "./words";

export const CODEC_CHOICES = (Object.keys(CODECS) as Codec[]).map((c) => [c, CODECS[c].name] as const);
const SOUND_CHOICES = (Object.keys(SOUND) as AudioMode[]).map((m) => [m, SOUND[m]] as const);

export function Options({ job, open, onClose }: { job: Job; open: boolean; onClose: () => void }) {
  const { setOptions } = usePress.getState();
  const plan = planOf(
    job,
    usePress((s) => s.caps),
  );
  const { options } = job;
  const busy = isBusy(job);
  return (
    <aside className={open ? "side up" : "side"} aria-label="Options">
      <div>
        <h2>
          Codec<span>{CODECS[options.codec].hint}</span>
        </h2>
        <Choice
          label="Codec"
          options={CODEC_CHOICES}
          value={options.codec}
          disabled={busy}
          onChange={(codec) => setOptions(job.id, { codec })}
        />
      </div>
      <div>
        <h2>
          Sound{!job.media.has_audio && <span>This clip has none</span>}
        </h2>
        <Choice
          label="Sound"
          options={SOUND_CHOICES}
          value={options.audio_mode}
          disabled={busy || !job.media.has_audio}
          onChange={(audio_mode) => setOptions(job.id, { audio_mode })}
        />
      </div>
      <Trim job={job} disabled={busy} />
      <ExactSize key={job.id} id={job.id} shown={tidyMb(plan.output_bytes)} disabled={busy} />
      {plan.can_downscale && (
        <div className="row">
          <div>
            <b>Shrink to 1080p</b>
            <small>Lets it go smaller safely</small>
          </div>
          <Toggle
            label="Shrink to 1080p"
            on={options.downscale_1080}
            disabled={busy}
            onChange={(downscale_1080) => setOptions(job.id, { downscale_1080 })}
          />
        </div>
      )}
      <button type="button" className="pill shut" onClick={onClose}>
        Done
      </button>
    </aside>
  );
}

function Trim({ job, disabled }: { job: Job; disabled: boolean }) {
  const { setTrim } = usePress.getState();
  const total = job.media.duration_sec;
  const start = job.options.trim_start_sec ?? 0;
  const end = job.options.trim_end_sec ?? total;
  if (total < 1.5) return null;
  const range = { type: "range", min: 0, max: total, step: total > 60 ? 0.5 : 0.1, disabled } as const;
  return (
    <div>
      <h2>Trim</h2>
      <div className="trim" style={{ "--a": `${(start / total) * 100}%`, "--b": `${(end / total) * 100}%` }}>
        <div className="tf">
          {job.strip.map((src, i) => (
            <img key={i} alt="" src={src} />
          ))}
        </div>
        <div className="cut l" />
        <div className="cut r" />
        <input
          {...range}
          aria-label="Start of clip"
          aria-valuetext={time(start)}
          value={start}
          onChange={(e) => setTrim(job.id, Math.min(+e.target.value, end - 1), end)}
        />
        <input
          {...range}
          aria-label="End of clip"
          aria-valuetext={time(end)}
          value={end}
          onChange={(e) => setTrim(job.id, start, +e.target.value)}
        />
      </div>
      <div className="times">
        <span>{time(start)}</span>
        <span>{time(end - start)} kept</span>
        <span>{time(end)}</span>
      </div>
    </div>
  );
}

/** Follows the plate until you type; what you type counts once you leave it or press Enter. */
function ExactSize({ id, shown, disabled }: { id: string; shown: number; disabled: boolean }) {
  const [typed, setTyped] = useState<string | null>(null);
  useEffect(() => setTyped(null), [shown]);
  const apply = () => {
    const mb = Number(typed?.replace(",", "."));
    if (typed !== null && mb > 0 && mb !== shown) {
      usePress.getState().setOptions(id, { profile: "custom", custom_target_mb: mb });
    }
    setTyped(null);
  };
  return (
    <div className="mbbox">
      <label htmlFor="mb">Exact MB</label>
      <input
        id="mb"
        type="text"
        inputMode="decimal"
        value={typed ?? shown}
        disabled={disabled}
        onChange={(e) => setTyped(e.target.value)}
        onBlur={apply}
        onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
      />
    </div>
  );
}
