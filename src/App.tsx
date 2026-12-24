import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { usePress, type View as Screen } from "./store/press";
import { sound } from "./tide/sound";
import { tank } from "./tide/tank";
import { Icon } from "./ui/parts";
import { Settings } from "./ui/Settings";
import { Shelf } from "./ui/Shelf";
import { Tide } from "./ui/Tide";
import { viewOf } from "./ui/view";
import { Working } from "./ui/Working";

export default function App() {
  const { jobs, selected, caps, held, view, toast, dragging, dropX } = usePress();
  const job = jobs.find((j) => j.id === selected);
  const now = job ? viewOf(job, caps, held) : null;
  const host = useRef<HTMLDivElement>(null);

  // The tank lies behind every screen and goes on moving.
  useLayoutEffect(() => tank.mount(host.current as HTMLDivElement), []);
  useLayoutEffect(() => tank.update(now, view));
  useEffect(() => tank.hover(dragging, dropX), [dragging, dropX]);
  useEffect(() => {
    const back = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented && !document.querySelector("dialog[open]"))
        usePress.getState().go("press");
    };
    addEventListener("keydown", back);
    return () => removeEventListener("keydown", back);
  }, []);

  const leaving = useLeaving(view);
  const page = (screen: Screen, off: boolean) =>
    screen !== "press" && (
      <main key={screen} className={off ? "screen off" : "screen"} inert={off}>
        {screen === "shelf" ? <Shelf /> : <Settings />}
      </main>
    );
  return (
    <div id="app" data-view={view} className={dragging ? "dropping" : undefined}>
      <div id="tank" ref={host} />
      <Header />
      <Tide v={now} />
      {leaving && page(leaving, true)}
      {page(view, false)}
      {view !== "press" && <Working />}
      <p id="dropword" aria-hidden="true">
        Let go to drop it in
      </p>
      <div role="status">
        {toast && (
          <div key={toast.id} className={toast.bad ? "toast bad" : "toast"}>
            {toast.text}
          </div>
        )}
      </div>
    </div>
  );
}

/** The screen that was just left, for as long as it takes to fade. */
function useLeaving(view: Screen): Screen | null {
  const [{ now, was }, set] = useState<{ now: Screen; was: Screen | null }>({ now: view, was: null });
  if (now !== view) set({ now: view, was: now });
  useEffect(() => {
    const timer = setTimeout(() => set((s) => (s.was ? { ...s, was: null } : s)), 220);
    return () => clearTimeout(timer);
  }, [view]);
  return now === view ? was : now;
}

function Header() {
  const { view, go, caps, adding, update, pickVideos, pickFolder } = usePress();
  const [loud, setLoud] = useState(sound.on);
  const news = update.info?.update_available;
  const tab = (to: Screen, name: string) => (
    <button
      type="button"
      className={to === "settings" && news ? "nav news" : "nav"}
      aria-current={view === to ? "page" : undefined}
      onClick={() => go(view === to ? "press" : to)}
    >
      {name}
      {to === "settings" && news && <span className="sr">, update ready</span>}
    </button>
  );
  return (
    <header id="top">
      <div id="lead">
        <span id="logo" aria-hidden={view !== "press"}>
          VidSize
        </span>
        <button id="home" className="nav" type="button" onClick={() => go("press")}>
          <Icon name="back" />
          Videos
        </button>
      </div>
      <nav aria-label="Main">
        {tab("shelf", "Shelf")}
        {tab("settings", "Settings")}
        <button
          type="button"
          className="nav icon"
          aria-label="Sound"
          aria-pressed={loud}
          title={loud ? "Sound is on" : "Sound is off"}
          onClick={() => setLoud(sound.toggle())}
        >
          <Icon name={loud ? "loud" : "quiet"} />
        </button>
        {caps.platform !== "android" && (
          <button
            type="button"
            className="nav icon folder"
            aria-label="Add a folder"
            title="Add a folder"
            onClick={() => void pickFolder()}
          >
            <Icon name="folder" />
          </button>
        )}
        <button type="button" className="nav add" onClick={() => void pickVideos()}>
          <Icon name="plus" />
          <span>{adding > 0 ? "Reading" : "Add videos"}</span>
        </button>
      </nav>
    </header>
  );
}
