import { useEffect, useRef, useState } from "react";
import { bytes, ends, facts, time } from "../lib/format";
import { MB } from "../lib/plan";
import { isBusy, isReady, moveTarget, usePress } from "../store/press";
import { sound } from "../tide/sound";
import { tank } from "../tide/tank";
import { Choices, type Open } from "./Choices";
import { Compare } from "./Compare";
import { Big, Dialog, PHONE, useMedia, Word } from "./parts";
import { Queue } from "./Queue";
import { Send } from "./Send";
import { Trim } from "./Trim";
import { kept, speech, stays, type MarkId, type View } from "./view";
import { CODECS } from "./words";

const NAMES: Record<MarkId, string> = {
  original: "Original",
  large: "Large",
  medium: "Medium",
  small: "Small",
  limit: "Safe limit",
};
const SOUNDS = { keep: "keep the sound", compress: "make the sound smaller", mute: "drop the sound" };

/** The main screen: the words on the glass of the tank. */
export function Tide({ v }: { v: View | null }) {
  const { view, version, adding } = usePress();
  const [comparing, setComparing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [sending, setSending] = useState(false);
  const [trimming, setTrimming] = useState(false);
  const [open, setOpen] = useState<Open | null>(null);

  // What was open belonged to that video in that state.
  const stage = `${v?.id} ${v?.phase} ${view}`;
  const [last, setLast] = useState(stage);
  if (last !== stage) {
    setLast(stage);
    setOpen(null);
    setTrimming(false);
    if (!v || view !== "press") setComparing(false);
  }
  useEffect(() => {
    tank.onNumber = () => setOpen("size");
  }, []);

  const classes = [comparing && "comparing", trimming && "trimming", v ? v.phase : "none"].filter(Boolean).join(" ");
  return (
    <>
      <div
        id="glass"
        ref={tank.part("glass")}
        className={view === "press" && !comparing ? undefined : "away"}
        onPointerDown={(e) => tank.down(e)}
        onPointerMove={(e) => tank.move(e)}
        onPointerUp={(e) => tank.up(e)}
        onPointerCancel={(e) => tank.up(e)}
      />
      <main id="press" className={classes} inert={view !== "press" || comparing}>
        {v ? (
          <>
            <Slider v={v} />
            <About v={v} />
            <Marks v={v} />
            <p id="back" ref={tank.part("back")} />
            <p id="less" ref={tank.part("less")}>
              {isBusy(v.job)
                ? `of ${bytes(v.original)}`
                : v.percent > 0
                  ? `${v.percent}% smaller`
                  : "No smaller than it is now"}
            </p>
            <p id="hint" ref={tank.part("hint")} aria-hidden="true">
              <svg viewBox="0 0 24 40">
                <path className="u" d="m5 14 7-7 7 7" />
                <path className="d" d="m5 26 7 7 7-7" />
              </svg>
              Pull the water up or down
            </p>
            <section id="deep" ref={tank.part("deep")} aria-label="This video">
              <Say v={v} onCompare={() => setComparing(true)} />
              <div id="row" ref={tank.part("row")}>
                {v.phase === "ready" ? (
                  <Wish v={v} open={open} setOpen={setOpen} onTrim={() => setTrimming(true)} />
                ) : isBusy(v.job) ? (
                  <Going v={v} />
                ) : (
                  v.phase === "done" && (
                    <Did
                      v={v}
                      onCompare={() => setComparing(true)}
                      onDelete={() => setDeleting(true)}
                      onSend={() => setSending(true)}
                    />
                  )
                )}
              </div>
              {trimming && <Trim job={v.job} onClose={() => setTrimming(false)} />}
              <Queue />
              <Actions v={v} />
            </section>
          </>
        ) : (
          version && <Empty adding={adding > 0} />
        )}
      </main>
      {comparing && v && <Compare v={v} onClose={() => setComparing(false)} />}
      {deleting && v?.job.output && <KeepOne v={v} onClose={() => setDeleting(false)} />}
      {sending && v?.job.output && <SendDone v={v} onClose={() => setSending(false)} />}
    </>
  );
}

function Empty({ adding }: { adding: boolean }) {
  const { caps, history, pickVideos, pickFolder } = usePress();
  // The platform arrives with the encoder tests, which this screen does not wait for.
  const phone = caps.platform ? caps.platform === "android" : /Android/.test(navigator.userAgent);
  return (
    <section id="empty" className="up">
      <h1>{adding ? "Having a look" : history.length ? "The tank is empty" : "Drop in a video"}</h1>
      <p>
        {phone ? "Pick a video. " : "Drop a video or a folder anywhere in this window. "}
        VidSize looks at it first and tells you how small it can go.
      </p>
      <div className="acts">
        <Big onClick={() => void pickVideos()}>Add videos</Big>
        {!phone && <Word onClick={() => void pickFolder()}>Add a folder</Word>}
      </div>
    </section>
  );
}

/** The number itself is painted in the water. This is what a keyboard and a screen reader hold. */
const Slider = ({ v }: { v: View }) => (
  <div
    id="level"
    ref={tank.part("level")}
    role="slider"
    tabIndex={v.phase === "ready" ? 0 : -1}
    aria-label="New size"
    aria-orientation="vertical"
    aria-valuemin={0}
    aria-valuemax={Math.round(v.original / MB)}
    aria-valuenow={Math.round(v.now / MB)}
    aria-valuetext={`${bytes(v.now)}, ${v.percent}% smaller`}
    aria-disabled={v.phase !== "ready"}
    onKeyDown={(e) => tank.key(e)}
  />
);

function About({ v }: { v: View }) {
  const { media } = v.job;
  const [start, end] = ends(media.file_name);
  return (
    <div id="about" ref={tank.part("about")}>
      <h1 title={media.path}>
        <span>{start}</span>
        <span>{end}</span>
      </h1>
      <p>
        <span>{facts(media)}</span>
        {!isBusy(v.job) && (
          <Word disabled={v.job.moving} onClick={() => usePress.getState().remove(v.id)}>
            Remove
          </Word>
        )}
        {/* A video that is best left alone has this beside "Take it out" instead. */}
        {!(v.phase === "ready" && v.plan.guard === "leave") && <MoveTo v={v} />}
      </p>
    </div>
  );
}

/** Sends the video, as it is, to the folder shrunk ones go to. */
function MoveTo({ v }: { v: View }) {
  const folder = usePress((s) => moveTarget(v.job, s.settings, s.caps));
  if (!folder) return null;
  const name = folder.length > 24 ? `${folder.slice(0, 23)}…` : folder;
  return (
    <Word className="move" disabled={v.job.moving} onClick={() => void usePress.getState().moveToOutput(v.id)}>
      {v.job.moving ? `Moving to ${name}…` : `Move to ${name}`}
    </Word>
  );
}

function Marks({ v }: { v: View }) {
  const narrow = useMedia("(max-width: 899px)");
  const list = [
    { id: "original" as const, bytes: v.original, on: undefined },
    ...v.marks,
    { id: "limit" as const, bytes: v.plan.floor_bytes, on: undefined },
  ];
  return (
    <div id="marks" role="group" aria-label="Sizes on the glass">
      <i id="ticks" ref={tank.part("ticks")} />
      <svg id="leads" aria-hidden="true">
        {list.map(({ id }) => (
          <path key={id} ref={tank.part(`lead ${id}`)} />
        ))}
      </svg>
      {list.map(({ id, bytes: size, on }) => (
        <button
          key={id}
          ref={tank.part(`mark ${id}`)}
          type="button"
          className="mark"
          aria-label={`${NAMES[id]}, ${bytes(size)}`}
          aria-pressed={on}
          disabled={v.phase !== "ready"}
          onClick={() => tank.goTo(id)}
        >
          <b>
            {id === "limit" && <i />}
            {id === "limit" && narrow ? "Safe to" : NAMES[id]}
          </b>
          {id === "original" ? <span ref={tank.part("whole")} /> : <span>{bytes(size)}</span>}
        </button>
      ))}
    </div>
  );
}

function Say({ v, onCompare }: { v: View; onCompare: () => void }) {
  const ready = usePress((s) => s.ready);
  const { title, why, bad, told } = speech(v);
  const fix = v.phase === "ready" ? v.say.fix : null;
  return (
    <div
      id="say"
      ref={tank.part("say")}
      className={`${bad ? "bad" : ""} ${told ? "told" : ""}`}
      role={v.phase === "failed" ? "alert" : undefined}
    >
      <b role="status">{title}</b>
      {fix && (
        <button
          type="button"
          className="fix"
          disabled={v.job.moving}
          onClick={() => {
            sound.wake();
            sound.mark(1);
            tank.touch();
            fix.run();
          }}
        >
          {fix.label}
        </button>
      )}
      {v.phase === "ready" && v.plan.guard === "leave" && <MoveTo v={v} />}
      {v.phase === "ready" && (
        <Word disabled={!ready || !v.canStart} onClick={onCompare}>
          Compare
        </Word>
      )}
      <p>{why}</p>
    </div>
  );
}

/** Every option in one sentence. The underlined words open. */
function Wish(props: { v: View; open: Open | null; setOpen: (open: Open | null) => void; onTrim: () => void }) {
  const { v, open, setOpen } = props;
  const { media, options } = v.job;
  const usual = usePress((s) => s.settings.default_codec);
  const anchors = useRef<Partial<Record<Open, HTMLElement | null>>>({});
  const word = (name: Open, text: string, disabled = false) => (
    <button
      ref={(el) => {
        anchors.current[name] = el;
      }}
      type="button"
      className="word"
      aria-haspopup="dialog"
      aria-expanded={open === name}
      disabled={disabled}
      onClick={() => {
        sound.wake();
        sound.click();
        setOpen(open === name ? null : name);
      }}
    >
      {text}
    </button>
  );
  const close = () => {
    if (open) anchors.current[open]?.focus({ preventScroll: true });
    setOpen(null);
  };
  return (
    <>
      <p id="wish">
        Make it {word("size", bytes(v.target))} in {word("codec", CODECS[options.codec].name)},{" "}
        <span>{word("sound", media.has_audio
            ? // Sound that is light already is copied, and the sentence says so.
              SOUNDS[options.audio_mode === "compress" && v.plan.audio_bps >= (media.audio_bitrate_bps ?? 0) ? "keep" : options.audio_mode]
            : "no sound in it", !media.has_audio)},</span>{" "}
        <span>
          <Word disabled={media.duration_sec < 1.5} onClick={props.onTrim}>
            {kept(v)}
          </Word>
          {v.plan.can_downscale && ","}
        </span>
        {v.plan.can_downscale && <> {word("picture", options.downscale_1080 ? "down to 1080p" : `stay ${stays(v)}`)}</>}
        .
        {options.codec !== usual && (
          <>
            {" "}
            <span>
              Only this video.{" "}
              <Word
                disabled={v.job.moving}
                onClick={() => usePress.getState().setOptions(v.id, { codec: usual })}
              >
                Back to {CODECS[usual].name}
              </Word>
            </span>
          </>
        )}
      </p>
      {open && anchors.current[open] && (
        <Choices key={open} v={v} open={open} anchor={anchors.current[open]} onClose={close} />
      )}
    </>
  );
}

function Going({ v }: { v: View }) {
  const { job, plan } = v;
  if (v.phase === "waiting") {
    return (
      <p id="going">
        {CODECS[job.options.codec].name}, down to about {bytes(plan.output_bytes)}.
      </p>
    );
  }
  const speed = job.speed ?? 0;
  return (
    <p id="going">
      <b>{Math.floor(job.progress)}%</b> done
      {v.phase === "working" && job.eta !== null && (
        <>
          , <b>{time(job.eta)}</b> left
        </>
      )}
      {v.phase === "working" && speed >= 0.1 && (
        <>
          , <b>{speed.toFixed(1)}×</b> speed
        </>
      )}
      .
    </p>
  );
}

function Did(props: { v: View; onCompare: () => void; onDelete: () => void; onSend: () => void }) {
  const { v, onCompare, onDelete } = props;
  const send = <Word onClick={props.onSend}>Send to</Word>;
  if (v.job.output?.deletedOriginal) return <p id="did">The original is deleted. {send}</p>;
  return (
    <p id="did">
      {send}
      <Word onClick={onCompare}>Compare</Word>
      <Word onClick={() => usePress.getState().reset(v.id)}>Go again</Word>
      <Word onClick={onDelete}>Delete the original</Word>
    </p>
  );
}

type Act = [name: string, run: () => void];

function Actions({ v }: { v: View }) {
  const { jobs, caps, ready, held, press, startAll, carryOn, pauseAll, togglePause, stop, remove, showFile } =
    usePress();
  const small = useMedia(PHONE);
  const waiting = ready ? jobs.filter((j) => isReady(j, caps)).length : 0;
  const busy = jobs.filter(isBusy);
  const stopped = busy.length > 0 && busy.every((j) => j.state === "paused" || (held && j.state === "queued"));
  const { id } = v;

  const fine = v.phase === "ready" && v.say.ok;
  const all: Act | null =
    waiting > 1 || (waiting === 1 && !fine)
      ? [waiting > 1 ? `Shrink all ${waiting}` : "Shrink the other one", () => void startAll()]
      : null;
  const goOn: Act = ["Carry on", () => void (held ? carryOn() : togglePause(id))];
  const hold: Act | null =
    busy.length > 1
      ? stopped
        ? ["Carry on with all", () => void carryOn()]
        : ["Pause all", () => void pauseAll()]
      : null;
  const halt: Act = ["Stop", () => void stop(id)];

  let big: Act | null;
  let rest: (Act | null)[];
  switch (v.phase) {
    case "ready":
      big = [!ready ? "Warming up" : v.say.ok ? "Shrink it" : "Shrink it anyway", () => void press([id])];
      rest = [
        all,
        busy.length === 1 && stopped
          ? ["Carry on with the other", () => void carryOn()]
          : busy.length === 1
            ? ["Pause the other one", () => void pauseAll()]
            : hold,
      ];
      break;
    case "waiting":
      big = v.held ? ["Carry on", () => void carryOn()] : halt;
      rest = [v.held ? halt : hold, all];
      break;
    case "working":
      // A phone cannot pause one video part way, only hold the whole line.
      big = caps.can_pause ? ["Pause", () => void togglePause(id)] : halt;
      rest = [caps.can_pause ? halt : ["Pause all", () => void pauseAll()], (caps.can_pause && hold) || all];
      break;
    case "paused":
      big = goOn;
      rest = [halt, stopped && !held ? hold : null];
      break;
    case "done":
      big = [caps.platform === "android" ? "Watch it" : "Show file", () => void showFile(v.job.output?.path ?? "")];
      rest = [all, hold];
      break;
    case "failed":
      big = ["Try again", () => void press([id])];
      rest = [["Remove", () => remove(id)], all];
  }
  const shown = rest.filter((act) => act !== null).slice(0, small ? 1 : 2);
  const off = v.job.moving || (v.phase === "ready" && (!ready || !v.canStart));
  return (
    <div id="do">
      <Big
        disabled={off}
        onClick={() => {
          sound.wake();
          big[1]();
        }}
      >
        {big[0]}
      </Big>
      <div id="also">
        {shown.map(([name, run]) => (
          <Word key={name} onClick={run}>
            {name}
          </Word>
        ))}
      </div>
    </div>
  );
}

/** This finished video, or all the finished ones on the list. */
function SendDone({ v, onClose }: { v: View; onClose: () => void }) {
  const jobs = usePress((s) => s.jobs);
  const done = jobs.flatMap((j) => (j.state === "success" && j.output ? [j.output.path] : []));
  const one = { name: "This video", paths: [v.job.output?.path ?? ""] };
  const all = { name: `All ${done.length} finished`, paths: done };
  return <Send choices={done.length > 1 ? [one, all] : [one]} onClose={onClose} />;
}

/** The last question before only the new copy is left. */
function KeepOne({ v, onClose }: { v: View; onClose: () => void }) {
  const { showFile, deleteOriginal } = usePress();
  const [busy, setBusy] = useState(false);
  const { job, plan } = v;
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
    <Dialog label="Delete the original" onClose={() => !busy && onClose()}>
      <h2>Keep only the new copy?</h2>
      <p>
        {job.media.file_name} ({bytes(job.media.size_bytes)}) will be deleted for good. The new copy ({bytes(v.target)})
        stays. Watch it first if you have not.
      </p>
      {lost.length > 0 && (
        <p>
          <b>The new copy does not have {lost.join(", ")}.</b> Those go with the original.
        </p>
      )}
      <div className="acts">
        <button type="button" className="fix" disabled={busy} onClick={() => void remove()}>
          Delete the original
        </button>
        <Word disabled={busy} onClick={onClose}>
          Keep both
        </Word>
        <Word disabled={busy} onClick={() => void showFile(job.output?.path ?? "")}>
          Watch the copy
        </Word>
      </div>
    </Dialog>
  );
}
