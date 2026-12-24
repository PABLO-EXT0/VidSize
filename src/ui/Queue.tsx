import { useEffect, useRef } from "react";
import { usePress } from "../store/press";
import { filmOf } from "../tide/film";
import { Glass } from "../tide/glass";
import { sound } from "../tide/sound";
import { PHONE, useMedia, useSeen, useTick, Word } from "./parts";
import { cupWord, viewOf, type View } from "./view";

/** Every video is a small glass with its own water at its own level. */
export function Queue() {
  const { jobs, selected, caps, held, clearDone } = usePress();
  return (
    <div id="queue">
      <div id="glasses" role="group" aria-label="Your videos">
        {jobs.map((job) => (
          <Cup key={job.id} v={viewOf(job, caps, held)} chosen={job.id === selected} />
        ))}
      </div>
      {jobs.some((j) => j.state === "success") && (
        <Word
          className="clear"
          onClick={() => {
            sound.pour();
            clearDone();
          }}
        >
          Clear done
        </Word>
      )}
    </div>
  );
}

const SMALL = [40, 46] as const;
const USUAL = [46, 53] as const;

function Cup({ v, chosen }: { v: View; chosen: boolean }) {
  const cup = useRef<HTMLButtonElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const glass = useRef<Glass | null>(null);
  const at = useRef(0);
  const seen = useSeen(cup);
  const [w, h] = useMedia(PHONE) ? SMALL : USUAL;
  const film = filmOf(v.job.media);

  useEffect(() => {
    if (glass.current) glass.current.resize(w, h);
    else glass.current = new Glass(canvas.current as HTMLCanvasElement, w, h);
  }, [w, h]);
  useEffect(() => {
    if (seen) film.wake();
  }, [seen, film]);
  // Only when the choice moves: progress redraws the glasses all the time, and
  // scrolling on each of those would pull the row out from under a finger.
  useEffect(() => {
    if (chosen) cup.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [chosen]);
  // Every turn of events makes the water slosh.
  useEffect(() => glass.current?.poke(Math.random() < 0.5 ? 5 : -5), [v.phase]);

  const asleep = v.phase === "paused" || v.held;
  const failed = v.phase === "failed";
  useTick((dt, seconds, still) => {
    const g = glass.current;
    if (!g || !seen) return;
    g.level.to = failed ? 0.1 : v.shareNow;
    g.murk.to = failed ? 1 : 0;
    g.lit.to = chosen ? 1 : 0;
    g.step(dt, seconds, { still, busy: v.phase === "working", asleep });
    if (!asleep && !still) at.current += dt;
    const settled = v.phase === "ready" || v.phase === "done";
    g.draw({ film, at: at.current, broken: !failed && v.quality < 1 && (settled || v.shareNow < (v.limit ?? 1)) });
  });
  const word = cupWord(v);
  return (
    <button
      ref={cup}
      type="button"
      className={failed || (v.phase === "ready" && !v.say.ok) ? "cup bad" : "cup"}
      aria-pressed={chosen}
      aria-label={`${v.job.media.file_name}, ${word}`}
      title={v.job.media.file_name}
      onPointerMove={(e) => glass.current?.poke(e.movementX * 0.09)}
      onClick={() => {
        sound.wake();
        if (chosen) sound.tap(0.3);
        else usePress.getState().select(v.id);
        glass.current?.poke(chosen ? -5 : 4);
      }}
    >
      <canvas ref={canvas} aria-hidden="true" />
      <span>{word}</span>
    </button>
  );
}
