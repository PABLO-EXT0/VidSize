import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useBack } from "../lib/back";
import { bytes } from "../lib/format";
import { MB } from "../lib/plan";
import { tidyMb, usePress } from "../store/press";
import { sound } from "../tide/sound";
import { tank } from "../tide/tank";
import type { AudioMode, Codec } from "../types/vidsize";
import { stays, type View } from "./view";
import { CODECS, SOUND } from "./words";

/** The words that open. */
export type Open = "size" | "codec" | "sound" | "picture";

/** A small choice that opens at its word. */
export function Choices({
  v,
  open,
  anchor,
  onClose,
}: {
  v: View;
  open: Open;
  anchor: HTMLElement;
  onClose: () => void;
}) {
  const { setOptions } = usePress.getState();
  const { options } = v.job;
  const usual = usePress((s) => s.settings.default_codec);
  switch (open) {
    case "size":
      return (
        <Bubble title="Exact size" anchor={anchor} onClose={onClose}>
          <ExactSize v={v} onClose={onClose} />
        </Bubble>
      );
    case "codec":
      return (
        <Picks
          title="How it is packed"
          anchor={anchor}
          onClose={onClose}
          value={options.codec}
          list={(Object.keys(CODECS) as Codec[]).map((c) => ({
            value: c,
            ...CODECS[c],
            hint: c === usual ? `${CODECS[c].hint} · your default` : CODECS[c].hint,
          }))}
          onPick={(codec) => setOptions(v.id, { codec })}
        />
      );
    case "sound":
      return (
        <Picks<AudioMode>
          title="Sound"
          anchor={anchor}
          onClose={onClose}
          value={options.audio_mode}
          list={[
            { value: "compress", name: SOUND.compress, about: "Only heavy sound is made lighter, so it is hard to tell apart." },
            { value: "keep", name: SOUND.keep, about: "Leave the sound alone." },
            { value: "mute", name: SOUND.mute, about: "A silent video." },
          ]}
          onPick={(audio_mode) => setOptions(v.id, { audio_mode })}
        />
      );
    case "picture":
      return (
        <Picks
          title="Picture size"
          anchor={anchor}
          onClose={onClose}
          value={options.downscale_1080 ? "down" : "stay"}
          list={[
            { value: "stay", name: `Stay ${stays(v)}`, about: "Every pixel stays. It needs more room." },
            {
              value: "down",
              name: "Down to 1080p",
              about: "Hard to tell apart on most screens, and it can go much smaller.",
            },
          ]}
          onPick={(size) => setOptions(v.id, { downscale_1080: size === "down" })}
        />
      );
  }
}

function Bubble(props: { title: string; anchor: HTMLElement; onClose: () => void; children: ReactNode }) {
  const { anchor, onClose } = props;
  const box = useRef<HTMLDivElement>(null);
  useBack(true, onClose);
  useLayoutEffect(() => {
    const el = box.current as HTMLDivElement;
    const word = anchor.getBoundingClientRect();
    const x = Math.max(12, Math.min(word.left - 14, innerWidth - el.offsetWidth - 12));
    el.style.left = `${x}px`;
    el.style.top = `${Math.max(8, word.top - el.offsetHeight - 6)}px`;
    el.style.transformOrigin = `${word.left + 20 - x}px 100%`;
  }, [anchor]);
  useEffect(() => {
    const outside = (e: globalThis.PointerEvent) => {
      const at = e.target as Node;
      if (!box.current?.contains(at) && !anchor.contains(at)) onClose();
    };
    const escape = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      onClose();
    };
    addEventListener("pointerdown", outside, true);
    addEventListener("keydown", escape, true);
    return () => {
      removeEventListener("pointerdown", outside, true);
      removeEventListener("keydown", escape, true);
    };
  }, [anchor, onClose]);
  return (
    <div ref={box} id="choice" role="dialog" aria-label={props.title}>
      <h3>{props.title}</h3>
      {props.children}
    </div>
  );
}

interface Pick<T> {
  value: T;
  name: string;
  hint?: string;
  about: string;
}
function Picks<T extends string>(props: {
  title: string;
  anchor: HTMLElement;
  onClose: () => void;
  value: T;
  list: Pick<T>[];
  onPick: (value: T) => void;
}) {
  const { title, anchor, onClose, value, list, onPick } = props;
  return (
    <Bubble title={title} anchor={anchor} onClose={onClose}>
      {list.map((p) => (
        <label
          key={p.value}
          className="pick"
          // A click settles it. Arrow keys can keep looking.
          onClick={(e) => e.detail > 0 && setTimeout(onClose, 190)}
        >
          <input
            type="radio"
            name="choice"
            checked={p.value === value}
            autoFocus={p.value === value}
            onChange={() => {
              sound.mark(2);
              onPick(p.value);
            }}
          />
          <i />
          <b>{p.name}</b>
          {p.hint && <em>{p.hint}</em>}
          <small>{p.about}</small>
        </label>
      ))}
    </Bubble>
  );
}

function ExactSize({ v, onClose }: { v: View; onClose: () => void }) {
  const [typed, setTyped] = useState(() => String(tidyMb(v.plan.output_bytes)));
  const [wrong, setWrong] = useState("");
  const safe = v.limit !== null ? `Looks right down to ${bytes(v.plan.floor_bytes * 1.02)}. ` : "";
  const apply = () => {
    const mb = Number(typed.trim().replace(",", "."));
    if (!(mb > 0)) return setWrong("Type a number of MB, like 300.");
    if (mb >= v.original / MB) return setWrong(`That is not smaller. The original is ${bytes(v.original)}.`);
    tank.touch();
    sound.mark(2);
    usePress.getState().setOptions(v.id, { profile: "custom", custom_target_mb: Math.max(0.01, mb) });
    onClose();
  };
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        apply();
      }}
    >
      <div>
        <input
          type="text"
          inputMode="decimal"
          autoComplete="off"
          aria-label="New size in MB"
          aria-describedby="exact-why"
          autoFocus
          value={typed}
          onFocus={(e) => e.target.select()}
          onChange={(e) => setTyped(e.target.value)}
        />
        <span>MB</span>
        <button type="submit" className="fix">
          Set
        </button>
      </div>
      <p id="exact-why" role="status">
        {wrong || `${safe}The original is ${bytes(v.original)}.`}
      </p>
    </form>
  );
}
