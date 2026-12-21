import { useEffect } from "react";
import { AlertCircle, CheckCircle2, Info, X } from "lucide-react";
import { useVidSizeStore } from "./store/useVidSizeStore";
import { Sidebar } from "./components/Sidebar";
import { DropZone } from "./components/DropZone";
import { QueuePanel } from "./components/QueuePanel";
import { SmartInspector } from "./components/SmartInspector";
import { HistoryView } from "./components/HistoryView";
import { ProfilesView } from "./components/ProfilesView";
import { SettingsView } from "./components/SettingsView";

export function App() {
  const init = useVidSizeStore((s) => s.init);
  const activeTab = useVidSizeStore((s) => s.activeTab);
  const toast = useVidSizeStore((s) => s.toast);
  const dismissToast = useVidSizeStore((s) => s.dismissToast);

  useEffect(() => {
    void init();
  }, [init]);

  return (
    <div className="obsidian-bg obsidian-grid h-full w-full relative overflow-hidden">
      <div className="relative z-10 h-full w-full p-3 md:p-4 flex gap-3.5 pb-20 md:pb-4">
        <Sidebar />

        <main className="flex-1 min-w-0 min-h-0 flex flex-col gap-3.5">
          {activeTab === "queue" && (
            <>
              <DropZone />
              <div className="flex-1 min-h-0 grid grid-cols-1 xl:grid-cols-[minmax(0,1.2fr)_minmax(340px,0.92fr)] gap-3.5 overflow-y-auto xl:overflow-hidden obsidian-scroll">
                <QueuePanel />
                <SmartInspector />
              </div>
            </>
          )}

          {activeTab === "history" && <HistoryView />}
          {activeTab === "profiles" && <ProfilesView />}
          {activeTab === "settings" && <SettingsView />}
        </main>
      </div>

      {/* Floating Glass Toast */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className={`fixed bottom-20 md:bottom-5 right-4 md:right-5 z-50 max-w-sm rounded-xl px-3.5 py-2.5 flex items-center gap-2.5 backdrop-blur-xl shadow-2xl border transition-all ${
            toast.kind === "success"
              ? "glass-emerald text-[#d1fae5]"
              : toast.kind === "error"
                ? "glass-crimson text-[#fee2e2]"
                : "glass-panel text-[#f3efe6]"
          }`}
        >
          {toast.kind === "success" ? (
            <CheckCircle2 className="w-4 h-4 text-[#34d399] shrink-0" />
          ) : toast.kind === "error" ? (
            <AlertCircle className="w-4 h-4 text-[#f87171] shrink-0" />
          ) : (
            <Info className="w-4 h-4 text-[#e5c158] shrink-0" />
          )}
          <span className="text-[12.5px] font-medium flex-1">
            {toast.message}
          </span>
          <button
            type="button"
            onClick={dismissToast}
            aria-label="Dismiss notification"
            className="p-0.5 rounded hover:bg-white/10 cursor-pointer"
          >
            <X className="w-3.5 h-3.5 opacity-75" />
          </button>
        </div>
      )}
    </div>
  );
}

export default App;
