import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useBack } from "./lib/back";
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

  usePagesBack(view);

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

/** Back returns to the page you were on before, and from the first one to the videos. */
function usePagesBack(view: Screen): void {
  // The pages passed through since the videos, the one showing last.
  const [trail, set] = useState<Screen[]>([]);
  const seen = trail.indexOf(view);
  if (view === "press" ? trail.length > 0 : seen !== trail.length - 1 || seen < 0) {
    set(view === "press" ? [] : seen < 0 ? [...trail, view] : trail.slice(0, seen + 1));
  }
  const back = () => usePress.getState().go(trail[trail.length - 2] ?? "press");
  // One for each of the two pages there are besides the videos.
  useBack(trail.length > 0, back);
  useBack(trail.length > 1, back);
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

/** Picks a folder the first time; after that it offers that one again, or another. */
function FolderButton() {
  const { settings, folderProblem, pickFolder, refreshFolder, forgetFolder } = usePress();
  const folder = settings.watch_folder;
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !box.current?.contains(e.target as Node)) setOpen(false);
    };
    addEventListener("pointerdown", away);
    addEventListener("keydown", away);
    return () => {
      removeEventListener("pointerdown", away);
      removeEventListener("keydown", away);
    };
  }, [open]);
  const choose = (act: () => Promise<void>) => () => {
    setOpen(false);
    void act();
  };
  const label = folder ? "Your folder" : "Add a folder";
  return (
    <div id="folder" ref={box}>
      <button
        type="button"
        className={folderProblem ? "nav icon folder news" : "nav icon folder"}
        aria-label={label}
        aria-expanded={folder ? open : undefined}
        title={folderProblem ?? label}
        onClick={() => (folder ? setOpen(!open) : void pickFolder())}
      >
        <Icon name="folder" />
      </button>
      {open && folder && (
        <div id="folder-menu">
          <p>{folderProblem ?? folder}</p>
          <button type="button" onClick={choose(() => refreshFolder(true))}>
            Refresh this folder
          </button>
          <button type="button" onClick={choose(pickFolder)}>
            Choose a new folder
          </button>
          <button type="button" onClick={choose(forgetFolder)}>
            Stop watching it
          </button>
        </div>
      )}
    </div>
  );
}

function Header() {
  const { view, go, caps, adding, update, pickVideos } = usePress();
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
          <FolderButton />
        )}
        <button type="button" className="nav add" onClick={() => void pickVideos()}>
          <Icon name="plus" />
          <span>{adding > 0 ? "Reading" : "Add videos"}</span>
        </button>
      </nav>
    </header>
  );
}
