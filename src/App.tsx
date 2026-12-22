import { usePress, type View } from "./store/press";
import { Icon } from "./ui/parts";
import { Press } from "./ui/Press";
import { Settings } from "./ui/Settings";
import { Shelf } from "./ui/Shelf";
import { Working } from "./ui/Working";

const VIEWS: Record<View, string> = { press: "Press", shelf: "Shelf", settings: "Settings" };

export default function App() {
  const { view, go, toast, adding, dragging, update, caps, pickVideos, pickFolder } = usePress();
  const tabs = (Object.keys(VIEWS) as View[]).map((v) => (
    <button
      key={v}
      type="button"
      className={v === "settings" && update.info?.update_available ? "tab news" : "tab"}
      aria-current={v === view ? "page" : undefined}
      onClick={() => go(v)}
    >
      {VIEWS[v]}
      {v === "settings" && update.info?.update_available && <span className="sr">, update ready</span>}
    </button>
  ));
  return (
    <div id="app" className={dragging ? "dropping" : undefined}>
      <header className="top">
        <div className="brand">
          <img src="/icon.png" alt="" />
          VidSize
        </div>
        <nav aria-label="Main">{tabs}</nav>
        <div className="adds">
          {caps.platform !== "android" && (
            <button type="button" className="pill line round" aria-label="Add a folder" title="Add a folder" onClick={() => void pickFolder()}>
              <Icon name="folder" />
            </button>
          )}
          <button type="button" className="pill" onClick={() => void pickVideos()}>
            <Icon name="plus" />
            {adding > 0 ? "Adding…" : "Add videos"}
          </button>
        </div>
      </header>
      {view === "press" ? <Press /> : view === "shelf" ? <Shelf /> : <Settings />}
      {view !== "press" && <Working />}
      <nav className="nav" aria-label="Main">
        {tabs}
      </nav>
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
