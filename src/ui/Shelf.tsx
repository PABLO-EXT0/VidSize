import { useEffect, useRef, useState } from "react";
import { api } from "../lib/api";
import { bytes, day, ends } from "../lib/format";
import { POSTER_AT, usePress } from "../store/press";
import type { HistoryRecord } from "../types/vidsize";
import { Icon } from "./parts";
import { CODECS, PROFILES } from "./words";

export function Shelf() {
  const { history, stats, clearHistory } = usePress();
  const [search, setSearch] = useState("");
  if (!history.length) {
    return (
      <main className="page">
        <div>
          <h1>Nothing pressed yet</h1>
          <p className="lead">Finished videos stand here, each inside an outline of its old size.</p>
        </div>
      </main>
    );
  }
  const biggest = Math.max(1, ...history.map((h) => h.original_size_bytes));
  const found = history.filter((h) => h.file_name.toLowerCase().includes(search.trim().toLowerCase()));
  return (
    <main className="page">
      <div>
        <h1>{bytes(stats.total_saved_bytes)} back</h1>
        <p className="lead">
          {stats.jobs_completed} {stats.jobs_completed === 1 ? "video" : "videos"},{" "}
          {Math.round(stats.avg_reduction_pct)}% smaller on average. The dashed outline is how big each one used to be.
        </p>
        <div className="shelfbar">
          <label className="find">
            <Icon name="search" />
            <span className="sr">Search finished videos</span>
            <input
              type="search"
              placeholder="Search finished videos"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </label>
          <button type="button" className="quiet" onClick={() => void clearHistory()}>
            Clear history
          </button>
        </div>
        <div className="shelf">
          {found.length ? (
            found.map((h) => <Book key={h.id} record={h} scale={h.original_size_bytes / biggest} />)
          ) : (
            <p className="none">No finished video has that name.</p>
          )}
        </div>
      </div>
    </main>
  );
}

function Book({ record: h, scale }: { record: HistoryRecord; scale: number }) {
  const { showFile } = usePress.getState();
  const ref = useRef<HTMLDivElement>(null);
  const picture = usePicture(h, ref);
  const share = Math.min(1, h.compressed_size_bytes / Math.max(1, h.original_size_bytes));
  return (
    <div
      ref={ref}
      className={scale < 0.25 ? "book low" : "book"}
      style={{ "--f": Math.max(0.05, scale), "--t": share }}
    >
      <div className="ghost">
        <b>-{Math.round(h.reduction_pct)}%</b>
        {picture ? <img alt="" src={picture} /> : <span className="blank" />}
      </div>
      <div className="cap">
        <b title={h.file_name}>
          {ends(h.file_name).map((part, i) => (
            <span key={i}>{part}</span>
          ))}
        </b>
        {bytes(h.original_size_bytes)} → {bytes(h.compressed_size_bytes)}
        <br />
        {PROFILES[h.profile].name}, {CODECS[h.codec].name}
        <br />
        {day(h.completed_at)}
        <br />
        <button type="button" onClick={() => void showFile(h.output_path)}>
          Show file
        </button>
      </div>
    </div>
  );
}

const pictures = new Map<string, Promise<string | null>>();
/** Read from the finished file, once it scrolls into view. The file may be long gone. */
function usePicture(h: HistoryRecord, ref: React.RefObject<HTMLDivElement | null>): string | null {
  const [picture, setPicture] = useState<string | null>(null);
  useEffect(() => {
    if (!ref.current) return;
    const watcher = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      watcher.disconnect();
      let loading = pictures.get(h.id);
      if (!loading) {
        loading = (async () => {
          const a = await api();
          const [{ media }] = await a.probe([h.output_path]);
          return media && (await a.frames(media, [media.duration_sec * POSTER_AT], 240))[0];
        })().catch(() => null);
        pictures.set(h.id, loading);
      }
      void loading.then(setPicture);
    });
    watcher.observe(ref.current);
    return () => watcher.disconnect();
  }, [h.id, h.output_path, ref]);
  return picture;
}
