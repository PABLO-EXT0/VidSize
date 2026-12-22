import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { bytes, encoderPlace, facts, time } from "../lib/format";
import { MB } from "../lib/plan";
import { isBusy, planOf, usePress, type Job } from "../store/press";
import type { Plan } from "../types/vidsize";
import { Belt } from "./Belt";
import { Compare } from "./Compare";
import { Options } from "./Options";
import { Dialog, Icon, PHONE, useMedia } from "./parts";
import { createScene, type Pressed, type Scene } from "./scene";
import { CODECS, notes, PROFILES, verdict } from "./words";

export function Press() {
  const { jobs, selected, caps, adding } = usePress();
  const job = jobs.find((j) => j.id === selected) ?? null;
  const [sheet, setSheet] = useState(false);
  const [comparing, setComparing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const plan = job && planOf(job, caps);
  return (
    <>
      <Stage job={job} plan={plan}>
        {job && plan ? (
          <>
            <Say job={job} plan={plan} onCompare={() => setComparing(true)} onDelete={() => setDeleting(true)} onOptions={() => setSheet(true)} />
            <Options job={job} open={sheet} onClose={() => setSheet(false)} />
          </>
        ) : (
          <Empty adding={adding > 0} />
        )}
      </Stage>
      {jobs.length > 0 && <Belt />}
      {comparing && job && <Compare job={job} onClose={() => setComparing(false)} />}
      {deleting && job?.output && plan && <KeepOne job={job} plan={plan} onClose={() => setDeleting(false)} />}
    </>
  );
}

function Empty({ adding }: { adding: boolean }) {
  const { caps, history, pickVideos, pickFolder } = usePress();
  const phone = caps.platform === "android";
  return (
    <div className="empty">
      <h1>{adding ? "Having a look" : history.length ? "The press is empty" : "Drop in a video"}</h1>
      <p>
        {phone ? "Pick a video. " : "Drop a video or a folder anywhere on this window. "}
        VidSize looks at it first and tells you how small it can go.
      </p>
      <div className="acts">
        <button type="button" className="pill" onClick={() => void pickVideos()}>
          <Icon name="plus" />
          Add videos
        </button>
        {!phone && (
          <button type="button" className="pill line" onClick={() => void pickFolder()}>
            <Icon name="folder" />
            Add a folder
          </button>
        )}
      </div>
    </div>
  );
}

const Big = ({ size }: { size: number }) => {
  const [number, unit] = bytes(size).split(" ");
  return (
    <>
      {number}
      <small>{unit}</small>
    </>
  );
};

function Say(props: { job: Job; plan: Plan; onCompare: () => void; onDelete: () => void; onOptions: () => void }) {
  const { job, plan } = props;
  const { caps, ready, held, settings, press, togglePause, stop, reset, remove, showFile, fix } = usePress();
  const phone = caps.platform === "android";
  const warned = plan.guard !== "safe";
  const missing = ready && plan.encoder === null;

  let number: ReactNode;
  let sum: string;
  let title: string;
  let why: string[];
  let bad = false;
  let mark: "check" | "warn" | null = "check";
  let offer: ReactNode = null;
  let acts: ReactNode;

  if (isBusy(job)) {
    number = (
      <>
        {Math.floor(job.progress)}
        <small>%</small>
      </>
    );
    sum = progress(job, held);
    mark = null;
    title = `Pressing to about ${bytes(plan.output_bytes)}`;
    why = [
      held && job.state === "queued" ? "Press Start all to carry on." : `The ${encoderPlace(plan.encoder)} is on it.`,
      !phone && settings.delete_original_after_verify
        ? "The original stays until the new file checks out."
        : "The original stays where it is.",
    ];
    acts = (
      <>
        {caps.can_pause && job.state !== "queued" && (
          <button type="button" className="pill main" onClick={() => void togglePause(job.id)}>
            <Icon name={job.state === "paused" ? "play" : "pause"} />
            {job.state === "paused" ? "Carry on" : "Pause"}
          </button>
        )}
        <button type="button" className="pill main line" onClick={() => void stop(job.id)}>
          Stop
        </button>
      </>
    );
  } else if (job.state === "success" && job.output) {
    const { size, path, encoder, note, deletedOriginal } = job.output;
    number = <Big size={size} />;
    sum = `${bytes(plan.source_bytes - size)} back, ${Math.round((1 - size / plan.source_bytes) * 100)}% smaller`;
    title = "Done";
    why = [
      `${path.split(/[/\\]/).pop()} is ${phone ? "in Movies/VidSize" : settings.output_dir ? "in your folder" : "next to the original"}.`,
      encoder !== plan.encoder && encoder ? `The ${encoderPlace(encoder)} did the work.` : "",
      deletedOriginal ? "The original was deleted." : "",
      note ?? "",
    ];
    if (!deletedOriginal) offer = <Offer onClick={props.onDelete}>Delete original</Offer>;
    acts = (
      <>
        <button type="button" className="pill main" onClick={() => void showFile(path)}>
          <Icon name="folder" />
          Show file
        </button>
        {!deletedOriginal && (
          <button type="button" className="pill main line again" onClick={() => reset(job.id)}>
            Press again
          </button>
        )}
      </>
    );
  } else if (job.state === "failed") {
    number = "Jammed";
    sum = "Nothing was saved";
    bad = true;
    mark = "warn";
    title = "This one did not work";
    why = [job.error ?? ""];
    acts = (
      <>
        <button type="button" className="pill main" onClick={() => reset(job.id)}>
          <Icon name="again" />
          Try again
        </button>
        <button type="button" className="pill main line" onClick={() => remove(job.id)}>
          Remove
        </button>
      </>
    );
  } else {
    const said = verdict(job.media, plan);
    number = <Big size={plan.output_bytes} />;
    sum =
      plan.reduction_pct >= 1
        ? `from ${bytes(plan.source_bytes)}, ${Math.round(plan.reduction_pct)}% smaller`
        : "No smaller than it is now";
    bad = warned || missing;
    mark = bad ? "warn" : "check";
    const noEngine = caps.encoders.length === 0;
    const codec = CODECS[job.options.codec].name;
    title = !missing
      ? said.title
      : noEngine
        ? "The video engine is missing"
        : `This ${phone ? "phone" : "computer"} cannot make ${codec}`;
    why = missing
      ? [noEngine ? "VidSize cannot press anything without it. Install the app again." : "Pick another codec in the options."]
      : [said.why, ...notes(plan, phone)];
    if (missing) offer = null;
    else if (plan.guard === "downscale") offer = <Offer onClick={() => fix(job.id)}>Make it 1080p</Offer>;
    else if (plan.guard === "tight") offer = <Offer onClick={() => fix(job.id)}>Go up to {bytes(plan.floor_bytes * 1.02)}</Offer>;
    else if (plan.guard === "leave") offer = <Offer onClick={() => remove(job.id)}>Take it out</Offer>;
    acts = (
      <button
        type="button"
        className={bad ? "pill main line" : "pill main"}
        disabled={!ready || missing}
        onClick={() => void press([job.id])}
      >
        {!ready ? "Warming up…" : bad ? "Press anyway" : "Press it"}
      </button>
    );
  }

  return (
    <div className="say">
      <div className="head">
        <h1 title={job.media.path}>{job.media.file_name}</h1>
        <p className="facts">
          {facts(job.media)}
          {!isBusy(job) && (
            <button type="button" className="link" onClick={() => remove(job.id)}>
              Remove
            </button>
          )}
        </p>
      </div>
      <div className="num">{number}</div>
      <p className="sum">{sum}</p>
      <div className={bad ? "guard stop" : "guard"} role={job.state === "failed" ? "alert" : undefined}>
        {mark && <Icon name={mark} size={24} />}
        <div>
          <b>{title}</b>
          <p>{why.filter(Boolean).join(" ")}</p>
          {offer}
        </div>
      </div>
      <div className="acts">
        {acts}
        {(job.state === "ready" || (job.state === "success" && !job.output?.deletedOriginal)) && (
          <button type="button" className="pill line cmpb" disabled={!ready || missing} onClick={props.onCompare}>
            Compare
          </button>
        )}
        <button type="button" className="pill optbtn" aria-label="Codec, sound and trim" onClick={props.onOptions}>
          <Icon name="sliders" />
        </button>
      </div>
    </div>
  );
}

/** The last question before only the new copy is left. */
function KeepOne({ job, plan, onClose }: { job: Job; plan: Plan; onClose: () => void }) {
  const { showFile, deleteOriginal } = usePress();
  const [busy, setBusy] = useState(false);
  const output = job.output as NonNullable<Job["output"]>;
  const lost = [
    plan.is_trimmed && "the parts you trimmed off",
    job.media.has_audio && job.options.audio_mode === "mute" && "the sound",
    plan.notes.includes("extra_audio_dropped") && "the extra sound tracks",
    plan.notes.includes("subtitles_dropped") && "the subtitles",
    plan.notes.includes("hdr_to_sdr") && "the HDR colours",
  ].filter(Boolean);
  const remove = async () => {
    setBusy(true);
    await deleteOriginal(job.id);
    onClose();
  };
  return (
    <Dialog label="Delete the original" className="lookbox keepone" onClose={() => !busy && onClose()}>
      <div className="lookin">
        <h2>Keep only the new copy?</h2>
        <p>
          {job.media.file_name} ({bytes(job.media.size_bytes)}) will be deleted for good. The new copy (
          {bytes(output.size)}) stays. Watch it first if you have not.
        </p>
        {lost.length > 0 && (
          <p>
            <b>The new copy does not have {lost.join(", ")}.</b> Those go with the original.
          </p>
        )}
        <div className="acts">
          <button type="button" className="pill line" disabled={busy} onClick={() => void showFile(output.path)}>
            Watch the copy
          </button>
          <button type="button" className="pill line" disabled={busy} onClick={onClose}>
            Keep both
          </button>
          <button type="button" className="pill red" disabled={busy} onClick={() => void remove()}>
            Delete original
          </button>
        </div>
      </div>
    </Dialog>
  );
}

const Offer = ({ onClick, children }: { onClick: () => void; children: ReactNode }) => (
  <button type="button" onClick={onClick}>
    {children}
  </button>
);

function progress(job: Job, held: boolean): string {
  if (job.state === "paused" || (held && job.state === "queued")) return "Paused";
  if (job.state === "queued") return "Waiting for its turn";
  if (job.eta === null) return "Starting";
  return `${time(job.eta)} left${(job.speed ?? 0) >= 0.1 ? `, ${job.speed?.toFixed(1)}× speed` : ""}`;
}

/** What the scene needs to know about a job. */
function pressed(job: Job, plan: Plan): Pressed {
  const share = (job.output?.size ?? plan.output_bytes) / Math.max(1, plan.source_bytes);
  return {
    id: job.id,
    poster: job.poster,
    state: isBusy(job) ? "working" : job.state === "success" ? "done" : job.state === "failed" ? "failed" : "ready",
    share,
    progress: job.progress / 100,
    limit: plan.guard === "leave" ? null : plan.floor_bytes / Math.max(1, plan.source_bytes),
    quality: plan.guard === "safe" ? 1 : plan.quality,
  };
}

/** The 3D press fills the window behind everything; `well` marks where it stands. */
function Stage({ job, plan, children }: { job: Job | null; plan: Plan | null; children: ReactNode }) {
  const back = useRef<HTMLDivElement>(null);
  const well = useRef<HTMLDivElement>(null);
  const rule = useRef<HTMLDivElement>(null);
  const grab = useRef<HTMLButtonElement>(null);
  const scene = useRef<Scene | null>(null);
  const drag = useRef<{ y: number; share: number; travel: number } | null>(null);
  const phone = useMedia(PHONE);
  const idle = job?.state === "ready";

  // The words beside the press follow the camera, so they are placed after each drawing.
  const label = useRef(() => {});
  label.current = () => {
    const s = scene.current;
    if (!s || !well.current) return;
    const box = well.current.getBoundingClientRect();
    let last = -Infinity;
    const words = [...(rule.current?.children ?? [])] as HTMLElement[];
    for (const el of words.sort((a, b) => Number(b.dataset.share) - Number(a.dataset.share))) {
      const { x, y } = s.ruler(Number(el.dataset.share));
      last = Math.max(y, last + 27);
      el.style.transform = `translate(${x - box.left}px, ${last - box.top}px)`;
    }
    if (grab.current) {
      const { x, y } = s.handle();
      grab.current.style.transform = `translate(${x - box.left}px, ${y - box.top}px)`;
    }
  };

  useEffect(() => {
    const made = createScene(back.current as HTMLDivElement, () => label.current());
    scene.current = made;
    return () => {
      scene.current = null;
      made.dispose();
    };
  }, []);
  useLayoutEffect(() => {
    const el = well.current as HTMLDivElement;
    const place = () => scene.current?.place(el.getBoundingClientRect(), phone);
    // Growing text moves the well without resizing it, so check after every change too.
    place();
    const watcher = new ResizeObserver(place);
    watcher.observe(el);
    addEventListener("resize", place);
    return () => {
      watcher.disconnect();
      removeEventListener("resize", place);
    };
  });
  useEffect(() => scene.current?.show(job && plan && pressed(job, plan)));

  const down = (e: PointerEvent<HTMLElement>) => {
    const s = scene.current;
    if (!s || !idle || !plan || (e.currentTarget === back.current && !s.hit(e.clientX, e.clientY))) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { y: e.clientY, share: plan.output_bytes / plan.source_bytes, travel: s.travel() };
    s.dragging = true;
  };
  const move = (e: PointerEvent<HTMLElement>) => {
    const s = scene.current;
    if (s && e.currentTarget === back.current) {
      back.current.style.cursor = idle && s.hit(e.clientX, e.clientY) ? "ns-resize" : "";
    }
    if (!drag.current || !job) return;
    usePress.getState().dragTo(job.id, drag.current.share - (e.clientY - drag.current.y) / drag.current.travel);
  };
  const up = () => {
    drag.current = null;
    if (scene.current) scene.current.dragging = false;
  };
  const key = (e: KeyboardEvent) => {
    const step = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1 }[e.key];
    if (!step || !job || !plan) return;
    e.preventDefault();
    const size = plan.output_bytes + step * plan.source_bytes * 0.02;
    usePress.getState().setSize(job.id, Math.max(plan.source_bytes * 0.012, Math.min(plan.source_bytes * 0.98, size)), 0.004);
  };
  const pointers = { onPointerDown: down, onPointerMove: move, onPointerUp: up, onPointerCancel: up };

  return (
    <>
      <div id="scene" ref={back} {...pointers} />
      <main className="press">
        {children}
        <div id="well" className={job ? undefined : "bare"} ref={well}>
          {job && plan && idle && (
            <>
              <div className="rule" ref={rule}>
                <span className="orig" data-share={1}>
                  Original
                </span>
                {(["large", "medium", "small"] as const).map((p) => (
                  <button
                    key={p}
                    type="button"
                    data-share={plan[`${p}_bytes`] / plan.source_bytes}
                    aria-pressed={job.options.profile === p}
                    onClick={() => usePress.getState().setOptions(job.id, { profile: p, custom_target_mb: null })}
                  >
                    {PROFILES[p].name}
                    <span>{bytes(plan[`${p}_bytes`])}</span>
                  </button>
                ))}
                {plan.guard !== "leave" && (
                  <span className="stop" data-share={plan.floor_bytes / plan.source_bytes}>
                    Safe limit
                  </span>
                )}
              </div>
              <button
                type="button"
                id="grab"
                ref={grab}
                role="slider"
                aria-label="Size after pressing"
                aria-orientation="vertical"
                aria-valuemin={0}
                aria-valuemax={Math.round(plan.source_bytes / MB)}
                aria-valuenow={Math.round(plan.output_bytes / MB)}
                aria-valuetext={bytes(plan.output_bytes)}
                onKeyDown={key}
                {...pointers}
              >
                <svg width="16" height="22" viewBox="0 0 16 22" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M3 7l5-5 5 5M3 15l5 5 5-5" />
                </svg>
                Drag
              </button>
            </>
          )}
        </div>
      </main>
    </>
  );
}
