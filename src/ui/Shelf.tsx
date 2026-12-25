import { useEffect, useRef, useState } from "react";
import { useBack } from "../lib/back";
import { bytes, day, ends } from "../lib/format";
import { MB } from "../lib/plan";
import { usePress } from "../store/press";
import { filmOfRecord } from "../tide/film";
import { Glass } from "../tide/glass";
import { sound } from "../tide/sound";
import { clamp, Spring } from "../tide/spring";
import type { HistoryRecord } from "../types/vidsize";
import { Dialog, Icon, PHONE, useMedia, useSeen, useTick, Word } from "./parts";
import { Send, type Choice } from "./Send";
import { CODECS } from "./words";

/** Every finished video is a glass, with a line where its water used to stand. */
export function Shelf() {
  const { history, stats, clearHistory } = usePress();
  const [search, setSearch] = useState("");
  const [clearing, setClearing] = useState(false);
  // null until "Choose several" is pressed.
  const [picked, setPicked] = useState<Set<string> | null>(null);
  const [sending, setSending] = useState<Choice | null>(null);
  useBack(picked !== null, () => setPicked(null));
  if (!history.length) {
    return (
      <div className="head up">
        <h1>The Shelf</h1>
        <p>Finished videos stand here, each with a line where the water used to be.</p>
      </div>
    );
  }
  const want = search.trim().toLowerCase();
  const found = history.filter((h) => h.file_name.toLowerCase().includes(want));
  const { jobs_completed: count, avg_reduction_pct: average } = stats;
  const chosen = history.filter((h) => picked?.has(h.id));
  const toggle = (id: string) =>
    setPicked((was) => {
      const next = new Set(was);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  return (
    <>
      <div className="head up">
        <Total bytesBack={stats.total_saved_bytes} />
        <p>
          {count} {count === 1 ? "video" : "videos"}, {Math.round(average)}% smaller on average. Together they were{" "}
          {bytes(stats.total_original_bytes)}, now they are {bytes(stats.total_compressed_bytes)}.
        </p>
      </div>
      <div className="tools up">
        <label className="find">
          <Icon name="search" />
          <span className="sr">Find a finished video</span>
          <input
            type="search"
            placeholder="Find a video"
            autoComplete="off"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
        {picked ? (
          <>
            <Word
              disabled={!chosen.length}
              onClick={() =>
                setSending({
                  name: chosen.length === 1 ? chosen[0].file_name : `${chosen.length} videos`,
                  paths: chosen.map((h) => h.output_path),
                })
              }
            >
              {chosen.length ? `Send ${chosen.length} to` : "Tap videos to send"}
            </Word>
            <Word onClick={() => setPicked(null)}>Done</Word>
          </>
        ) : (
          <>
            <Word onClick={() => setPicked(new Set())}>Choose several</Word>
            <Word onClick={() => setClearing(true)}>Clear history</Word>
          </>
        )}
      </div>
      <div id="cups">
        {found.map((h, i) => (
          <Stood
            key={h.id}
            record={h}
            order={i}
            picked={picked ? picked.has(h.id) : null}
            onPick={() => toggle(h.id)}
            onSend={() => setSending({ name: h.file_name, paths: [h.output_path] })}
          />
        ))}
        {!found.length && <p className="none">No finished video has that name.</p>}
      </div>
      {sending && (
        <Send
          choices={[sending]}
          onClose={() => {
            setSending(null);
            setPicked(null);
          }}
        />
      )}
      {clearing && (
        <Dialog label="Clear the history" onClose={() => setClearing(false)}>
          <h2>Clear the history?</h2>
          <p>The Shelf is emptied. The videos themselves are untouched.</p>
          <div className="acts">
            <button
              type="button"
              className="fix"
              onClick={() => {
                setClearing(false);
                sound.pour();
                void clearHistory();
              }}
            >
              Clear history
            </button>
            <Word onClick={() => setClearing(false)}>Keep it</Word>
          </div>
        </Dialog>
      )}
    </>
  );
}

/** Counts up when you arrive. */
function Total({ bytesBack }: { bytesBack: number }) {
  const text = useRef<HTMLSpanElement>(null);
  const count = useRef(new Spring(0, 34, 11));
  useTick((dt, _, still) => {
    const c = count.current;
    c.to = Math.max(0, bytesBack) / MB;
    if (still) c.jump(c.to);
    else c.step(dt);
    if (text.current) text.current.textContent = `${bytes(Math.max(0, c.x) * MB)} back`;
  });
  return (
    <h1 aria-label={`${bytes(bytesBack)} back`}>
      <span ref={text} aria-hidden="true" />
    </h1>
  );
}

const SMALL = [104, 122] as const;
const USUAL = [132, 154] as const;

function Stood({
  record: h,
  order,
  picked,
  onPick,
  onSend,
}: {
  record: HistoryRecord;
  order: number;
  /** null when nothing is being chosen. */
  picked: boolean | null;
  onPick: () => void;
  onSend: () => void;
}) {
  const card = useRef<HTMLElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const glass = useRef<Glass | null>(null);
  const at = useRef(Math.random() * 4);
  const top = useRef<number | null>(null);
  const seen = useSeen(card);
  const [wide, tall] = useMedia(PHONE) ? SMALL : USUAL;
  const share = clamp(h.compressed_size_bytes / Math.max(1, h.original_size_bytes), 0, 1);

  useEffect(() => {
    if (glass.current) glass.current.resize(wide, tall);
    else glass.current = new Glass(canvas.current as HTMLCanvasElement, wide, tall, 1);
  }, [wide, tall]);
  useEffect(() => {
    if (seen) filmOfRecord(h).wake();
  }, [seen, h]);
  useTick((dt, seconds, still) => {
    const g = glass.current;
    if (!g || !card.current) return;
    if (!seen) {
      top.current = null;
      return;
    }
    // Scrolling makes them all slosh.
    const y = card.current.getBoundingClientRect().top;
    if (top.current !== null && y !== top.current)
      g.poke(clamp((top.current - y) * 0.03, -1.6, 1.6) * (order % 2 ? 1 : -1));
    top.current = y;
    g.level.to = share;
    g.step(dt, seconds, { still });
    if (!still) at.current += dt;
    const film = filmOfRecord(h);
    g.draw({ film: film.blank ? null : film, at: at.current, old: true });
  });
  const [start, end] = ends(h.file_name);
  return (
    <article
      ref={card}
      className="stood up"
      style={{ "--i": Math.min(order, 9) + 2 }}
      onPointerMove={(e) => glass.current?.poke(e.movementX * 0.05)}
    >
      <canvas
        ref={canvas}
        aria-hidden="true"
        onPointerDown={() => {
          sound.wake();
          sound.tap(1 - share);
          glass.current?.poke(Math.random() < 0.5 ? 5 : -5);
        }}
      />
      <h2 title={h.file_name}>
        <span>{start}</span>
        <span>{end}</span>
      </h2>
      <p>
        {bytes(h.original_size_bytes)} to <b>{bytes(h.compressed_size_bytes)}</b>
      </p>
      <p>
        {Math.round(h.reduction_pct)}% smaller, {CODECS[h.codec].name}
      </p>
      <p>{day(h.completed_at)}</p>
      {picked === null ? (
        <div className="for">
          <Word
            label={`Show file, ${h.file_name}`}
            onClick={() => {
              sound.click();
              void usePress.getState().showFile(h.output_path);
            }}
          >
            Show file
          </Word>
          <Word label={`Send to, ${h.file_name}`} onClick={onSend}>
            Send to
          </Word>
        </div>
      ) : (
        <button type="button" className="word" aria-pressed={picked} aria-label={`Choose ${h.file_name}`} onClick={onPick}>
          {picked ? "Chosen ✓" : "Choose"}
        </button>
      )}
    </article>
  );
}
