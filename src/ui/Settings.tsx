import { useEffect, useRef, type ReactNode } from "react";
import { usePress } from "../store/press";
import { Capsule, Glass } from "../tide/glass";
import { sound } from "../tide/sound";
import { tank } from "../tide/tank";
import type { Codec, Profile } from "../types/vidsize";
import { useTick, Word } from "./parts";
import { CODECS, machine, PROFILES } from "./words";

const FULL: Record<Profile, number> = { large: 0.74, medium: 0.46, small: 0.2, custom: 0.6 };
const AT_ONCE = [
  "One at a time. Quietest.",
  "Two. Good for most computers.",
  "Three.",
  "Four. Uses everything you have.",
];

export function Settings() {
  const { settings, caps, ready, saveSettings, chooseOutputDir } = usePress();
  const phone = caps.platform === "android";
  const here = machine(caps);
  return (
    <>
      <div className="head up">
        <h1>Settings</h1>
      </div>
      <Row order={1} title="Size for new videos" why={PROFILES[settings.default_profile].about}>
        <Choose
          label="Size for new videos"
          value={settings.default_profile}
          list={(Object.keys(PROFILES) as Profile[]).map((p) => ({ value: p, name: PROFILES[p].name, full: FULL[p] }))}
          onPick={(default_profile) => void saveSettings({ default_profile })}
        />
      </Row>
      <Row order={2} title="Codec for new videos" why={CODECS[settings.default_codec].about}>
        <Choose
          label="Codec for new videos"
          value={settings.default_codec}
          list={(Object.keys(CODECS) as Codec[]).map((c) => ({ value: c, name: CODECS[c].name }))}
          onPick={(default_codec) => void saveSettings({ default_codec })}
        />
      </Row>
      <Row
        order={3}
        title="Videos at the same time"
        why={AT_ONCE[settings.concurrency - 1] ?? `${settings.concurrency}.`}
      >
        <Choose
          label="Videos at the same time"
          value={settings.concurrency}
          list={[1, 2, 3, 4].map((n) => ({ value: n, name: String(n), full: n * 0.23 }))}
          onPick={(concurrency) => void saveSettings({ concurrency })}
        />
      </Row>
      <Row order={4} title="Save to">
        <div className="row">
          <b className="path">{phone ? "Movies/VidSize" : (settings.output_dir ?? "Next to the original")}</b>
          {!phone && <Word onClick={() => void chooseOutputDir()}>Change</Word>}
          {!phone && settings.output_dir && (
            <Word onClick={() => void saveSettings({ output_dir: null })}>Save next to the original</Word>
          )}
        </div>
      </Row>
      {!phone && (
        <Row
          order={5}
          title="Delete originals afterwards"
          why={
            settings.delete_original_after_verify
              ? "An original is deleted only once its new file opens and plays, and never if you trimmed it or something in it would be lost."
              : "Your originals always stay where they are."
          }
        >
          <Flip
            label="Delete originals afterwards"
            on={settings.delete_original_after_verify}
            onChange={(on) => void saveSettings({ delete_original_after_verify: on })}
          />
        </Row>
      )}
      <Row
        order={6}
        title={`This ${phone ? "phone" : "computer"}`}
        why={ready ? `${here.about}${here.list.length ? ` Ready: ${here.list.join(", ")}.` : ""}` : undefined}
      >
        <p>{ready ? here.title : "Testing what this machine can do"}</p>
      </Row>
      <Version />
    </>
  );
}

function Row(props: { order: number; title: string; why?: string; children: ReactNode }) {
  return (
    <section className="set up" style={{ "--i": props.order }}>
      <h2>{props.title}</h2>
      <div>
        {props.children}
        {props.why && (
          <p className="why" role="status">
            {props.why}
          </p>
        )}
      </div>
    </section>
  );
}

interface Choice<T> {
  value: T;
  name: string;
  /** Drawn as a glass this full. Without it the choice is only a word. */
  full?: number;
}
function Choose<T extends string | number>(props: {
  label: string;
  value: T;
  list: Choice<T>[];
  onPick: (value: T) => void;
}) {
  return (
    <div className="row" role="radiogroup" aria-label={props.label}>
      {props.list.map(({ value, name, full }, i) => (
        <label key={value} className={full === undefined ? "say" : "vessel"}>
          <input
            type="radio"
            name={props.label}
            checked={value === props.value}
            onChange={() => {
              sound.wake();
              sound.mark(i);
              tank.water.push(Math.random() * tank.size.W, 170, 90);
              props.onPick(value);
            }}
          />
          {full !== undefined && <Vessel full={full} on={value === props.value} />}
          <span>{name}</span>
        </label>
      ))}
    </div>
  );
}

function Vessel({ full, on }: { full: number; on: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const glass = useRef<Glass | null>(null);
  useEffect(() => {
    glass.current ??= new Glass(canvas.current as HTMLCanvasElement, 46, 54, full);
    if (on) glass.current.poke(5);
  }, [full, on]);
  useTick((dt, seconds, still) => {
    const g = glass.current;
    if (!g) return;
    g.lit.to = on ? 1 : 0;
    g.step(dt, seconds, { still });
    g.draw({ fill: on ? "#fff" : "rgba(255,255,255,.42)" });
  });
  return <canvas ref={canvas} aria-hidden="true" onPointerMove={(e) => glass.current?.poke(e.movementX * 0.08)} />;
}

/** A capsule half full of water: it tips over when flipped. */
function Flip({ label, on, onChange }: { label: string; on: boolean; onChange: (on: boolean) => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const capsule = useRef<Capsule | null>(null);
  useEffect(() => {
    capsule.current ??= new Capsule(canvas.current as HTMLCanvasElement, on);
    capsule.current.set(on);
  }, [on]);
  useTick((dt, seconds, still) => {
    capsule.current?.step(dt, still);
    capsule.current?.draw(seconds, still);
  });
  return (
    <button
      type="button"
      className="flip"
      role="switch"
      aria-checked={on}
      aria-label={label}
      onClick={() => {
        sound.wake();
        sound.tip(!on);
        onChange(!on);
      }}
    >
      <canvas ref={canvas} aria-hidden="true" />
      {on ? "On" : "Off"}
    </button>
  );
}

function Version() {
  const { update, version, checkUpdates, installUpdate } = usePress();
  const { state, info, error } = update;
  const found = info?.update_available && state !== "checking";
  const about = {
    idle: "Updates are checked against a signature before they install.",
    checking: "Looking for a newer version.",
    current: "You are up to date.",
    found: info?.can_install
      ? "Its signature is checked before it installs. VidSize restarts afterwards."
      : "This copy came from a package, so download the new one from its page.",
    installing: "Downloading and checking it. VidSize restarts when it is done.",
    failed: error ?? "",
  }[state];
  return (
    <Row order={7} title="Version" why={about}>
      <div className="row">
        <b>{found ? `VidSize ${info.latest_version} is ready` : `VidSize ${version}`}</b>
        <Word
          disabled={state === "checking" || state === "installing"}
          onClick={() => void (found ? installUpdate() : checkUpdates())}
        >
          {found ? (info.can_install ? "Install it" : "Open its page") : "Check for updates"}
        </Word>
      </div>
    </Row>
  );
}
