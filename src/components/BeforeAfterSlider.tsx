import { useRef, useState } from "react";
import { MoveHorizontal } from "lucide-react";
import type { PreviewFrames } from "../types/vidsize";

interface BeforeAfterSliderProps {
  preview?: PreviewFrames;
  beforeLabel: string;
  afterLabel: string;
  qualityHint?: string;
}

export function BeforeAfterSlider({
  preview,
  beforeLabel,
  afterLabel,
  qualityHint,
}: BeforeAfterSliderProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [position, setPosition] = useState(50);
  const [isDragging, setIsDragging] = useState(false);

  const updatePosition = (clientX: number) => {
    const el = containerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const pct = ((clientX - rect.left) / Math.max(1, rect.width)) * 100;
    setPosition(Math.max(4, Math.min(96, pct)));
  };

  return (
    <div
      ref={containerRef}
      role="slider"
      aria-label="Before and after compression preview slider"
      aria-valuemin={4}
      aria-valuemax={96}
      aria-valuenow={Math.round(position)}
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === "ArrowLeft") setPosition((p) => Math.max(4, p - 4));
        if (e.key === "ArrowRight") setPosition((p) => Math.min(96, p + 4));
      }}
      onPointerDown={(e) => {
        setIsDragging(true);
        e.currentTarget.setPointerCapture(e.pointerId);
        updatePosition(e.clientX);
      }}
      onPointerMove={(e) => {
        if (!isDragging) return;
        updatePosition(e.clientX);
      }}
      onPointerUp={(e) => {
        setIsDragging(false);
        e.currentTarget.releasePointerCapture(e.pointerId);
      }}
      className="relative h-[168px] w-full rounded-xl overflow-hidden border border-[#d4af37]/22 select-none cursor-ew-resize bg-[#08090d]"
    >
      {/* After (Compressed) Base Layer */}
      <div className="absolute inset-0">
        {preview?.after_data_url ? (
          <img
            src={preview.after_data_url}
            alt={afterLabel}
            className="w-full h-full object-cover pointer-events-none"
            draggable={false}
          />
        ) : (
          <FallbackPrismFrame variant="after" />
        )}
      </div>

      {/* Before (Original) Clipped Overlay */}
      <div
        className="absolute inset-0 overflow-hidden"
        style={{ clipPath: `inset(0 ${100 - position}% 0 0)` }}
      >
        {preview?.before_data_url ? (
          <img
            src={preview.before_data_url}
            alt={beforeLabel}
            className="w-full h-full object-cover pointer-events-none"
            draggable={false}
          />
        ) : (
          <FallbackPrismFrame variant="before" />
        )}
      </div>

      {/* Labels */}
      <div className="absolute top-2.5 left-2.5 px-2 py-0.5 rounded-md bg-black/65 backdrop-blur-md border border-white/12 text-[10px] font-medium text-[#f3efe6] pointer-events-none">
        {beforeLabel}
      </div>
      <div className="absolute top-2.5 right-2.5 px-2 py-0.5 rounded-md bg-black/65 backdrop-blur-md border border-[#34d399]/35 text-[10px] font-medium text-[#6ee7b7] pointer-events-none">
        {afterLabel}
      </div>
      {qualityHint && (
        <div className="absolute bottom-2.5 right-2.5 px-2 py-0.5 rounded-md bg-black/70 backdrop-blur-md border border-[#d4af37]/30 text-[10px] font-semibold text-[#f3d98b] pointer-events-none">
          {qualityHint}
        </div>
      )}

      {/* Split Hairline & Handle */}
      <div
        className="absolute top-0 bottom-0 w-[2px] bg-gradient-to-b from-[#f8e3a1] via-[#d4af37] to-[#f8e3a1] shadow-[0_0_12px_rgba(212,175,55,0.65)] pointer-events-none"
        style={{ left: `${position}%`, transform: "translateX(-50%)" }}
      >
        <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 h-8 w-8 rounded-full bg-[#0b0d12]/90 border border-[#e5c158] shadow-[0_0_16px_rgba(212,175,55,0.5)] flex items-center justify-center">
          <MoveHorizontal className="w-3.5 h-3.5 text-[#f3d98b]" />
        </div>
      </div>
    </div>
  );
}

function FallbackPrismFrame({ variant }: { variant: "before" | "after" }) {
  const isBefore = variant === "before";
  return (
    <svg
      viewBox="0 0 640 240"
      className="w-full h-full object-cover"
      preserveAspectRatio="xMidYMid slice"
      aria-hidden="true"
    >
      <defs>
        <linearGradient
          id={isBefore ? "bgBefore" : "bgAfter"}
          x1="0%"
          y1="0%"
          x2="100%"
          y2="100%"
        >
          <stop offset="0%" stopColor={isBefore ? "#1c1810" : "#0b1a17"} />
          <stop offset="48%" stopColor={isBefore ? "#0e0f15" : "#0e1318"} />
          <stop offset="100%" stopColor={isBefore ? "#251c0f" : "#0f1e1a"} />
        </linearGradient>
        <radialGradient
          id={isBefore ? "sunBefore" : "sunAfter"}
          cx="50%"
          cy="44%"
          r="46%"
        >
          <stop
            offset="0%"
            stopColor={isBefore ? "#e5c158" : "#34d399"}
            stopOpacity={isBefore ? "0.52" : "0.42"}
          />
          <stop
            offset="55%"
            stopColor={isBefore ? "#9e7a1f" : "#10b981"}
            stopOpacity="0.14"
          />
          <stop offset="100%" stopColor="#07080b" stopOpacity="0" />
        </radialGradient>
      </defs>
      <rect width="640" height="240" fill={`url(#${isBefore ? "bgBefore" : "bgAfter"})`} />
      <rect width="640" height="240" fill={`url(#${isBefore ? "sunBefore" : "sunAfter"})`} />

      {/* Horizon & Stylized Ridge */}
      <path
        d="M0 172 L96 128 L184 152 L288 94 L394 140 L492 104 L640 156 L640 240 L0 240 Z"
        fill={isBefore ? "#15120e" : "#0c1413"}
        opacity="0.92"
      />
      <path
        d="M0 192 L124 156 L248 176 L352 132 L468 164 L574 142 L640 168 L640 240 L0 240 Z"
        fill={isBefore ? "#0b0c10" : "#080d0e"}
      />
      {/* Subtle geometric studio rings */}
      <circle
        cx="320"
        cy="104"
        r="52"
        fill="none"
        stroke={isBefore ? "#f3d98b" : "#6ee7b7"}
        strokeOpacity="0.22"
        strokeWidth="1.2"
      />
      <circle
        cx="320"
        cy="104"
        r="74"
        fill="none"
        stroke={isBefore ? "#d4af37" : "#34d399"}
        strokeOpacity="0.12"
        strokeDasharray="4 6"
        strokeWidth="1"
      />
    </svg>
  );
}
