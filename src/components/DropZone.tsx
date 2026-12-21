import { useRef, useState } from "react";
import { Film, FolderPlus, Plus, Sparkles, UploadCloud } from "lucide-react";
import { useVidSizeStore } from "../store/useVidSizeStore";
import {
  isTauriRuntime,
  pickFolderDialog,
  pickVideoFilesDialog,
} from "../lib/tauri";

export function DropZone() {
  const [dragging, setDragging] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const addPaths = useVidSizeStore((s) => s.addPaths);
  const addDemoSamples = useVidSizeStore((s) => s.addDemoSamples);
  const compressAllReady = useVidSizeStore((s) => s.compressAllReady);
  const readyCount = useVidSizeStore(
    (s) => s.queue.filter((j) => j.status === "ready").length,
  );

  const handleAddVideos = async () => {
    if (isTauriRuntime()) {
      const paths = await pickVideoFilesDialog();
      if (paths.length > 0) await addPaths(paths);
    } else {
      fileInputRef.current?.click();
    }
  };

  const handleAddFolder = async () => {
    if (isTauriRuntime()) {
      const folder = await pickFolderDialog();
      if (folder) await addPaths([folder]);
    } else {
      addDemoSamples();
    }
  };

  const handleFileInput = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    if (files.length > 0) {
      await addPaths(files.map((f) => f.name));
    }
    e.target.value = "";
  };

  const handleDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    const files = Array.from(e.dataTransfer.files ?? []);
    if (files.length > 0) {
      const paths = files.map((f) => {
        const maybePath = (f as File & { path?: string }).path;
        return maybePath || f.name;
      });
      await addPaths(paths);
    }
  };

  return (
    <div
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={handleDrop}
      className={`glass-panel rounded-2xl px-4 py-3.5 transition-all flex flex-wrap items-center justify-between gap-3 ${
        dragging
          ? "border-[#e5c158] bg-[#d4af37]/12 shadow-[0_0_32px_rgba(212,175,55,0.22)]"
          : ""
      }`}
    >
      <input
        ref={fileInputRef}
        type="file"
        accept="video/*,.mkv,.mov,.mp4,.webm,.avi,.m4v,.ts"
        multiple
        className="hidden"
        onChange={handleFileInput}
      />

      <div className="flex items-center gap-3 min-w-0">
        <div
          className={`h-10 w-10 rounded-xl flex items-center justify-center shrink-0 border transition-colors ${
            dragging
              ? "bg-[#d4af37]/25 border-[#e5c158]/60 text-[#f8e3a1]"
              : "bg-white/[0.04] border-[#d4af37]/22 text-[#e5c158]"
          }`}
        >
          {dragging ? (
            <UploadCloud className="w-5 h-5" />
          ) : (
            <Film className="w-5 h-5" />
          )}
        </div>
        <div className="min-w-0">
          <div className="text-[13.5px] font-semibold text-[#f8f4ea] truncate">
            {dragging
              ? "Release to analyze with Smart Quality Guard"
              : "Drop videos or folders to compress"}
          </div>
          <div className="text-[11.5px] text-[#9b9487] truncate">
            MP4, MOV, MKV, WebM, AVI · non-destructive output · 10-bit HDR safe
          </div>
        </div>
      </div>

      <div className="flex items-center gap-2 flex-wrap">
        <button
          type="button"
          onClick={handleAddVideos}
          className="px-3 py-2 rounded-xl text-[12px] font-medium bg-white/[0.06] hover:bg-white/[0.11] text-[#f3efe6] border border-[#d4af37]/22 flex items-center gap-1.5 transition-colors cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5 text-[#e5c158]" />
          Add Videos
        </button>
        <button
          type="button"
          onClick={handleAddFolder}
          className="px-3 py-2 rounded-xl text-[12px] font-medium bg-white/[0.04] hover:bg-white/[0.09] text-[#d9d2c4] border border-white/[0.1] flex items-center gap-1.5 transition-colors cursor-pointer"
        >
          <FolderPlus className="w-3.5 h-3.5 text-[#a6a094]" />
          Folder
        </button>
        {readyCount > 0 && (
          <button
            type="button"
            onClick={() => void compressAllReady()}
            className="gold-cta px-3.5 py-2 rounded-xl text-[12px] font-semibold flex items-center gap-1.5 cursor-pointer"
          >
            <Sparkles className="w-3.5 h-3.5" />
            Compress Ready ({readyCount})
          </button>
        )}
      </div>
    </div>
  );
}
